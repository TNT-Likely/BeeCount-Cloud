from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import Depends, Header
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ...concurrency import lock_sync_writer
from ...config import get_settings
from ...database import get_db
from ...deps import get_current_user, require_scopes
from ...models import Reconciliation, User
from ...security import SCOPE_WEB_READ, SCOPE_WEB_WRITE
from ...services.reconciliation.balances import categories, snapshot
from ...services.reconciliation.decisions import blockers, delta, public_snapshot, report_summary
from ...services.reconciliation.statement import fail

DB = Annotated[Session, Depends(get_db)]
Owner = Annotated[User, Depends(get_current_user)]
Version = Annotated[int, Header(alias="If-Match", ge=1)]
READ = Depends(require_scopes(SCOPE_WEB_READ))
WRITE = Depends(require_scopes(SCOPE_WEB_WRITE))


def require_mode(level: str) -> None:
    modes = ("off", "balance", "draft", "full")
    if modes.index(get_settings().reconciliation_access) < modes.index(level):
        fail("DISABLED", 403)


def start_write(db: Session) -> None:
    lock_sync_writer(db)
    # Unfinished normalized imports are temporary even if their creator never returns.
    db.execute(
        delete(Reconciliation).where(
            Reconciliation.slot == "draft",
            Reconciliation.updated_at < datetime.now(timezone.utc) - timedelta(days=30),
        )
    )


def persist(db: Session) -> None:
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        fail("OCCUPIED", 409)


def find(
    db: Session, uid: str, sid: str, version: int | None = None, slot: str | None = None
) -> Reconciliation:
    row = db.scalar(
        select(Reconciliation).where(Reconciliation.user_id == uid, Reconciliation.id == sid)
    )
    if not row:
        fail("MISSING", 404)
    if slot and row.slot != slot:
        fail("STALE", 409)
    if version is not None and row.version != version:
        fail("VERSION", 412, current_version=row.version)
    return row


class BalanceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    account: str = Field(min_length=1, max_length=255)
    month: str = Field(max_length=7)
    zone: str = Field(default="Asia/Shanghai", max_length=64)
    closing: str = Field(max_length=24)


def response(db: Session, row: Reconciliation, snap: dict | None = None) -> dict:
    data = row.data
    snap = snap or snapshot(db, row.user_id, row.account_id, row.month, data["zone"])
    out = {**report_summary(row), "snapshot": public_snapshot(snap)}
    if row.state == "balance":
        return out
    out.update(
        bank=data["bank"],
        aux=data["aux"],
        choices=data["choices"],
        opening=data["opening"],
        target=data["target"],
        target_name=data.get("target_name", ""),
        wallet=data["wallet"],
        before=data.get("before"),
        delta=delta(data),
    )
    if row.slot == "draft":
        out.update(
            transactions=snap["transactions"],
            nearby=snap["nearby"],
            blockers=blockers(db, row, data, snap, categories(db, row.user_id)),
        )
    else:
        out.update(
            stale=data["signature"] != snap["signature"], links=data["links"], books=data["books"]
        )
    return out

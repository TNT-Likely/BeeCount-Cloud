import hmac
import logging
import time
from copy import deepcopy
from typing import Annotated, Literal

from fastapi import APIRouter, Header, Request
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError
from starlette.concurrency import run_in_threadpool

from ...models import AuditLog, Reconciliation, ReconciliationReceipt
from ...services.reconciliation.balances import categories, snapshot
from ...services.reconciliation.decisions import blockers, delta, refresh
from ...services.reconciliation.posting import check_undo, commit, undo
from ...services.reconciliation.statement import digest, fail, private_key
from ...websocket_manager import broadcast_to_ledger
from ._shared import (
    DB,
    READ,
    WRITE,
    Owner,
    Version,
    find,
    persist,
    require_mode,
    response,
    start_write,
)

router = APIRouter(dependencies=[READ, WRITE])
log = logging.getLogger(__name__)


def token(row: Reconciliation, action: str, revision: str, expires: int) -> str:
    return private_key(
        [row.user_id, row.id, action, row.version, revision, digest(row.data), expires]
    )


@router.post("/sessions/{sid}/review")
def review(
    sid: str, version: Version, db: DB, user: Owner, action: Literal["commit", "undo"] = "commit"
) -> dict:
    require_mode("full")
    row = find(db, user.id, sid, version, "draft" if action == "commit" else "active")
    data = row.data
    snap = snapshot(db, user.id, row.account_id, row.month, data["zone"])
    if action == "commit":
        problems = blockers(db, row, data, snap, categories(db, user.id))
        if problems:
            fail(problems[0], 409)
    else:
        check_undo(db, row, snap)
    expires = int(time.time()) + 600
    return {
        "expires": expires,
        "token": token(row, action, snap["revision"], expires),
        "difference": data["closing"] - snap["closing"],
        "delta": delta(data),
        "created": sum(c["action"] == "create" for c in data["choices"].values()),
        "linked": sum(c["action"] == "link" for c in data["choices"].values()),
    }


class Approval(BaseModel):
    token: str = Field(min_length=64, max_length=64, pattern="^[0-9a-f]+$")
    expires: int
    confirm: bool


@router.get("/operations/{key}")
def operation(key: str, db: DB, user: Owner) -> dict:
    require_mode("balance")
    receipt = db.get(ReconciliationReceipt, (user.id, key))
    if not receipt:
        fail("MISSING", 404)
    return receipt.result


@router.post("/sessions/{sid}/apply")
async def apply(
    sid: str,
    action: Literal["commit", "undo"],
    req: Approval,
    version: Version,
    key: Annotated[str, Header(alias="Idempotency-Key", pattern=r"^[A-Za-z0-9_-]{12,96}$")],
    db: DB,
    user: Owner,
    request: Request,
) -> dict:
    require_mode("full")
    fingerprint = digest([sid, action, version, req.model_dump()])

    def execute() -> tuple[dict, dict]:
        start_write(db)
        prior = db.get(ReconciliationReceipt, (user.id, key))
        if prior:
            if prior.digest != fingerprint:
                fail("KEY_REUSED", 409)
            return prior.result, {}
        row = find(db, user.id, sid, version, "draft" if action == "commit" else "active")
        snap = snapshot(db, user.id, row.account_id, row.month, row.data["zone"], lock=True)
        if not req.confirm or req.expires < time.time():
            fail("CONFIRM", 409)
        if not hmac.compare_digest(req.token, token(row, action, snap["revision"], req.expires)):
            fail("STALE", 409)
        if action == "commit":
            row.data = {
                **row.data,
                "before": snap["closing"],
                "target_name": next(
                    (b["name"] for b in snap["books"] if b["id"] == row.data["target"]), ""
                ),
            }
            notice = commit(db, user, row, snap, categories(db, user.id))
        else:
            notice = undo(db, user, row, snap)
        result = {
            "id": sid,
            "action": action,
            "version": row.version,
            "state": row.state,
            "created_ids": [r["tx"] for r in row.data["created"].values()]
            if action == "commit"
            else [],
        }
        db.add(ReconciliationReceipt(user_id=user.id, key=key, digest=fingerprint, result=result))
        db.add(
            AuditLog(
                user_id=user.id,
                action="reconciliation." + action,
                metadata_json={"id": sid, "version": row.version},
            )
        )
        persist(db)
        return result, notice

    try:
        result, notice = await run_in_threadpool(execute)
    except IntegrityError:
        db.rollback()
        fail("OCCUPIED", 409)
    if notice:
        try:
            await broadcast_to_ledger(db=db, ws_manager=request.app.state.ws_manager, **notice)
        except Exception:
            # Commit has succeeded. The regular sync poller will see the same changes.
            log.warning("Reconciliation notification delayed", exc_info=True)
    return result


@router.post("/sessions/{sid}/reopen")
def reopen(sid: str, version: Version, db: DB, user: Owner) -> dict:
    require_mode("draft")
    start_write(db)
    row = find(db, user.id, sid, version, "active")
    data = deepcopy(row.data)
    snap = snapshot(db, user.id, row.account_id, row.month, data["zone"])
    for key, choice in list(data["choices"].items()):
        if choice["action"] == "create":
            leg = data["links"][key]
            data["choices"][key] = {
                "action": "link",
                "leg": leg,
                "revision": data["created"][key]["revision"],
            }
    for field in ("created", "links", "before", "target_name", "signature", "books"):
        data.pop(field, None)
    data.update(parent=row.id, number=data.get("number", 1) + 1, book=snap["closing"])
    refresh(data, snap, categories(db, user.id))
    draft = Reconciliation(
        user_id=user.id,
        account_id=row.account_id,
        month=row.month,
        slot="draft",
        state="draft",
        data=data,
    )
    db.add(draft)
    persist(db)
    return response(db, draft, snap)

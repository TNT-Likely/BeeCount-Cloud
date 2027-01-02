from copy import deepcopy
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Form, UploadFile
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select

from ...config import get_settings
from ...models import Reconciliation, UserAccountProjection
from ...services.reconciliation.balances import (
    account,
    categories,
    owned,
    snapshot,
    stale_reports,
    targets,
)
from ...services.reconciliation.decisions import (
    Decision,
    choose,
    refresh,
    report_summary,
    valid_target,
)
from ...services.reconciliation.statement import (
    MAX_FILE,
    cents,
    fail,
    mapping,
    parse,
    private_key,
    table,
)
from ._shared import (
    DB,
    READ,
    WRITE,
    BalanceInput,
    Owner,
    Version,
    find,
    persist,
    require_mode,
    response,
    start_write,
)

router = APIRouter(dependencies=[READ])


@router.get("/options")
def options(db: DB, user: Owner) -> dict:
    mode = get_settings().reconciliation_access
    if mode == "off":
        return {"mode": mode, "accounts": [], "books": [], "categories": []}
    cards = db.scalars(
        select(UserAccountProjection).where(
            UserAccountProjection.user_id == user.id,
            UserAccountProjection.account_type == "bank_card",
            UserAccountProjection.currency == "CNY",
        )
    )
    shortcuts: dict[str, dict] = {}
    for row in db.execute(
        select(
            Reconciliation.account_id, Reconciliation.id, Reconciliation.month, Reconciliation.slot
        )
        .where(
            Reconciliation.user_id == user.id,
            Reconciliation.slot.in_(("draft", "active")),
            (Reconciliation.slot == "active")
            | (Reconciliation.updated_at >= datetime.now(timezone.utc) - timedelta(days=30)),
        )
        .order_by(Reconciliation.slot.desc(), Reconciliation.month.desc())
    ):
        shortcuts.setdefault(
            row.account_id, {"id": row.id, "month": row.month, "draft": row.slot == "draft"}
        )
    return {
        "mode": mode,
        "accounts": [
            {
                "id": c.sync_id,
                "name": c.name,
                "suffix": c.card_last_four,
                "recent": shortcuts.get(c.sync_id),
            }
            for c in cards
        ],
        "books": targets(db, user.id, owned(db, user.id)),
        "categories": list(categories(db, user.id).values()),
    }


@router.get("/history")
def history(account_id: str, db: DB, user: Owner) -> list[dict]:
    require_mode("balance")
    card = account(db, user.id, account_id)
    sessions = db.scalars(
        select(Reconciliation)
        .where(Reconciliation.user_id == user.id, Reconciliation.account_id == account_id)
        .order_by(Reconciliation.month.desc(), Reconciliation.updated_at.desc())
    ).all()
    stale = stale_reports(db, card, [s for s in sessions if s.slot == "active"])
    return [
        {**report_summary(s), "stale": s.id in stale}
        for s in sessions
        if s.slot != "draft"
        or s.updated_at.replace(tzinfo=timezone.utc)
        > datetime.now(timezone.utc) - timedelta(days=30)
    ]


@router.get("/sessions/{sid}")
def details(sid: str, db: DB, user: Owner) -> dict:
    require_mode("balance")
    return response(db, find(db, user.id, sid))


@router.post("/balance-preview")
def balance(req: BalanceInput, db: DB, user: Owner) -> dict:
    require_mode("balance")
    return {"closing": cents(req.closing), "snapshot": snapshot_summary(db, user.id, req)}


def snapshot_summary(db: DB, uid: str, req: BalanceInput) -> dict:
    from ...services.reconciliation.decisions import public_snapshot

    return public_snapshot(snapshot(db, uid, req.account, req.month, req.zone))


@router.post("/balances", dependencies=[WRITE])
def save_balance(req: BalanceInput, db: DB, user: Owner) -> dict:
    require_mode("balance")
    start_write(db)
    snap = snapshot(db, user.id, req.account, req.month, req.zone)
    row = Reconciliation(
        user_id=user.id,
        account_id=req.account,
        month=req.month,
        state="balance",
        data={
            "closing": cents(req.closing),
            "zone": req.zone,
            "book": snap["closing"],
            "books": snap["books"],
        },
    )
    db.add(row)
    persist(db)
    return response(db, row, snap)


@router.post("/columns", dependencies=[WRITE])
def columns(file: UploadFile) -> dict:
    require_mode("draft")
    headers, rows = table(file.file.read(MAX_FILE + 1))
    return {
        "headers": headers,
        "mapping": mapping(headers),
        "sample": [t[:60] for t in rows[0]] if rows else [],
        "count": len(rows),
    }


class Setup(BalanceInput):
    opening: str = Field(max_length=24)
    target: str = Field(default="", max_length=36)
    bank_fields: dict[str, str] = Field(default_factory=dict)
    aux_fields: dict[str, str] = Field(default_factory=dict)
    wallet: Literal["wechat", "alipay"] = "wechat"
    posted_only: bool = False
    complete: bool = False
    zero_activity: bool = False
    replace_id: str | None = None
    replace_version: int | None = None
    replacement_token: str = ""


@router.post("/sessions", dependencies=[WRITE])
def prepare(
    db: DB,
    user: Owner,
    bank: UploadFile,
    settings: str = Form(...),
    aux: UploadFile | None = None,
    preview: bool = False,
) -> dict:
    require_mode("draft")
    try:
        req = Setup.model_validate_json(settings)
    except ValidationError:
        fail("MAPPING")
    if not req.complete:
        fail("INCOMPLETE")
    card = account(db, user.id, req.account)
    # BeeCount CSV stores the account name. Never infer a card from an ambiguous name.
    duplicate = db.scalar(
        select(UserAccountProjection.sync_id)
        .where(
            UserAccountProjection.user_id == user.id,
            UserAccountProjection.name == card.name,
            UserAccountProjection.sync_id != card.sync_id,
        )
        .limit(1)
    )
    opening, closing = cents(req.opening), cents(req.closing)
    primary = parse(
        bank.file.read(MAX_FILE + 1),
        req.bank_fields,
        namespace=[user.id, req.account, "bank"],
        month=req.month,
        zone=req.zone,
        posted_only=req.posted_only,
        suffix=card.card_last_four,
        account_name=card.name if duplicate is None else None,
    )
    wallet = (
        parse(
            aux.file.read(MAX_FILE + 1),
            req.aux_fields,
            namespace=[user.id, req.account, req.wallet],
            month=req.month,
            zone=req.zone,
            posted_only=req.posted_only,
            suffix=card.card_last_four,
            auxiliary=True,
        )
        if aux
        else {"rows": [], "skipped": [], "count": 0}
    )
    if not primary["rows"] and not req.zero_activity:
        fail("EMPTY")
    if preview and not req.replace_id:
        fail("MAPPING")
    if not preview:
        start_write(db)
    snap = snapshot(db, user.id, req.account, req.month, req.zone)
    if req.target and not valid_target(snap, req.target):
        fail("TARGET", 409)
    data = {
        "zone": req.zone,
        "opening": opening,
        "closing": closing,
        "bank": primary,
        "aux": wallet,
        "wallet": req.wallet,
        "target": req.target,
        "book": snap["closing"],
        "choices": {},
        "legs": {},
    }
    old = db.scalars(
        select(Reconciliation).where(
            Reconciliation.user_id == user.id,
            Reconciliation.account_id == req.account,
            Reconciliation.month == req.month,
            Reconciliation.slot.is_not(None),
        )
    )
    slots = {r.slot: r for r in old}
    draft = slots.get("draft")
    if draft:
        if not req.replace_id:
            if all(
                data[k] == draft.data[k]
                for k in ("bank", "aux", "opening", "closing", "zone", "target", "wallet")
            ):
                return response(db, draft, snap)
            fail("DRAFT_EXISTS", 409, session_id=draft.id)
        if draft.id != req.replace_id or draft.version != req.replace_version:
            fail("VERSION", 412)
        # Carry only unchanged bank identities. Revalidate new sources and wallet evidence.
        old_rows = {r["source"]: r for r in draft.data["bank"]["rows"]}
        for current in primary["rows"]:
            source = current["source"]
            if (
                current == old_rows.get(source)
                and source in draft.data["choices"]
                and req.target == draft.data["target"]
            ):
                data["choices"][source] = draft.data["choices"][source]
        data.update(
            legs=draft.data["legs"],
            parent=draft.data.get("parent"),
            number=draft.data.get("number", 1),
        )
        refresh(data, snap, categories(db, user.id))
        revised = {r["source"]: r for r in primary["rows"]}
        summary = {
            "added": len(revised.keys() - old_rows.keys()),
            "removed": len(old_rows.keys() - revised.keys()),
            "changed": sum(revised[k] != old_rows[k] for k in revised.keys() & old_rows.keys()),
            "kept": len(data["choices"]),
            "token": private_key([user.id, draft.id, draft.version, data]),
        }
        if preview:
            return summary
        if req.replacement_token != summary["token"]:
            fail("STALE", 409)
        draft.version += 1
    else:
        if "active" in slots or req.replace_id:
            fail("OVERLAP", 409)
        draft = Reconciliation(
            user_id=user.id, account_id=req.account, month=req.month, state="draft", slot="draft"
        )
        db.add(draft)
        refresh(data, snap, categories(db, user.id))
    draft.data = data
    persist(db)
    return response(db, draft, snap)


class Edit(BaseModel):
    decisions: list[Decision] = Field(default_factory=list, max_length=200)
    target: str | None = Field(default=None, max_length=36)


@router.patch("/sessions/{sid}/decisions", dependencies=[WRITE])
def save_decisions(sid: str, req: Edit, version: Version, db: DB, user: Owner) -> dict:
    require_mode("draft")
    start_write(db)
    row = find(db, user.id, sid, version, "draft")
    data = deepcopy(row.data)
    snap = snapshot(db, user.id, row.account_id, row.month, data["zone"])
    if snap["revision"] != data["revision"]:
        fail("STALE", 409)
    if req.target is not None:
        if not valid_target(snap, req.target):
            fail("TARGET", 409)
        data["target"] = req.target
    choose(data, snap, categories(db, user.id), req.decisions)
    row.data = data
    row.version += 1
    persist(db)
    return response(db, row, snap)


@router.post("/sessions/{sid}/refresh", dependencies=[WRITE])
def rescan(sid: str, version: Version, db: DB, user: Owner) -> dict:
    require_mode("draft")
    start_write(db)
    row = find(db, user.id, sid, version, "draft")
    data = deepcopy(row.data)
    snap = snapshot(db, user.id, row.account_id, row.month, data["zone"])
    removed = refresh(data, snap, categories(db, user.id))
    data["book"] = snap["closing"]
    row.data = data
    row.version += 1
    persist(db)
    return {**response(db, row, snap), "invalidated": removed}


@router.delete("/sessions/{sid}", dependencies=[WRITE])
def discard(sid: str, version: Version, db: DB, user: Owner) -> dict:
    require_mode("draft")
    start_write(db)
    row = find(db, user.id, sid, version, "draft")
    db.delete(row)
    persist(db)
    return {"deleted": True}

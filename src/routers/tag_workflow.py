"""Tag library operations. The preview and commit share exactly the same query."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from .. import snapshot_cache
from ..concurrency import lock_sync_writer
from ..database import get_db
from ..deps import get_current_user, require_any_scopes
from ..ledger_access import require_accessible_ledger_by_external_id
from ..models import Ledger, SyncChange, TagPin, TagReceipt, User, UserTagProjection
from ..security import SCOPE_APP_WRITE, SCOPE_WEB_READ, SCOPE_WEB_WRITE
from ..sync_applier import apply_change_to_projection, apply_user_change_to_projection
from ..tag_integrity import TagConflict, dictionary, fingerprint, references, retire, rule_refs
from ..websocket_manager import broadcast_to_ledger
from .write._shared import _broadcast_shared_resource_events, _projection_row_to_tx_dict

router = APIRouter(prefix="/tags")


class Command(BaseModel):
    action: Literal["merge", "delete", "clean", "pin", "order"]
    ids: list[str] = Field(min_length=1, max_length=5000)
    target: str | None = None
    pinned: bool | None = None
    operation_id: str | None = Field(None, min_length=1, max_length=64)
    preview: str | None = None
    ledger_id: str | None = None


def scope(db, user, ledger_id):
    if ledger_id is None:
        return user.id
    ledger, _ = require_accessible_ledger_by_external_id(
        db, user_id=user.id, ledger_external_id=ledger_id
    )
    return ledger.user_id


@router.get("/library", dependencies=[Depends(require_any_scopes(SCOPE_APP_WRITE, SCOPE_WEB_READ))])
def library(
    ledger_id: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    owner = scope(db, user, ledger_id)
    pins = set(
        db.scalars(select(TagPin.tag_id).where(TagPin.user_id == user.id, TagPin.owner_id == owner))
    )
    rows = db.scalars(
        select(UserTagProjection)
        .where(UserTagProjection.user_id == owner)
        .order_by(UserTagProjection.sort_order, UserTagProjection.sync_id)
    ).all()
    counts = (
        Counter(
            i
            for _, ids in rule_refs(db, owner, {r.sync_id: r.name for r in rows})
            for i in set(ids)
        )
        if owner == user.id
        else {}
    )
    return {
        "tags": [
            dict(
                id=r.sync_id,
                name=r.name,
                color=r.color,
                sort_order=r.sort_order,
                revision=r.source_change_id,
                pinned=r.sync_id in pins,
                rule_count=counts.get(r.sync_id, 0),
            )
            for r in rows
        ]
    }


def _execute(db, user, cmd):
    lock_sync_writer(db)
    owner = scope(db, user, cmd.ledger_id)
    if owner != user.id and cmd.action != "pin":
        raise HTTPException(403, "owner_required")
    body = cmd.model_dump(exclude={"operation_id", "preview"})
    digest = fingerprint(cmd.model_dump(exclude={"operation_id"}))
    if cmd.operation_id:
        previous = db.get(TagReceipt, (user.id, cmd.operation_id))
        if previous:
            if previous.fingerprint != digest:
                raise HTTPException(409, "operation_identity_mismatch")
            return previous.result, [], {}, 0
    names = dictionary(db, owner)
    keys = set(cmd.ids)
    if not keys <= names.keys() or len(keys) != len(cmd.ids):
        raise HTTPException(409, "tag_unavailable")
    if cmd.action == "merge":
        if len(keys) != 1 or cmd.target not in names or cmd.target in keys:
            raise HTTPException(422, "invalid_merge_target")
    elif cmd.target is not None:
        raise HTTPException(422, "invalid_target")
    if cmd.action == "order" and keys != names.keys():
        raise HTTPException(409, "tag_list_changed")
    if cmd.action == "pin" and (cmd.pinned is None or len(keys) != 1):
        raise HTTPException(422, "invalid_pin")
    now = datetime.now(timezone.utc)
    events = []
    touched = {}
    cursor = 0

    def emit(kind, key, data, ledger=None, action="upsert"):
        nonlocal cursor
        row = SyncChange(
            user_id=owner,
            ledger_id=ledger.id if ledger else None,
            scope="ledger" if ledger else "user",
            entity_type=kind,
            entity_sync_id=key,
            action=action,
            payload_json=data,
            updated_at=now,
            updated_by_user_id=user.id,
            updated_by_device_id="tag-workflow",
        )
        db.add(row)
        db.flush()
        cursor = row.change_id
        if ledger:
            apply_change_to_projection(db, ledger_id=ledger.id, ledger_owner_id=owner, change=row)
            touched[ledger.id] = ledger.external_id
        else:
            apply_user_change_to_projection(db, user_id=owner, change=row)
            events.append(dict(resource_type="tag", action=action, sync_id=key, payload=data))

    if cmd.action == "pin":
        pin = db.get(TagPin, (user.id, owner, cmd.ids[0]))
        if cmd.pinned and not pin:
            db.add(TagPin(user_id=user.id, owner_id=owner, tag_id=cmd.ids[0]))
        elif pin and not cmd.pinned:
            db.delete(pin)
        result = {"pinned": cmd.pinned}
    else:
        relevant = keys | ({cmd.target} if cmd.target else set())
        tags = {
            t.sync_id: t
            for t in db.scalars(
                select(UserTagProjection).where(
                    UserTagProjection.user_id == owner, UserTagProjection.sync_id.in_(relevant)
                )
            )
        }
        ledgers = {book.id: book for book in db.scalars(select(Ledger).where(Ledger.user_id == owner))}
        txs, rules = ([], []) if cmd.action == "order" else references(db, owner, keys, names)
        if any(r.status == "executing" or r.user_id != user.id for r, _ in rules):
            raise HTTPException(409, "tag_rule_busy_or_not_editable")
        if cmd.action == "clean" and (txs or rules):
            raise HTTPException(409, "tag_linked")
        token = fingerprint(
            [
                owner,
                body,
                sorted((t.sync_id, t.source_change_id) for t in tags.values()),
                [(r.ledger_id, r.sync_id, r.source_change_id, ids) for r, ids in txs],
                [(r.id, r.revision, r.status, ids) for r, ids in rules],
            ]
        )
        counts = Counter(r.ledger_id for r, _ in txs)
        result = dict(
            transactions=len(txs),
            rules=len(rules),
            duplicates=sum(cmd.target in ids for _, ids in txs + rules),
            ledgers=[
                dict(id=ledgers[key].external_id, name=ledgers[key].name, count=n)
                for key, n in counts.items()
            ],
            schedules=[
                dict(
                    id=r.id,
                    ledger=ledgers[r.ledger_id].external_id,
                    status=r.status,
                    name=r.data_json.get("rule", {}).get("name"),
                )
                for r, _ in rules
            ],
        )
        if cmd.preview is None:
            return {**result, "preview": token}, [], {}, 0
        if cmd.preview != token:
            raise HTTPException(409, "tag_impact_changed")
        if cmd.action == "order":
            for index, key in enumerate(cmd.ids):
                tag = tags[key]
                if tag.sort_order != index:
                    emit(
                        "tag",
                        key,
                        dict(syncId=key, name=tag.name, color=tag.color, sortOrder=index),
                    )
        else:

            def remap(ids):
                return list(
                    dict.fromkeys(
                        cmd.target if i in keys else i for i in ids if i not in keys or cmd.target
                    )
                )

            for tx, ids in txs:
                updated = remap(ids)
                if not set(updated) <= names.keys():
                    raise HTTPException(409, "tag_unavailable")
                data = _projection_row_to_tx_dict(tx)
                data.update(
                    tagIds=updated,
                    tags=",".join(names[i] or "" for i in updated),
                    updatedByUserId=user.id,
                )
                emit("transaction", tx.sync_id, data, ledgers[tx.ledger_id])
            for rule, ids in rules:
                data = rule.data_json
                source = data["rule"]["transaction"]
                updated = remap(ids)
                if not set(updated) <= names.keys():
                    raise HTTPException(409, "tag_unavailable")
                revised = {**source, "tag_ids": updated, "tags": [names[i] for i in updated]}
                rule.data_json = {**data, "rule": {**data["rule"], "transaction": revised}}
                rule.revision += 1
                rule.updated_at = now
                touched[rule.ledger_id] = ledgers[rule.ledger_id].external_id
            for key in cmd.ids:
                emit(
                    "tag", key, {"mergeTargetId": cmd.target} if cmd.target else {}, action="delete"
                )
                retire(db, owner, key, cmd.target)
    if not cmd.operation_id:
        raise HTTPException(422, "operation_id_required")
    result = {**result, "committed": True}
    db.add(
        TagReceipt(
            user_id=user.id, operation_id=cmd.operation_id, fingerprint=digest, result=result
        )
    )
    db.commit()
    return result, events, touched, cursor


@router.post(
    "/workflow", dependencies=[Depends(require_any_scopes(SCOPE_APP_WRITE, SCOPE_WEB_WRITE))]
)
async def workflow(
    cmd: Command,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        result, events, touched, cursor = await run_in_threadpool(_execute, db, user, cmd)
    except TagConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    manager = request.app.state.ws_manager
    if events:
        await _broadcast_shared_resource_events(
            request=request, db=db, owner_user_id=user.id, events=events
        )
        await manager.broadcast_to_user(
            user.id, {"type": "sync_change", "ledgerId": "__user_global__", "serverCursor": cursor}
        )
    for key, external in touched.items():
        snapshot_cache.invalidate(key)
        await broadcast_to_ledger(
            db=db,
            ws_manager=manager,
            ledger_id=key,
            payload={"type": "sync_change", "ledgerId": external, "serverCursor": cursor},
        )
    return result

"""A single database transaction owns postings, source reservations, report and receipt."""

from copy import deepcopy
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ... import snapshot_builder
from ...concurrency import lock_ledger_for_materialize
from ...models import Ledger, MCPSourceReference, Reconciliation, ReconciliationLink, User
from ...routers.write._shared import _emit_entity_diffs, _payload_with_actor
from ...snapshot_mutator import create_transaction, delete_transaction
from .balances import snapshot
from .decisions import blockers, check_period, reservations, valid_target
from .statement import digest, fail


def write_transactions(
    db: Session, user: User, row: Reconciliation, snap: dict, *, undo: bool = False
) -> tuple[dict, dict]:
    data = row.data
    items = [r for r in data["bank"]["rows"] if data["choices"][r["source"]]["action"] == "create"]
    if not items:
        return {}, {}
    target = data["target"]
    if not valid_target(snap, target):
        fail("TARGET", 409)
    ledger = db.get(Ledger, target)
    if not ledger or ledger.user_id != user.id:
        fail("TARGET", 409)
    lock_ledger_for_materialize(db, target)
    before = snapshot_builder.build(db, ledger)
    after = {**before, "items": [dict(i) for i in before.get("items", [])]}
    created = {}
    for item in items:
        source = item["source"]
        choice = data["choices"][source]
        if undo:
            tx = data["created"][source]["tx"]
            after = delete_transaction(after, tx, _payload_with_actor({}, user))
        else:
            payload = {
                "tx_type": "expense" if item["amount"] < 0 else "income",
                "amount": abs(item["amount"]) / 100,
                "happened_at": item["at"],
                "note": choice["note"],
                "account_id": row.account_id,
                "account_name": snap["name"],
                "currency_code": "CNY",
                "native_amount": abs(item["amount"]) / 100,
                "category_id": choice["category"],
                "category_name": choice["category_name"],
                "category_kind": "expense" if item["amount"] < 0 else "income",
            }
            after, tx = create_transaction(after, _payload_with_actor(payload, user))
            created[source] = digest([target, tx, "main"])
    now = datetime.now(timezone.utc)
    emitted = _emit_entity_diffs(
        db,
        ledger=ledger,
        current_user=user,
        device_id="web-reconciliation",
        prev=before,
        next_snapshot=after,
        now=now,
    )
    if len(emitted) != len(items):
        fail("WRITE_COUNT", 409)
    db.flush()
    db.expire_all()
    return created, {
        "ledger_id": ledger.id,
        "payload": {
            "type": "sync_change",
            "ledgerId": ledger.external_id,
            "serverCursor": max(emitted),
            "serverTimestamp": now.isoformat(),
        },
    }


def commit(db: Session, user: User, row: Reconciliation, snap: dict, cats: dict) -> dict:
    data = deepcopy(row.data)
    problems = blockers(db, row, data, snap, cats)
    if problems:
        fail(problems[0], 409)
    parent = data.get("parent")
    check_period(
        db,
        user.id,
        row.account_id,
        row.month,
        data["zone"],
        parent,
        data["opening"],
        data["closing"],
    )
    created, notice = write_transactions(db, user, row, snap)
    final = snapshot(db, user.id, row.account_id, row.month, data["zone"]) if created else snap
    primary = {r["source"]: r for r in data["bank"]["rows"]}
    links = {k: (created[k] if k in created else data["choices"][k]["leg"]) for k in primary}
    if (
        final["closing"] != data["closing"]
        or set(links.values()) != set(final["transactions"])
        or len(links) != len(final["transactions"])
        or any(
            final["transactions"][leg]["amount"] != primary[k]["amount"] for k, leg in links.items()
        )
    ):
        fail("COVERAGE", 409)
    for c in data["aux"]["rows"]:
        choice = data["choices"][c["source"]]
        if choice["action"] == "aux":
            links[c["source"]] = links[choice["leg"]]
    reservations(db, row, links, parent)
    data.update(
        links=links,
        signature=final["signature"],
        book=final["closing"],
        books=final["books"],
        created={
            source: {
                "tx": final["transactions"][leg]["tx"],
                "revision": final["transactions"][leg]["revision"],
            }
            for source, leg in created.items()
        },
    )
    row.data = data
    row.slot = "active"
    row.state = "closed"
    row.version += 1
    return notice


def check_undo(db: Session, row: Reconciliation, snap: dict) -> None:
    data = row.data
    if row.slot != "active" or snap["signature"] != data["signature"]:
        fail("STALE", 409)
    if db.scalar(
        select(Reconciliation.id).where(
            Reconciliation.user_id == row.user_id,
            Reconciliation.account_id == row.account_id,
            Reconciliation.slot.in_(("active", "draft")),
            Reconciliation.id != row.id,
            Reconciliation.month >= row.month,
        )
    ):
        fail("DEPENDENCY", 409)
    if not data["created"]:
        return
    if not valid_target(snap, data["target"]):
        fail("TARGET", 409)
    ids = []
    for source, receipt in data["created"].items():
        if (
            snap["transactions"].get(data["links"][source], {}).get("revision")
            != receipt["revision"]
        ):
            fail("EDITED", 409)
        ids.append(receipt["tx"])
    if db.scalar(
        select(MCPSourceReference.id).where(
            MCPSourceReference.ledger_id == data["target"], MCPSourceReference.tx_sync_id.in_(ids)
        )
    ):
        fail("DEPENDENCY", 409)


def undo(db: Session, user: User, row: Reconciliation, snap: dict) -> dict:
    check_undo(db, row, snap)
    _, notice = write_transactions(db, user, row, snap, undo=True)
    data = row.data
    if notice:
        final = snapshot(db, user.id, row.account_id, row.month, data["zone"])
        if final["closing"] != data["before"] or set(final["transactions"]) != set(data["legs"]):
            fail("WRITE_COUNT", 409)
    for link in db.scalars(
        select(ReconciliationLink).where(
            ReconciliationLink.user_id == user.id, ReconciliationLink.report_id == row.id
        )
    ):
        db.delete(link)
    row.slot = None
    row.state = "reversed"
    row.version += 1
    db.flush()
    if data.get("parent"):
        previous = db.scalar(
            select(Reconciliation).where(
                Reconciliation.user_id == user.id,
                Reconciliation.id == data["parent"],
                Reconciliation.state == "superseded",
            )
        )
        if not previous:
            fail("STALE", 409)
        reservations(db, previous, previous.data["links"], None)
        previous.slot = "active"
        previous.state = "closed"
        previous.version += 1
    return notice

"""Read the owner's account legs from projections, independently of the UI ledger filter."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session

from ...models import (
    Ledger,
    LedgerMember,
    ReadTxProjection,
    UserAccountProjection,
    UserCategoryProjection,
)
from ...routers.read._shared import _is_ledger_deleted
from .statement import LIMIT, digest, fail, legacy_cents, period


def owned(db: Session, uid: str, *, lock: bool = False) -> dict[str, Ledger]:
    query = select(Ledger).where(Ledger.user_id == uid).order_by(Ledger.id)
    # On PostgreSQL FOR UPDATE conflicts with a new member's FK check until commit.
    if lock:
        query = query.with_for_update()
    return {b.id: b for b in db.scalars(query) if not _is_ledger_deleted(db, ledger_id=b.id)}


def targets(db: Session, uid: str, books: dict[str, Ledger]) -> list[dict]:
    shared = set(
        db.scalars(
            select(LedgerMember.ledger_id).where(
                LedgerMember.ledger_id.in_(books.keys()), LedgerMember.user_id != uid
            )
        )
    )
    return [
        {
            "id": b.id,
            "name": b.name or b.external_id,
            "writable": b.id not in shared and b.currency == "CNY",
        }
        for b in books.values()
    ]


def categories(db: Session, uid: str) -> dict[str, dict]:
    return {
        c.sync_id: {"id": c.sync_id, "name": c.name, "kind": c.kind, "parent": c.parent_name}
        for c in db.scalars(
            select(UserCategoryProjection)
            .where(UserCategoryProjection.user_id == uid)
            .order_by(UserCategoryProjection.sort_order, UserCategoryProjection.name)
        )
        if c.name and c.kind in ("income", "expense")
    }


def account(db: Session, uid: str, aid: str) -> UserAccountProjection:
    card = db.get(UserAccountProjection, (uid, aid))
    if not card or card.account_type != "bank_card":
        fail("ACCOUNT", 404)
    if card.currency != "CNY":
        fail("CURRENCY")
    return card


def utc(date: datetime) -> datetime:
    return date.astimezone(timezone.utc) if date.tzinfo else date.replace(tzinfo=timezone.utc)


def snapshot(db: Session, uid: str, aid: str, month: str, zone: str, *, lock: bool = False) -> dict:
    start, end, _ = period(month, zone)
    books = owned(db, uid, lock=lock)
    if not books:
        fail("ACCOUNT", 404)
    card = account(db, uid, aid)
    initial = legacy_cents(card.initial_balance or 0)
    opening = initial
    closing = initial
    contributions = {k: 0 for k in books}
    rows: dict[str, dict] = {}
    nearby = []
    tx = ReadTxProjection
    # No cross-scope transaction id assumptions. Transfers contribute once per side.
    direct = and_(tx.tx_type.in_(("income", "expense")), tx.account_sync_id == aid)
    transfer = and_(
        tx.tx_type == "transfer", or_(tx.from_account_sync_id == aid, tx.to_account_sync_id == aid)
    )
    past = select(
        tx.ledger_id,
        tx.tx_type,
        tx.amount,
        tx.currency_code,
        tx.from_account_sync_id,
        tx.to_account_sync_id,
    ).where(tx.ledger_id.in_(books.keys()), tx.happened_at < start, or_(direct, transfer))

    def movement(r) -> int:
        if (r.currency_code or books[r.ledger_id].currency) != "CNY":
            fail("CURRENCY")
        if r.tx_type == "transfer" and (
            not r.from_account_sync_id
            or not r.to_account_sync_id
            or r.from_account_sync_id == r.to_account_sync_id
        ):
            fail("TRANSFER")
        amount = legacy_cents(r.amount)
        if amount < 0:
            fail("PRECISION")
        return (
            -amount
            if r.tx_type == "expense" or r.tx_type == "transfer" and r.from_account_sync_id == aid
            else amount
        )

    for old in db.execute(past.execution_options(yield_per=1000)):
        opening += movement(old)
    closing = opening
    unassigned = and_(
        tx.tx_type.in_(("income", "expense")),
        tx.account_sync_id.is_(None),
        tx.happened_at >= start,
        tx.happened_at < end,
    )
    query = (
        select(tx)
        .where(
            tx.ledger_id.in_(books.keys()),
            tx.happened_at >= start - timedelta(days=1),
            tx.happened_at < end + timedelta(days=1),
            or_(direct, transfer, unassigned),
        )
        .order_by(tx.happened_at, tx.ledger_id, tx.sync_id)
    )
    for r in db.scalars(query):
        when = utc(r.happened_at)
        loose = r.tx_type != "transfer" and not r.account_sync_id
        if loose and (r.currency_code or books[r.ledger_id].currency) != "CNY":
            continue
        if loose or not start <= when < end:
            if (r.currency_code or books[r.ledger_id].currency) == "CNY":
                nearby.append(
                    {
                        "at": when.isoformat(),
                        "amount": movement(r),
                        "reason": "unassigned" if loose else "adjacent",
                        "book": books[r.ledger_id].name or books[r.ledger_id].external_id,
                        "label": (r.note or r.category_name or "")[:100],
                    }
                )
            continue
        value = movement(r)
        leg = (
            ("out" if r.from_account_sync_id == aid else "in")
            if r.tx_type == "transfer"
            else "main"
        )
        key = digest([r.ledger_id, r.sync_id, leg])
        rows[key] = {
            "id": key,
            "ledger": r.ledger_id,
            "tx": r.sync_id,
            "leg": leg,
            "at": when.isoformat(),
            "amount": value,
            "category": r.category_name,
            "label": (r.note or "")[:100],
            "tags": (r.tags_csv or "")[:100],
            "revision": digest(
                [
                    r.source_change_id,
                    r.amount,
                    r.currency_code,
                    r.category_sync_id,
                    r.note,
                    r.tag_sync_ids_json,
                    r.attachments_json,
                    r.exclude_from_budget,
                    r.exclude_from_stats,
                    when.isoformat(),
                    r.tx_type,
                    r.account_sync_id,
                    r.from_account_sync_id,
                    r.to_account_sync_id,
                ]
            ),
        }
        closing += value
        contributions[r.ledger_id] += value
    if max(abs(opening), abs(closing)) > LIMIT:
        fail("MONEY")
    scope = targets(db, uid, books)
    for ledger in scope:
        ledger["movement"] = contributions[ledger["id"]]
    identity = [
        aid,
        card.currency,
        card.card_last_four,
        initial,
        opening,
        sorted(books),
        month,
        zone,
    ]
    legs = [[k, v["amount"], v["at"]] for k, v in rows.items()]
    return {
        "opening": opening,
        "closing": closing,
        "books": scope,
        "transactions": rows,
        "nearby": nearby,
        "name": card.name,
        "suffix": card.card_last_four,
        "signature": digest([identity, legs]),
        "revision": digest([identity, scope, card.source_change_id, rows, nearby]),
    }

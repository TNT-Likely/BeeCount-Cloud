"""Read-only total budget forecast. Use the scheduler's cursor, never its write path."""

from datetime import datetime, timezone, tzinfo
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from .mcp.rule_tools import next_occurrence
from .models import Ledger, MCPStateRecord, UserAccountProjection
from .schemas import ReadBudgetReserveItemOut


def reserve_cursor(db: Session, ledger_id: str, end: datetime) -> list:
    """A posting claims a rule, then advances its revision or retires the rule."""
    return list(db.execute(
        select(MCPStateRecord.id, MCPStateRecord.revision, MCPStateRecord.status)
        .where(
            MCPStateRecord.ledger_id == ledger_id,
            MCPStateRecord.kind == "recurring_rule",
            MCPStateRecord.status.in_(("active", "executing")),
            MCPStateRecord.next_due_at < end,
        )
        .order_by(MCPStateRecord.id)
    ))


def recurring_reserve(
    db: Session, ledger: Ledger, start: datetime, end: datetime, *, zone: tzinfo = timezone.utc
) -> tuple[float, list[ReadBudgetReserveItemOut]] | None:
    """Expand the same cursor once for the total and its read-only breakdown."""
    schedules = db.execute(
        select(MCPStateRecord.status, MCPStateRecord.data_json).where(
            MCPStateRecord.ledger_id == ledger.id,
            MCPStateRecord.kind == "recurring_rule",
            MCPStateRecord.status.in_(("active", "executing")),
            MCPStateRecord.next_due_at < end,
        )
    ).all()
    accounts = None
    base = ledger.currency.upper()
    pending: list[ReadBudgetReserveItemOut] = []
    for status, data in schedules:
        rule = data["rule"]
        tx = rule["transaction"]
        if (
            not rule.get("enabled", True)
            or tx.get("tx_type", "expense") != "expense"
            or tx.get("exclude_from_budget")
        ):
            continue
        index, due = next_occurrence(data, data["next_index"], earliest=start)
        if due is None or due >= end:
            continue
        # The scheduler may already have written the transaction but not advanced its cursor.
        if status == "executing":
            return None
        account = None
        if tx.get("account_id") or tx.get("account"):
            if accounts is None:
                accounts = db.scalars(
                    select(UserAccountProjection).where(
                        UserAccountProjection.user_id == ledger.user_id
                    )
                ).all()
            matches = [
                a
                for a in accounts
                if (
                    a.sync_id == tx["account_id"]
                    if tx.get("account_id")
                    else a.name == tx["account"]
                )
            ]
            if len(matches) != 1 or matches[0].hidden:
                continue
            account = matches[0]
        amount = tx.get("native_amount")
        if amount is None:
            currency = tx.get("currency") or (account.currency if account else None) or base
            if currency.strip().upper() != base:
                return None  # Never silently equate different currencies or fetch a rate on a read.
            amount = tx["amount"]
        while due is not None and due < end:
            pending.append(
                ReadBudgetReserveItemOut(
                    due_date=due.astimezone(zone).date(), name=rule["name"], amount=amount
                )
            )
            index, due = next_occurrence(data, index + 1)
    pending.sort(key=lambda item: (item.due_date, item.name, item.amount))
    total = sum((Decimal(str(row.amount)) for row in pending), Decimal(0))
    return float(total), pending

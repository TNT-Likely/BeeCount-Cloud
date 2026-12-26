"""Single-ledger annual story. Never send transaction rows to the player."""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import Depends, HTTPException, Query, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...annual_story import EmptyYear, Problem, bounds, rollup
from ...database import get_db
from ...deps import get_current_user
from ...models import ReadTxProjection, User
from ._category_hierarchy import load_owner_hierarchies
from ._shared import _READ_SCOPE_DEP, _require_ledger, router


@router.get("/ledgers/{ledger_external_id}/annual-story")
def annual_story(
    ledger_external_id: str,
    response: Response,
    year: int = Query(ge=1901, le=9997),
    zone: str = Query(min_length=1, max_length=80),
    preview: bool = False,
    _scopes: set[str] = Depends(_READ_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict | None:
    response.headers["Cache-Control"] = "private, no-store"
    ledger, _ = _require_ledger(
        db, user_id=current_user.id, ledger_external_id=ledger_external_id, is_admin=False
    )
    try:
        tz = ZoneInfo(zone)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise HTTPException(422, "Invalid time zone") from exc

    now = datetime.now(timezone.utc)
    try:
        previous, _, start, cutoff, stop = bounds(year, ledger.month_start_day, tz, now)
        if preview and cutoff < stop:
            return None
        tx = ReadTxProjection
        criteria = (
            tx.ledger_id == ledger.id,
            tx.exclude_from_stats.is_(False),
            tx.tx_type.in_(("income", "expense")),
            tx.happened_at >= (start if preview else previous).astimezone(timezone.utc),
            tx.happened_at < cutoff.astimezone(timezone.utc),
        )
        if preview:
            # A narrow timestamp scan keeps amounts, categories and notes out
            # of the invitation and handles DST in the selected time zone.
            days = set()
            entries = 0
            for stamp in db.scalars(
                select(tx.happened_at).where(*criteria).execution_options(yield_per=500)
            ):
                if stamp.tzinfo is None:
                    stamp = stamp.replace(tzinfo=timezone.utc)
                days.add(stamp.astimezone(tz).date())
                entries += 1
            return {"active": len(days), "entries": entries} if entries else None

        # Shared ledgers use the owner's category hierarchy, never the viewer's.
        tree = load_owner_hierarchies(db, [ledger.user_id])[ledger.user_id]
        query = (
            select(
                tx.tx_type,
                tx.amount,
                tx.native_amount,
                tx.currency_code,
                tx.happened_at,
                tx.category_sync_id,
                tx.category_name,
                tx.category_kind,
            )
            .where(*criteria)
            .execution_options(yield_per=500)
        )

        def rows():
            for row in db.execute(query).mappings():
                cat, parent = tree.resolve_tx_category(
                    category_sync_id=row["category_sync_id"],
                    category_name=row["category_name"],
                    category_kind=row["category_kind"] or row["tx_type"],
                )
                label = (
                    (parent.name if parent else None)
                    or (cat.parent_name if cat and cat.level == 2 else None)
                    or (cat.name if cat else None)
                    or row["category_name"]
                )
                yield {**row, "category_name": label}

        story, _stats = rollup(
            rows(),
            {"currency": ledger.currency, "month_start_day": ledger.month_start_day},
            {},
            year,
            zone,
            now,
            "web",
        )
        return story
    except EmptyYear:
        return None
    except Problem as exc:
        raise HTTPException(422, "Invalid annual report data") from exc

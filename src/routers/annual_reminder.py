"""Atomic, account-scoped annual reminder. No ledger data is needed to arbitrate."""

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import get_current_user, require_any_scopes
from ..models import AnnualReminder as Reminder
from ..models import User
from ..security import SCOPE_APP_WRITE, SCOPE_WEB_WRITE

router = APIRouter()
_write = require_any_scopes(SCOPE_APP_WRITE, SCOPE_WEB_WRITE)


class Action(BaseModel):
    action: Literal["status", "claim", "hide", "view", "mute", "enable", "undo"]
    year: int = Field(ge=1901, le=9997)


@router.post("/annual-reminder")
def annual_reminder(
    command: Action,
    response: Response,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    _scopes: set[str] = Depends(_write),
) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    user_id = user.id
    year = command.year
    granted = False
    if command.action != "status":
        insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
        db.execute(
            insert(Reminder)
            .values(user_id=user_id)
            .on_conflict_do_nothing(index_elements=["user_id"])
        )
        change = update(Reminder).where(Reminder.user_id == user_id)
        # Concurrent tabs and devices compete on the same guarded UPDATE. A
        # client timeout cannot result in a second invitation after a retry.
        if command.action == "claim":
            result = db.execute(
                change.where(
                    Reminder.muted.is_(False),
                    Reminder.shown_year < year,
                    Reminder.hidden_year < year,
                    Reminder.viewed_year < year,
                ).values(
                    shown_year=year, shown_at=int(datetime.now(timezone.utc).timestamp() * 1000)
                )
            )
            granted = result.rowcount == 1
        elif command.action == "hide":
            db.execute(change.where(Reminder.hidden_year < year).values(hidden_year=year))
        elif command.action == "view":
            db.execute(change.where(Reminder.viewed_year < year).values(viewed_year=year))
        elif command.action == "enable":
            # Only the eight-second undo restores an existing invitation bar.
            db.execute(
                change.where(Reminder.hidden_year < Reminder.shown_year).values(
                    hidden_year=Reminder.shown_year
                )
            )
            db.execute(change.values(muted=False))
        else:
            db.execute(change.values(muted=command.action == "mute"))
        db.commit()

    row = db.get(Reminder, user_id)
    return {
        "granted": granted,
        "muted": row.muted if row else False,
        "shownYear": row.shown_year if row else 0,
        "shownAt": row.shown_at if row else 0,
        "viewedYear": row.viewed_year if row else 0,
        "hiddenYear": row.hidden_year if row else 0,
    }

"""Recurring reservations are a read-only forecast, never an early posting."""

from datetime import datetime, timezone

import pytest
from sqlalchemy import select
from test_mcp_attachments import ledger as ledger
from test_mcp_attachments import run
from test_recurring_app_cloud import sample, submit

from src.mcp import rule_tools
from src.models import Ledger, MCPStateRecord
from src.recurring_budget import recurring_reserve
from src.routers.read import ledgers


@pytest.fixture(autouse=True)
def fixed_rule_clock(ledger, monkeypatch):
    # Rule creation skips past dates. Keep the first debit independent of the CI clock.
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 12, 15, 4, tzinfo=timezone.utc).astimezone(tz)

    monkeypatch.setattr(rule_tools, "datetime", Clock)
    monkeypatch.setattr(ledgers, "datetime", Clock)


def usage(ctx, *, reserve=True):
    response = ctx.client.get(
        f"/api/v1/read/ledgers/{ctx.ledger_id}/budgets/usage",
        headers=ctx.headers,
        params={"include_recurring": True} if reserve else {},
    )
    assert response.status_code == 200, response.text
    return response.json()


def create_total_budget(ledger):
    detail = ledger.client.get(f"/api/v1/read/ledgers/{ledger.ledger_id}", headers=ledger.headers)
    res = ledger.client.post(
        f"/api/v1/write/ledgers/{ledger.ledger_id}/budgets",
        headers=ledger.headers,
        json={"type": "total", "amount": 1000, "base_change_id": detail.json()["source_change_id"]},
    )
    assert res.status_code == 200, res.text


def test_reserve_becomes_used_once_and_is_opt_in(ledger, monkeypatch):
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2030, 1, 1, tzinfo=timezone.utc).astimezone(tz)

    monkeypatch.setattr(ledgers, "datetime", Clock)
    create_total_budget(ledger)
    draft = sample()
    draft["data"].update(day_of_month=10, transaction={"amount": 100})
    submit(ledger, draft)
    original = usage(ledger, reserve=False)
    before = usage(ledger)
    assert "recurring_reserve" not in original
    assert "recurring_reserve_items" not in original
    assert original["items"] == before["items"]
    assert before["items"][0]["used"] == 0
    assert before["recurring_reserve"] == 100
    assert before["recurring_reserve_items"] == [
        {"name": draft["data"]["name"], "due_date": "2030-01-10", "amount": 100}
    ]
    assert usage(ledger) == before

    due = datetime(2030, 1, 10, 12, tzinfo=timezone.utc)
    assert len(run(rule_tools.execute_due_rules(now=due))) == 1
    assert run(rule_tools.execute_due_rules(now=due)) == []
    after = usage(ledger)
    assert after["items"][0]["used"] == 100
    assert after["recurring_reserve"] == 0
    assert after["recurring_reserve_items"] == []
    for result in (before, after):
        assert 1000 - result["items"][0]["used"] - result["recurring_reserve"] == 900


def test_posting_between_usage_and_reserve_does_not_free_up_money(ledger, monkeypatch):
    import src.recurring_budget as budget

    create_total_budget(ledger)
    schedule(ledger, starts_at="2026-12-18", day_of_month=18, transaction={"amount": 100})
    original = budget.recurring_reserve

    def post_then_read(*args, **kwargs):
        due = datetime(2026, 12, 18, 12, tzinfo=timezone.utc)
        assert len(run(rule_tools.execute_due_rules(now=due))) == 1
        return original(*args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(budget, "recurring_reserve", post_then_read)
        during = usage(ledger)
    assert during["recurring_reserve"] is None
    assert during["recurring_reserve_items"] is None
    after = usage(ledger)
    assert after["items"][0]["used"] == 100
    assert after["recurring_reserve"] == 0


def test_spring_dst_uses_the_offset_at_each_period_boundary(ledger, monkeypatch):
    class NewYorkClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2027, 3, 14, 4, 30, tzinfo=timezone.utc).astimezone(tz)

    monkeypatch.setattr(ledgers, "datetime", NewYorkClock)
    create_total_budget(ledger)
    schedule(ledger, starts_at="2027-04-01T00:30:00", day_of_month=1, time_zone="America/New_York")
    url = f"/api/v1/read/ledgers/{ledger.ledger_id}/budgets/usage"
    params = {"include_recurring": True, "tz_offset_minutes": -300, "time_zone": "America/New_York"}
    result = ledger.client.get(url, headers=ledger.headers, params=params).json()
    assert result["recurring_reserve_items"] == []
    assert result["recurring_reserve"] == 0
    assert datetime.fromisoformat(result["period_start"]) == datetime(2027, 3, 1, 5, tzinfo=timezone.utc)
    assert datetime.fromisoformat(result["period_end"]) == datetime(2027, 4, 1, 4, tzinfo=timezone.utc)
    params["time_zone"] = "Invalid/Timezone"
    assert ledger.client.get(url, headers=ledger.headers, params=params).status_code == 422


def forecast(ctx, start=8):
    begin, end = ledgers._current_period_range(start, datetime(2030, 1, 10, tzinfo=timezone.utc))
    with ctx.sessions() as db:
        book = db.scalar(select(Ledger).where(Ledger.external_id == ctx.ledger_id))
        result = recurring_reserve(db, book, begin, end)
        return result[0] if result is not None else None


def schedule(ctx, **fields):
    draft = sample()
    draft["data"].update(fields)
    return submit(ctx, draft)


def test_detail_in_ledger_calendar_sorted_and_includes_repeated_payments(ledger):
    with ledger.sessions() as db:
        book = db.scalar(select(Ledger).where(Ledger.external_id == ledger.ledger_id))
        book.month_start_day = 12
        db.commit()
    create_total_budget(ledger)
    for name, amount, day in [
        ("星河视频", 50, "2027-01-10"),
        ("音乐会员", 20, "2026-12-18"),
        ("下期", 80, "2027-01-12"),
    ]:
        schedule(
            ledger,
            name=name,
            starts_at=day + "T00:30:00",
            day_of_month=int(day[-2:]),
            time_zone="Asia/Shanghai",
            transaction={"amount": amount},
        )
    schedule(
        ledger,
        name="每周配送",
        frequency="weekly",
        day_of_month=None,
        day_of_week=1,
        starts_at="2026-12-21T00:30:00",
        ends_at="2026-12-28",
        time_zone="Asia/Shanghai",
        transaction={"amount": 15},
    )
    url = f"/api/v1/read/ledgers/{ledger.ledger_id}/budgets/usage"
    params = {"include_recurring": True, "tz_offset_minutes": 480}
    result = ledger.client.get(url, headers=ledger.headers, params=params).json()
    assert result["recurring_reserve_items"] == [
        {"name": "音乐会员", "amount": 20, "due_date": "2026-12-18"},
        {"name": "每周配送", "amount": 15, "due_date": "2026-12-21"},
        {"name": "每周配送", "amount": 15, "due_date": "2026-12-28"},
        {"name": "星河视频", "amount": 50, "due_date": "2027-01-10"},
    ]
    assert result["recurring_reserve"] == 100
    assert result["items"][0]["used"] == 0
    assert ledger.client.get(url, headers=ledger.headers, params=params).json() == result


def test_backlog_keeps_current_period_reserved_until_each_debit_posts(ledger, monkeypatch):
    class January(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2027, 1, 25, tzinfo=timezone.utc).astimezone(tz)

    create_total_budget(ledger)
    schedule(ledger, starts_at="2026-12-18", day_of_month=18, transaction={"amount": 100})
    monkeypatch.setattr(ledgers, "datetime", January)
    now = January.now(timezone.utc)
    # December is overdue too. Its posting belongs to the previous period.
    for expected_date in ("2026-12-18", "2027-01-18"):
        result = usage(ledger)
        assert result["items"][0]["used"] == 0
        assert result["recurring_reserve"] == 100
        assert [item["due_date"] for item in result["recurring_reserve_items"]] == ["2027-01-18"]
        posted = run(rule_tools.execute_due_rules(now=now))
        assert len(posted) == 1 and posted[0]["due"].startswith(expected_date)
    after = usage(ledger)
    assert after["items"][0]["used"] == 100
    assert after["recurring_reserve"] == 0
    assert after["recurring_reserve_items"] == []
    assert run(rule_tools.execute_due_rules(now=now)) == []


@pytest.mark.parametrize("reason", ["executing", "unpriced"])
def test_uncertain_rule_never_turns_a_known_subtotal_into_disposable_cash(ledger, reason):
    create_total_budget(ledger)
    schedule(ledger, name="Known", starts_at="2026-12-18", day_of_month=18, transaction={"amount": 20})
    schedule(ledger, name="Pending", starts_at="2026-12-19", day_of_month=19, transaction={"amount": 80})
    assert usage(ledger)["recurring_reserve"] == 100
    with ledger.sessions() as db:
        rows = db.scalars(select(MCPStateRecord).where(MCPStateRecord.kind == "recurring_rule"))
        row = next(r for r in rows if r.data_json["rule"]["name"] == "Pending")
        if reason == "executing":
            row.status = "executing"
        else:
            data = row.data_json
            row.data_json = {
                **data,
                "rule": {**data["rule"], "transaction": {"currency": "USD", "amount": 80}},
            }
        db.commit()
    result = usage(ledger)
    assert result["recurring_reserve"] is None
    assert result["recurring_reserve_items"] is None
    assert result["items"] == usage(ledger, reserve=False)["items"]


def test_custom_period_counts_only_eligible_unposted_expenses(ledger):
    # [Jan 8, Feb 8) includes Jan 8, 18, 28 and Feb 7. The end date is inclusive.
    schedule(
        ledger,
        frequency="daily",
        day_of_month=None,
        starts_at="2030-01-08",
        interval=10,
        ends_at="2030-02-07",
        transaction={"amount": 2.1, "exclude_from_stats": True},
    )
    schedule(ledger, day_of_month=8, starts_at="2030-02-08")
    schedule(ledger, day_of_month=10, enabled=False)
    schedule(ledger, transaction={"amount": 14, "tx_type": "income"})
    schedule(ledger, transaction={"amount": 3, "exclude_from_budget": True})
    schedule(ledger, day_of_month=10, ends_at="2030-01-07")
    assert forecast(ledger) == 8.4


def test_explicit_base_value_wins_and_unpriced_foreign_currency_is_not_added(ledger):
    schedule(ledger, transaction={"currency": "USD", "amount": 10, "native_amount": 72})
    assert forecast(ledger) == 72
    with ledger.sessions() as db:
        row = db.scalar(select(MCPStateRecord).where(MCPStateRecord.kind == "recurring_rule"))
        data = row.data_json
        row.data_json = {
            **data,
            "rule": {**data["rule"], "transaction": {"currency": "USD", "amount": 10}},
        }
        db.commit()
    assert forecast(ledger) is None


def test_reserve_toggle_keeps_posted_spending_in_the_same_local_period(ledger, monkeypatch):
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            # 00:30 in Shanghai on Jan 1. UTC still sees the December payment.
            return datetime(2029, 12, 31, 16, 30, tzinfo=timezone.utc).astimezone(tz)

    monkeypatch.setattr(ledgers, "datetime", Clock)
    create_total_budget(ledger)
    schedule(ledger, starts_at="2029-12-01", day_of_month=10, time_zone="Asia/Shanghai")
    due = datetime(2029, 12, 10, 12, tzinfo=timezone.utc)
    assert len(run(rule_tools.execute_due_rules(now=due))) == 1
    assert usage(ledger, reserve=False)["items"][0]["used"] == 32  # Legacy UTC caller.
    url = f"/api/v1/read/ledgers/{ledger.ledger_id}/budgets/usage"
    params = {"tz_offset_minutes": 480}
    off = ledger.client.get(url, headers=ledger.headers, params=params).json()
    on = ledger.client.get(
        url, headers=ledger.headers, params={**params, "include_recurring": True}
    ).json()
    assert "recurring_reserve" not in off and on["recurring_reserve"] == 32
    assert off["items"][0]["used"] == on["items"][0]["used"] == 0


def test_midnight_in_shanghai_uses_the_new_period(ledger, monkeypatch):
    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2029, 12, 31, 16, 30, tzinfo=timezone.utc).astimezone(tz)

    monkeypatch.setattr(ledgers, "datetime", Clock)
    schedule(ledger, day_of_month=10, time_zone="Asia/Shanghai")
    response = ledger.client.get(
        f"/api/v1/read/ledgers/{ledger.ledger_id}/budgets/usage",
        headers=ledger.headers,
        params={"include_recurring": True, "tz_offset_minutes": 480},
    )
    assert response.status_code == 200
    assert response.json()["recurring_reserve"] == 32


@pytest.mark.parametrize("state", ["paused", "completed", "deleted", "executing"])
def test_non_active_rules_never_double_count(ledger, state):
    schedule(ledger)
    with ledger.sessions() as db:
        row = db.scalar(select(MCPStateRecord).where(MCPStateRecord.kind == "recurring_rule"))
        row.status = state
        db.commit()
    if state == "executing":
        assert (
            forecast(ledger) is None
        )  # Posting may have been committed before cursor advancement.
    else:
        assert forecast(ledger) == 0

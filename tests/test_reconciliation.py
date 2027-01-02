"""Authenticated Web API through production diff writer, projections and private receipts."""

import json
from datetime import datetime, timezone
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from test_mcp_attachments import ledger as ledger
from test_mcp_attachments import run

from src.config import get_settings
from src.mcp import capability_tools as cap
from src.mcp.tools import write_tools
from src.models import Ledger, LedgerMember, ReadTxProjection, ReconciliationLink, SyncChange
from src.services.reconciliation.statement import cents, parse, period

BASE = "/api/v1/reconciliations"
HEAD = "posted_at,amount,status,merchant,event_id,currency,account\n"
STORE = "2026-12-28 18:33,-128.50,posted,Store,abc,CNY,0826\n"
BUS = "2026-12-30 09:10,-80,posted,Bus,def,CNY,0826\n"
WALLET = "posted_at,amount,status,merchant,event_id,bank_event_id\n2026-12-28 18:32,-128.50,paid,Shop,wx1,abc\n"


@pytest.fixture
def rec(ledger, monkeypatch):
    monkeypatch.setattr(get_settings(), "reconciliation_mode", "full")
    ledger.card = run(
        cap.manage_account(
            ledger.user,
            "create",
            ledger.ledger_id,
            cap.AccountFields(
                name="Card",
                currency="CNY",
                account_type="bank_card",
                card_last_four="0826",
                initial_balance=8641.10,
            ),
        )
    )["sync_ids"][0]
    ledger.cat = run(
        cap.manage_category(
            ledger.user,
            "create",
            ledger.ledger_id,
            cap.CategoryFields(name="Transport", kind="expense"),
        )
    )["sync_ids"][0]
    ledger.target = call(ledger, "GET", "/options")["books"][0]["id"]
    return ledger


def call(rec, method, path, *, status=200, version=None, key=None, auth=None, **kw):
    headers = dict(auth or rec.headers)
    if version is not None:
        headers["If-Match"] = str(version)
    if key:
        headers["Idempotency-Key"] = key
    res = rec.client.request(method, BASE + path, headers=headers, **kw)
    assert res.status_code == status, res.text[:900]
    return res.json()


def create(rec, amount, time="2026-12-28T18:32:00+08:00"):
    run(
        write_tools.create_transaction(
            rec.user,
            ledger_id=rec.ledger_id,
            amount=amount,
            account_id=rec.card,
            note="Original",
            happened_at=time,
        )
    )


def prepare(rec, content=STORE + BUS, wallet=WALLET, status=200, preview=False, **patch):
    settings = dict(
        account=rec.card,
        month="2026-12",
        opening="8641.10",
        closing="8432.60",
        complete=True,
        target=rec.target,
    )
    files = {"bank": ("bank.csv", HEAD + content)}
    if wallet:
        files["aux"] = ("wallet.csv", wallet)
    return call(
        rec,
        "POST",
        "/sessions?preview=true" if preview else "/sessions",
        status=status,
        data={"settings": json.dumps({**settings, **patch})},
        files=files,
    )


def action(rec, row, name, **kw):
    return call(rec, "POST", "/sessions/" + row["id"] + "/" + name, version=row["version"], **kw)


def pick(rec, row, decisions, **kw):
    return call(
        rec,
        "PATCH",
        "/sessions/" + row["id"] + "/decisions",
        version=row["version"],
        json={"decisions": decisions},
        **kw,
    )


def ready(rec):
    create(rec, 128.5)
    row = prepare(rec)
    first, second = [x["source"] for x in row["bank"]["rows"]]
    aux = row["aux"]["rows"][0]["source"]
    leg = next(iter(row["transactions"]))
    changes = [
        dict(source=first, leg=leg, action="link"),
        dict(source=aux, action="aux", leg=first),
        dict(source=second, action="create", category=rec.cat, note="Bus"),
    ]
    result = pick(rec, row, changes)
    assert result["blockers"] == []
    return result


def confirm(rec, row, mode="commit", **kw):
    review = action(rec, row, "review?action=" + mode)
    payload = {"token": review["token"], "expires": review["expires"], "confirm": True}
    return action(rec, row, "apply?action=" + mode, json=payload, key=uuid4().hex, **kw)


def get(rec, row):
    return call(rec, "GET", "/sessions/" + row["id"])


def test_month_end_two_receipts_single_transaction_and_undo(rec):
    create(rec, 10, "2027-01-01T00:00:00+08:00")
    row = ready(rec)
    assert row["snapshot"]["closing"] == 851260 and row["delta"] == -8000
    review = action(rec, row, "review")
    assert review["linked"] == 1 and review["created"] == 1
    key = uuid4().hex
    payload = {"confirm": True, "token": review["token"], "expires": review["expires"]}
    result = action(rec, row, "apply?action=commit", json=payload, key=key)
    assert result == action(rec, row, "apply?action=commit", json=payload, key=key)
    assert result == call(rec, "GET", "/operations/" + key)
    action(rec, row, "apply?action=commit", json={**payload, "confirm": False}, key=key, status=409)
    report = get(rec, row)
    assert (
        report["state"] == "closed"
        and report["snapshot"]["closing"] == 843260
        and not report["stale"]
    )
    with rec.sessions() as db:
        assert db.query(ReconciliationLink).count() == 3
        assert db.query(ReadTxProjection).count() == 3
        events = db.scalars(select(SyncChange).where(SyncChange.entity_type == "transaction")).all()
        assert len(events) == 3
        assert not any("bank_source" in json.dumps(e.payload_json) for e in events)
    confirm(rec, report, "undo")
    assert get(rec, row)["snapshot"]["closing"] == 851260
    with rec.sessions() as db:
        assert not db.query(ReconciliationLink).count()
        assert db.query(ReadTxProjection).count() == 2
        assert (
            db.query(SyncChange).filter_by(action="delete", entity_type="transaction").count() == 1
        )


def test_phone_sync_between_review_and_commit(rec):
    row = ready(rec)
    review = action(rec, row, "review")
    create(rec, 80, "2026-12-30T09:10:00+08:00")
    res = action(
        rec,
        row,
        "apply?action=commit",
        key=uuid4().hex,
        status=409,
        json={"token": review["token"], "expires": review["expires"], "confirm": True},
    )
    assert res["error_code"] == "STALE"
    after = action(rec, row, "refresh")
    missing = row["bank"]["rows"][1]["source"]
    assert after["invalidated"] == [missing]
    assert len(after["choices"]) == 2
    leg = next(k for k, t in after["transactions"].items() if t["amount"] == -8000)
    final = pick(rec, after, [dict(action="link", source=missing, leg=leg)])
    assert confirm(rec, final)["created_ids"] == []
    with rec.sessions() as db:
        assert db.query(ReadTxProjection).count() == 2
        assert db.query(SyncChange).filter_by(entity_type="transaction").count() == 2


def test_owner_only_and_late_sharing(rec):
    row = ready(rec)
    user, _, headers = rec.register("stranger@example.com")
    call(rec, "GET", "/sessions/" + row["id"], auth=headers, status=404)
    call(rec, "GET", "/history?account_id=" + rec.card, auth=headers, status=404)
    with rec.sessions() as db:
        db.add(LedgerMember(ledger_id=rec.target, user_id=user.id, role="editor"))
        db.commit()
    call(rec, "GET", "/sessions/" + row["id"], auth=headers, status=404)
    assert "TARGET" in get(rec, row)["blockers"]
    action(rec, row, "review", status=409)
    with rec.sessions() as db:
        assert db.query(ReadTxProjection).count() == 1


def test_rollback_on_reservation_error(rec, monkeypatch):
    from src.services.reconciliation import posting

    row = ready(rec)
    save = posting.reservations

    def broken(*args):
        save(*args)
        raise HTTPException(status_code=409, detail="test fault")

    monkeypatch.setattr(posting, "reservations", broken)
    confirm(rec, row, status=409)
    with rec.sessions() as db:
        assert db.query(ReconciliationLink).count() == 0
        assert db.query(ReadTxProjection).count() == 1
        assert db.query(SyncChange).filter_by(entity_type="transaction").count() == 1
    assert get(rec, row)["state"] == "draft"


def test_reopen_keeps_entries_and_blocks_unsafe_undo(rec):
    row = ready(rec)
    created = confirm(rec, row)["created_ids"][0]
    closed = get(rec, row)
    again = action(rec, closed, "reopen")
    assert again["blockers"] == [] and again["delta"] == 0
    assert confirm(rec, again)["created_ids"] == []
    assert get(rec, row)["state"] == "superseded"
    confirm(rec, get(rec, again), "undo")
    with rec.sessions() as db:
        tx = db.get(ReadTxProjection, (rec.target, created))
        tx.note = "subsequent edit"
        db.commit()
    first = get(rec, row)
    assert first["state"] == "closed"
    assert action(rec, first, "review?action=undo", status=409)["error_code"] == "EDITED"


def test_zero_difference_not_coverage_and_cas(rec):
    row = prepare(
        rec, BUS + BUS.replace("def", "ghi").replace("-80", "80"), None, closing="8641.10"
    )
    assert row["snapshot"]["closing"] == row["closing"]
    assert row["blockers"] == ["PENDING"]
    action(rec, row, "review", status=409)
    pick(
        rec, row, [dict(source=row["bank"]["rows"][0]["source"], action="defer", reason="transit")]
    )
    pick(rec, row, [], status=412)
    saved = get(rec, row)
    assert saved["version"] == 2 and saved["blockers"] == ["PENDING"]
    call(rec, "DELETE", "/sessions/" + saved["id"], version=2)
    call(rec, "GET", "/sessions/" + saved["id"], status=404)


def test_same_value_different_charges_one_occupant(rec):
    create(rec, 80)
    create(rec, 80, "2026-12-28T18:34:00+08:00")
    row = prepare(rec, BUS + BUS.replace("def", "ghi"), None, closing="8481.10")
    a, b = row["transactions"]
    choices = [dict(action="link", leg=a, source=x["source"]) for x in row["bank"]["rows"]]
    assert pick(rec, row, choices, status=409)["error_code"] == "OCCUPIED"
    choices[1]["leg"] = b
    assert not pick(rec, row, choices)["blockers"]


def test_coverage_account_boundary_and_balance_only(rec):
    bad = prepare(rec, closing="8432.61")
    assert "COVERAGE" in bad["blockers"]
    assert prepare(rec, closing="8432.61")["id"] == bad["id"]
    assert prepare(rec, status=409)["error_code"] == "DRAFT_EXISTS"
    req = {"account": rec.card, "month": "2026-12", "closing": "0"}
    assert call(rec, "POST", "/balance-preview", json=req)["closing"] == 0
    record = call(rec, "POST", "/balances", json=req)
    assert record["state"] == "balance"
    action(rec, record, "review", status=409)
    assert prepare(rec, BUS.replace("0826", "1234"), None, status=422)["error_code"] == "ACCOUNT"


def test_disabled_write_does_not_disable_history(rec, monkeypatch):
    row = ready(rec)
    monkeypatch.setattr(get_settings(), "reconciliation_mode", "draft")
    assert get(rec, row)["state"] == "draft"
    action(rec, row, "review", status=403)


def test_split_columns_duplicates_and_malformed_rows():
    def read(s):
        return parse(
            s.encode(),
            {},
            namespace=["owner", "account", "bank"],
            month="2026-12",
            zone="Asia/Shanghai",
            posted_only=False,
            suffix="0826",
        )

    split = "入账日期,交易摘要,收入,支出,状态,流水号\n2026/12/1,消费,,80,已入账,1\n"
    assert read(split)["rows"][0]["amount"] == -8000
    duplicate = read(HEAD + BUS + BUS + BUS.replace("posted", "pending"))
    assert len(duplicate["rows"]) == 1 and len(duplicate["skipped"]) == 2
    for content in (
        HEAD + BUS + BUS.replace("-80", "-70"),
        HEAD + BUS.replace("CNY", "USD"),
        HEAD + BUS.replace("posted", "???"),
        HEAD + BUS.replace("2026-12", "2026-11"),
        split.replace(",,80", ",20,80"),
        HEAD + BUS + ",",
        "missing,amount\nx,10",
    ):
        with pytest.raises(HTTPException):
            read(content)
    for v in ("1e3", "3.456", "NaN", "1,2", ""):
        with pytest.raises(HTTPException):
            cents(v)
    start, end, _ = period("2026-12", "Asia/Shanghai")
    assert (
        start.isoformat() == "2026-11-30T16:00:00+00:00"
        and end.isoformat() == "2026-12-31T16:00:00+00:00"
    )


def test_replace_requires_unchanged_preview_and_preserves_only_safe_choices(rec):
    row = ready(rec)
    updates = dict(
        content=STORE + BUS.replace("Bus", "Rail"),
        replace_id=row["id"],
        replace_version=row["version"],
    )
    diff = prepare(rec, preview=True, **updates)
    assert diff["changed"] == 1 and diff["kept"] == 1
    assert get(rec, row)["version"] == row["version"]
    assert prepare(rec, status=409, **updates)["error_code"] == "STALE"
    assert (
        prepare(rec, status=409, replacement_token=diff["token"], closing="0", **updates)[
            "error_code"
        ]
        == "STALE"
    )
    new = prepare(rec, replacement_token=diff["token"], **updates)
    assert len(new["choices"]) == 1 and new["version"] == row["version"] + 1
    assert get(rec, row)["bank"]["rows"][1]["label"] == "Rail"
    prepare(rec, preview=True, status=412, **updates)


def test_report_list_revalidates_prior_balance_and_omits_future_changes(rec):
    row = ready(rec)
    confirm(rec, row)

    def history():
        return call(rec, "GET", "/history?account_id=" + rec.card)

    assert history()[0]["stale"] is False
    create(rec, 6, "2027-01-01T00:00:00+08:00")
    assert history()[0]["stale"] is False
    create(rec, 7, "2026-11-30T23:59:59+08:00")
    assert history()[0]["stale"] is True and get(rec, row)["stale"] is True
    assert history()[0]["book"] == 843260


def test_transfer_sides_other_owned_books_and_member_scope(rec):
    outsider, _, _ = rec.register("joined@example.com")
    with rec.sessions() as db:
        foreign = db.scalar(select(Ledger).filter_by(user_id=outsider.id))
        other = Ledger(user_id=rec.user.id, name="Shared owned", external_id="other")
        db.add(other)
        db.flush()
        db.add(LedgerMember(ledger_id=foreign.id, user_id=rec.user.id, role="editor"))
        db.add(LedgerMember(ledger_id=other.id, user_id=outsider.id, role="viewer"))
        for book_id, sender, receiver, amount, key in [
            (rec.target, "cash", rec.card, 500, "in"),
            (other.id, rec.card, "cash", 350, "out"),
            (foreign.id, "cash", rec.card, 60, "other"),
            (other.id, "cash", "card-same-name", 7, "similar"),
        ]:
            db.add(
                ReadTxProjection(
                    ledger_id=book_id,
                    user_id=rec.user.id,
                    tx_type="transfer",
                    amount=amount,
                    happened_at=datetime(2026, 12, 3, 12, tzinfo=timezone.utc),
                    sync_id=key,
                    from_account_sync_id=sender,
                    to_account_sync_id=receiver,
                    exclude_from_stats=True,
                    exclude_from_budget=True,
                )
            )
        db.commit()
    row = prepare(
        rec,
        "2026-12-03,500,posted,Transfer,A,CNY,0826\n2026-12-04,-350,posted,Transfer,B,CNY,0826\n",
        None,
        closing="8791.10",
    )
    assert sorted((b["movement"], b["writable"]) for b in row["snapshot"]["books"]) == [
        (-35000, False),
        (50000, True),
    ]
    assert {t["leg"] for t in row["transactions"].values()} == {"in", "out"}
    links = [
        dict(
            source=r["source"],
            action="link",
            leg=next(k for k, t in row["transactions"].items() if t["amount"] == r["amount"]),
        )
        for r in row["bank"]["rows"]
    ]
    assert confirm(rec, pick(rec, row, links))["created_ids"] == []
    assert call(rec, "GET", "/history?account_id=" + rec.card)[0]["stale"] is False


def test_zero_activity_requires_attestation_and_stays_distinct_from_balance(rec):
    assert prepare(rec, "", None, closing="8641.10", status=422)["error_code"] == "EMPTY"
    draft = prepare(rec, "", None, closing="8641.10", zero_activity=True)
    shortcut = call(rec, "GET", "/options")["accounts"][0]["recent"]
    assert shortcut == {"month": "2026-12", "draft": True, "id": draft["id"]}
    assert confirm(rec, draft)["created_ids"] == []
    assert call(rec, "GET", "/options")["accounts"][0]["recent"]["draft"] is False
    assert get(rec, draft)["state"] == "closed"
    with rec.sessions() as db:
        assert db.query(SyncChange).filter_by(entity_type="transaction").count() == 0


def test_no_implicit_currency_override_and_no_truncation_of_loose_candidates(rec):
    csv = HEAD + BUS.replace("CNY", "USD").replace("Bus", "CNY")
    forged = dict(
        date="posted_at",
        amount="amount",
        currency="merchant",
        account="account",
        id="event_id",
        status="status",
    )
    with pytest.raises(HTTPException) as error:
        parse(
            csv.encode(),
            forged,
            namespace=[rec.user.id, rec.card, "bank"],
            month="2026-12",
            zone="Asia/Shanghai",
            posted_only=False,
            suffix="0826",
        )
    assert error.value.detail["error_code"] == "MAPPING"
    with rec.sessions() as db:
        db.add_all(
            [
                ReadTxProjection(
                    ledger_id=rec.target,
                    user_id=rec.user.id,
                    tx_type="expense",
                    amount=80,
                    happened_at=datetime(2026, 12, 30, 12, tzinfo=timezone.utc),
                    sync_id=f"unassigned-{n}",
                )
                for n in range(31)
            ]
        )
        db.commit()
    row = prepare(rec, BUS, None, closing="8561.10")
    assert len(row["nearby"]) == 31 and row["transactions"] == {}
    assert row["snapshot"]["closing"] == 864110
    assert "PENDING" in row["blockers"]


def test_earlier_source_cannot_be_occupied_twice_across_periods(rec):
    row = ready(rec)
    confirm(rec, row)
    next_month = prepare(
        rec,
        BUS.replace("2026-12-30", "2027-01-03"),
        None,
        month="2027-01",
        opening="8432.60",
        closing="8352.60",
    )
    checked = pick(
        rec,
        next_month,
        [dict(action="create", source=next_month["bank"]["rows"][0]["source"], category=rec.cat)],
    )
    assert checked["blockers"] == ["OCCUPIED"]
    assert action(rec, checked, "review", status=409)["error_code"] == "OCCUPIED"
    assert (
        action(rec, get(rec, row), "review?action=undo", status=409)["error_code"] == "DEPENDENCY"
    )
    call(rec, "DELETE", "/sessions/" + next_month["id"], version=checked["version"])
    confirm(rec, get(rec, row), "undo")
    with rec.sessions() as db:
        assert db.query(ReadTxProjection).count() == 1


def test_csv_handoff_maps_time_direction_and_only_an_unambiguous_account(rec):
    csv = "类型,分类,金额,币种,账户,备注,时间\n支出,交通,80.00,CNY,Card,Bus,2026-12-30 09:10:00\n"
    settings = dict(
        account=rec.card,
        month="2026-12",
        opening="8641.10",
        closing="8561.10",
        complete=True,
        posted_only=True,
    )
    data = {"settings": json.dumps(settings)}
    files = {"bank": ("ledger.csv", csv)}
    draft = call(rec, "POST", "/sessions", data=data, files=files)
    assert draft["bank"]["rows"][0]["amount"] == -8000
    assert "COVERAGE" not in draft["blockers"]
    bad = csv.replace("Card", "Other")
    assert (
        call(rec, "POST", "/sessions", data=data, files={"bank": ("ledger.csv", bad)}, status=422)[
            "error_code"
        ]
        == "ACCOUNT"
    )
    from src.models import UserAccountProjection

    with rec.sessions() as db:
        db.add(
            UserAccountProjection(
                user_id=rec.user.id,
                sync_id="another",
                name="Card",
                account_type="bank_card",
                currency="CNY",
                card_last_four="0826",
            )
        )
        db.commit()
    assert (
        call(rec, "POST", "/sessions", data=data, files=files, status=422)["error_code"]
        == "ACCOUNT"
    )

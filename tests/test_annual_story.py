"""Exercise the production auth, sync projection and summary endpoint on isolated SQLite."""

from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path

import pytest
from sqlalchemy import select
from test_analytics_exclude_flags import _make_client, _push, _two_tokens

from src.main import app
from src.models import Ledger, ReadTxProjection

URL = "/api/v1/read/ledgers/year-test/annual-story"
PARAMS = {"year": 2024, "zone": "Asia/Shanghai"}


@pytest.fixture
def story_client():
    client, factory = _make_client()
    try:
        mobile, web = _two_tokens(client, "year@example.org")
        push = {"Authorization": f"Bearer {mobile}"}
        _push(
            client,
            push,
            "year-test",
            "ledger",
            "year-test",
            {
                "syncId": "year-test",
                "ledgerName": "PRIVATE_LEDGER",
                "currency": "CNY",
                "monthStartDay": 10,
            },
        )
        yield client, factory, push, {"Authorization": f"Bearer {web}"}
    finally:
        app.dependency_overrides.clear()
        client.close()


def test_scope_bounds_and_privacy(story_client):
    client, _, push, headers = story_client
    assert client.get(URL, params=PARAMS).status_code in (401, 403)
    assert client.get(URL, params=PARAMS, headers=push).status_code == 403
    assert (
        client.get(URL, params={**PARAMS, "zone": "Invalid/Zone"}, headers=headers).status_code
        == 422
    )
    empty = client.get(URL, params=PARAMS, headers=headers)
    assert empty.status_code == 200 and empty.json() is None
    for i, (when, kind, excluded) in enumerate(
        [
            ("2023-01-09T16:00:00Z", "income", False),
            ("2024-01-09T16:00:00Z", "expense", False),
            ("2024-02-29T08:00:00Z", "expense", True),
            ("2024-06-10T00:00:00Z", "transfer", False),
            ("2025-01-09T15:59:59Z", "income", False),
            ("2025-01-09T16:00:00Z", "expense", False),
        ]
    ):
        sid = f"PRIVATE_TX_{i}"
        _push(
            client,
            push,
            "year-test",
            "transaction",
            sid,
            {
                "syncId": sid,
                "type": kind,
                "amount": 1.05,
                "categoryName": "餐饮",
                "happenedAt": when,
                "note": "PRIVATE_NOTE",
                "accountName": "PRIVATE_ACCOUNT",
                "excludeFromStats": excluded,
            },
        )
    res = client.get(URL, params=PARAMS, headers=headers)
    assert res.status_code == 200 and "no-store" in res.headers["cache-control"]
    assert "PRIVATE_" not in res.text
    data = res.json()
    assert client.get(URL, params={**PARAMS, "preview": True}, headers=headers).json() == {
        "entries": 2,
        "active": 2,
    }
    assert data["firstDay"] == 10 and data["entries"] == 2 and data["active"] == 2
    assert len(data["days"]) == 366 and data["days"][0] == data["days"][-1] == 1
    assert data["totals"] == ["105", "105"] and data["previous"] == ["105", "0"]
    assert data["hours"][0] == 1 and data["categories"][0]["name"] == "餐饮"
    _, other = _two_tokens(client, "stranger@example.org")
    assert (
        client.get(URL, params=PARAMS, headers={"Authorization": f"Bearer {other}"}).status_code
        == 404
    )


def test_no_page_cap_and_no_partial_currency_totals(story_client):
    client, factory, _, headers = story_client
    with factory() as db:
        ledger = db.scalar(select(Ledger).where(Ledger.external_id == "year-test"))
        common = dict(
            user_id=ledger.user_id,
            ledger_id=ledger.id,
            tx_type="expense",
            happened_at=datetime(2024, 2, 29, tzinfo=timezone.utc),
            amount=0.03,
        )
        db.execute(
            ReadTxProjection.__table__.insert(),
            [{**common, "sync_id": str(i)} for i in range(10001)],
        )
        db.commit()
        data = client.get(URL, params=PARAMS, headers=headers).json()
        assert data["entries"] == 10001 and data["totals"] == ["0", "30003"]
        db.add(ReadTxProjection(**common, sync_id="foreign", currency_code="USD"))
        db.commit()
        data = client.get(URL, params=PARAMS, headers=headers).json()
        assert data["entries"] == 10002 and data["missing"] == 1
        assert data["months"] is data["totals"] is data["previous"] is None
        assert not data["categories"]


def test_pinned_aggregate():
    source = Path(__file__).resolve().parents[1] / "src/annual_story.py"
    assert (
        sha256(source.read_bytes()).hexdigest()
        == "b75bb7a3d7a3d7287504e4cd20f5ff2799fd2168be44dbe57567dd3c16e76163"
    )


def test_reminders_cross_client_and_private_preview(story_client):
    client, _, app_headers, web_headers = story_client
    params = {**PARAMS, "preview": True}
    assert client.get(URL, params=params, headers=web_headers).json() is None
    for i, kind in enumerate(["expense", "income", "transfer", "expense"]):
        sid = f"demo-{i}"
        _push(
            client,
            app_headers,
            "year-test",
            "transaction",
            sid,
            {
                "syncId": sid,
                "type": kind,
                "amount": 7.21,
                "categoryName": "PRIVATE",
                "excludeFromStats": i == 3,
                "happenedAt": f"2024-02-01T0{i}:00:00Z",
            },
        )
    assert client.get(URL, params=params, headers=web_headers).json() == {"active": 1, "entries": 2}
    route = "/api/v1/profile/annual-reminder"

    def send(headers, action, year=2024):
        r = client.post(route, headers=headers, json={"year": year, "action": action})
        assert r.status_code == 200, r.text
        assert "no-store" in r.headers["cache-control"]
        return r.json()

    assert client.post(route, json={"action": "claim", "year": 2024}).status_code in (401, 403)
    assert send(app_headers, "claim")["granted"]
    assert not send(web_headers, "claim")["granted"]
    assert send(web_headers, "status")["shownAt"] > 0
    assert send(web_headers, "mute")["muted"]
    assert not send(app_headers, "claim", 2025)["granted"]
    restored = send(app_headers, "undo")
    assert not restored["muted"] and restored["hiddenYear"] == 0
    send(web_headers, "mute")
    assert send(app_headers, "enable")["hiddenYear"] == 2024
    assert not send(web_headers, "claim")["granted"]
    assert send(web_headers, "claim", 2025)["granted"]
    assert send(app_headers, "view", 2026)["viewedYear"] == 2026
    assert send(web_headers, "view", 2024)["viewedYear"] == 2026
    assert not send(web_headers, "claim", 2026)["granted"]
    assert send(web_headers, "hide", 2027)["hiddenYear"] == 2027
    assert not send(app_headers, "claim", 2027)["granted"]
    _, other = _two_tokens(client, "new-annual@example.org")
    assert send({"Authorization": f"Bearer {other}"}, "claim")["granted"]


def test_simultaneous_app_web_claims(tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from src.database import Base, get_db

    engine = create_engine(f"sqlite:///{tmp_path / 'concurrent.sqlite'}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine)

    def session():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = session
    try:
        client = TestClient(app)
        mobile, web = _two_tokens(client, "parallel@example.org")
        gate = Barrier(3, timeout=5)

        def claim(token):
            gate.wait()
            r = client.post(
                "/api/v1/profile/annual-reminder",
                headers={"Authorization": f"Bearer {token}"},
                json={"year": 2025, "action": "claim"},
            )
            assert r.status_code == 200
            return r.json()

        with ThreadPoolExecutor(3) as pool:
            results = list(pool.map(claim, [mobile, web, web]))
        assert sum(r["granted"] for r in results) == 1
        assert len({r["shownAt"] for r in results}) == 1
    finally:
        app.dependency_overrides.clear()
        client.close()
        engine.dispose()

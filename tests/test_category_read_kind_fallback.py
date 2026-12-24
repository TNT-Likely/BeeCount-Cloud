"""Legacy categories with unknown kinds stay readable and never break the Web page."""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app
from src.models import Ledger, User, UserCategoryProjection


def _make_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    session_factory = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override():
        db = session_factory()
        try:
            yield db
        finally:
            db.close()

    previous = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override
    return TestClient(app), session_factory, previous


def _register(client: TestClient, email: str) -> dict:
    res = client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": "123456",
            "client_type": "app",
            "device_name": "pytest-app",
            "platform": "app",
        },
    )
    assert res.status_code == 200, res.text
    return res.json()


def _login_web(client: TestClient, email: str) -> dict:
    res = client.post(
        "/api/v1/auth/login",
        json={
            "email": email,
            "password": "123456",
            "client_type": "web",
            "device_name": "pytest-web",
            "platform": "web",
        },
    )
    assert res.status_code == 200, res.text
    return res.json()


def _seed_ledger(client: TestClient, token: str, device_id: str, ledger_id: str) -> None:
    now = datetime.now(timezone.utc).isoformat()
    content = (
        f'{{"ledgerName":"{ledger_id}","currency":"CNY","count":0,'
        '"items":[],"accounts":[],"categories":[],"tags":[]}'
    )
    res = client.post(
        "/api/v1/sync/push",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "device_id": device_id,
            "changes": [
                {
                    "ledger_id": ledger_id,
                    "entity_type": "ledger_snapshot",
                    "entity_sync_id": ledger_id,
                    "action": "upsert",
                    "payload": {"content": content},
                    "updated_at": now,
                }
            ],
        },
    )
    assert res.status_code == 200, res.text


def test_category_reads_normalize_unknown_kind_without_touching_storage():
    client, session_factory, previous = _make_client()
    email = "legacy-category-kind@example.com"
    ledger_id = "legacy-kind-ledger"
    bad = [
        ("cat-bad-17", "2026-10-31 15", "17"),
        ("cat-bad-23", "2026-10-30 09", "23"),
        ("cat-bad-27", "2026-10-28 18", "27"),
        ("cat-bad-52", "2026-11-03 19", "52"),
        ("cat-bad-54", "2026-10-30 17", "54"),
    ]
    try:
        owner = _register(client, email)
        _seed_ledger(client, owner["access_token"], owner["device_id"], ledger_id)
        web = _login_web(client, email)

        with session_factory() as db:
            user = db.scalar(select(User).where(User.email == email))
            assert user is not None
            user_id = user.id
            ledger = db.scalar(
                select(Ledger).where(
                    Ledger.user_id == user_id,
                    Ledger.external_id == ledger_id,
                )
            )
            assert ledger is not None
            rows = [
                UserCategoryProjection(
                    user_id=user_id,
                    sync_id=sync_id,
                    name=name,
                    kind=kind,
                    level=1,
                    sort_order=0,
                    source_change_id=0,
                )
                for sync_id, name, kind in bad
            ]
            rows.extend(
                [
                    UserCategoryProjection(
                        user_id=user_id, sync_id="cat-expense", name="餐饮",
                        kind="expense", level=1, sort_order=1, source_change_id=0,
                    ),
                    UserCategoryProjection(
                        user_id=user_id, sync_id="cat-income", name="工资",
                        kind="income", level=1, sort_order=2, source_change_id=0,
                    ),
                    UserCategoryProjection(
                        user_id=user_id, sync_id="cat-transfer", name="转账",
                        kind="transfer", level=1, sort_order=3, source_change_id=0,
                    ),
                ]
            )
            db.add_all(rows)
            db.commit()

        headers = {"Authorization": f"Bearer {web['access_token']}"}
        for path in (
            "/api/v1/read/workspace/categories?limit=500",
            f"/api/v1/read/ledgers/{ledger_id}/categories",
        ):
            res = client.get(path, headers=headers)
            assert res.status_code == 200, res.text
            by_id = {row["id"]: row for row in res.json()}
            for sync_id, name, _ in bad:
                assert by_id[sync_id]["kind"] == "expense", (path, by_id[sync_id])
                assert by_id[sync_id]["name"] == name
            assert by_id["cat-expense"]["kind"] == "expense"
            assert by_id["cat-income"]["kind"] == "income"
            assert by_id["cat-transfer"]["kind"] == "transfer"

        with session_factory() as db:
            stored = dict(
                db.execute(
                    select(UserCategoryProjection.sync_id, UserCategoryProjection.kind)
                    .where(UserCategoryProjection.user_id == user_id)
                ).all()
            )
        for sync_id, _, kind in bad:
            assert stored[sync_id] == kind
    finally:
        client.close()
        if previous is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = previous

"""信用卡账单日当天消费归属偏好（billing_day_rule）Cloud 同步与投影契约测试：

- user-global account push payload 带 `billingDayRule`（`next_cycle` | `current_cycle`）
  → 落 `user_account_projection.billing_day_rule`（alembic 0028）
- 未带 / 未同步时为 None（Web 端回退默认 `next_cycle` 计入下期）；非法值防御性落 None
- partial-update（后续 push 只改 name、不带 billingDayRule 键）保持原值（CLAUDE.md merge 契约）
- `/sync/pull` 原样透传 `billingDayRule`；`/sync/full`（snapshot_builder.build）保留已设偏好
- `/read/ledgers/{id}/accounts`、`/read/workspace/accounts`、`/ledgers/{id}/shared-resources`
  随账户投影下发 `billing_day_rule`
- Web `POST`/`PATCH /write/ledgers/{id}/accounts` 读写/缺键保留/显式清空并反向发射 `SyncChange`
- 多账本场景：跨账本去重一致，且 `/read/workspace/transactions` 按 `account_sync_id` + 带时区偏移 `date_from` 过滤正确
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app
from src.models import Ledger, SyncChange, User, UserAccountProjection
from src.snapshot_builder import build


def _make_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TS = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override():
        db = TS()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    return TestClient(app), TS


def _iso(dt=None):
    return (dt or datetime.now(timezone.utc)).isoformat()


def _login(client, email, *, device_id="d1", client_type="app"):
    client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": "Pa$$word1!"},
    )
    r = client.post(
        "/api/v1/auth/login",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": device_id,
            "client_type": client_type,
            "device_name": "pytest",
            "platform": "test",
        },
    )
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _push(client, hdr, ledger_id, entity_type, sync_id, payload, *, device_id="d1", action="upsert"):
    body = {
        "ledger_id": ledger_id,
        "entity_type": entity_type,
        "entity_sync_id": sync_id,
        "action": action,
        "updated_at": _iso(),
        "payload": payload,
    }
    r = client.post(
        "/api/v1/sync/push",
        headers=hdr,
        json={"device_id": device_id, "changes": [body]},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _account_row(TS, email: str, sync_id: str) -> UserAccountProjection:
    with TS() as db:
        user_id = db.scalar(select(User.id).where(User.email == email))
        assert user_id is not None
        row = db.scalar(
            select(UserAccountProjection).where(
                UserAccountProjection.user_id == user_id,
                UserAccountProjection.sync_id == sync_id,
            )
        )
        assert row is not None
        db.expunge(row)
        return row


def _latest_account_change(TS, email: str, sync_id: str) -> SyncChange:
    with TS() as db:
        user_id = db.scalar(select(User.id).where(User.email == email))
        assert user_id is not None
        row = db.scalar(
            select(SyncChange)
            .where(
                SyncChange.user_id == user_id,
                SyncChange.entity_type == "account",
                SyncChange.entity_sync_id == sync_id,
            )
            .order_by(SyncChange.change_id.desc())
        )
        assert row is not None
        return row


def test_push_account_persists_billing_day_rule_and_sanitizes_invalid():
    client, TS = _make_client()
    try:
        tok = _login(client, "bdr1@t.com")
        hdr = {"Authorization": f"Bearer {tok}"}

        _push(
            client,
            hdr,
            "lg1",
            "account",
            "cc-1",
            {
                "syncId": "cc-1",
                "name": "招行 Visa",
                "type": "credit_card",
                "currency": "CNY",
                "billingDay": 5,
                "paymentDueDay": 23,
                "billingDayRule": "current_cycle",
            },
        )
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "cc-2",
            {
                "syncId": "cc-2",
                "name": "广发备用卡",
                "type": "credit_card",
                "currency": "CNY",
            },
        )
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "cc-3",
            {
                "syncId": "cc-3",
                "name": "异常值卡",
                "type": "credit_card",
                "currency": "CNY",
                "billingDayRule": "future_unknown_mode",
            },
        )

        assert _account_row(TS, "bdr1@t.com", "cc-1").billing_day_rule == "current_cycle"
        assert _account_row(TS, "bdr1@t.com", "cc-2").billing_day_rule is None
        assert _account_row(TS, "bdr1@t.com", "cc-3").billing_day_rule is None
    finally:
        app.dependency_overrides.clear()


def test_mobile_push_account_partial_update_keeps_billing_day_rule():
    """Merge 契约：先 push billingDayRule=current_cycle，再 push 只改 name 不带
    billingDayRule 键的 partial update —— 已存偏好必须保留。"""
    client, TS = _make_client()
    try:
        tok = _login(client, "bdr2@t.com")
        hdr = {"Authorization": f"Bearer {tok}"}

        _push(
            client,
            hdr,
            "lg1",
            "account",
            "cc-merge",
            {
                "syncId": "cc-merge",
                "name": "招行卡",
                "type": "credit_card",
                "currency": "CNY",
                "billingDay": 5,
                "billingDayRule": "current_cycle",
            },
        )
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "cc-merge",
            {"syncId": "cc-merge", "name": "招行白金卡"},
        )

        row = _account_row(TS, "bdr2@t.com", "cc-merge")
        assert row.name == "招行白金卡"
        assert row.billing_day_rule == "current_cycle"

        # 显式切换回 next_cycle 正常覆盖
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "cc-merge",
            {"syncId": "cc-merge", "name": "招行白金卡", "billingDayRule": "next_cycle"},
        )
        assert _account_row(TS, "bdr2@t.com", "cc-merge").billing_day_rule == "next_cycle"
    finally:
        app.dependency_overrides.clear()


def test_pull_and_snapshot_builder_roundtrip_billing_day_rule():
    client, TS = _make_client()
    try:
        tok = _login(client, "bdr3@t.com")
        hdr = {"Authorization": f"Bearer {tok}"}

        _push(
            client,
            hdr,
            "lg1",
            "ledger",
            "lg1",
            {"syncId": "lg1", "ledgerName": "日常", "currency": "CNY"},
        )
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "cc-set",
            {
                "syncId": "cc-set",
                "name": "招行卡",
                "type": "credit_card",
                "currency": "CNY",
                "billingDay": 5,
                "billingDayRule": "current_cycle",
            },
        )
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "cc-unset",
            {
                "syncId": "cc-unset",
                "name": "普通卡",
                "type": "credit_card",
                "currency": "CNY",
                "billingDay": 10,
            },
        )

        r = client.get("/api/v1/sync/pull?since=0", headers=hdr)
        assert r.status_code == 200, r.text
        changes = [c for c in r.json()["changes"] if c["entity_sync_id"] == "cc-set"]
        assert len(changes) == 1
        assert changes[0]["payload"]["billingDayRule"] == "current_cycle"

        with TS() as db:
            ledger = db.scalar(select(Ledger).where(Ledger.external_id == "lg1"))
            assert ledger is not None
            snap = build(db, ledger)
        by_id = {acc["syncId"]: acc for acc in snap["accounts"]}
        assert by_id["cc-set"]["billingDayRule"] == "current_cycle"
        assert "billingDayRule" not in by_id["cc-unset"]
    finally:
        app.dependency_overrides.clear()


def test_read_endpoints_and_multi_ledger_workspace_tx_filter():
    client, TS = _make_client()
    try:
        app_tok = _login(client, "bdr4@t.com", device_id="d-app", client_type="app")
        web_tok = _login(client, "bdr4@t.com", device_id="d-web", client_type="web")
        hdr_app = {"Authorization": f"Bearer {app_tok}"}
        hdr_web = {"Authorization": f"Bearer {web_tok}"}

        _push(
            client,
            hdr_app,
            "lg-main",
            "ledger",
            "lg-main",
            {"syncId": "lg-main", "ledgerName": "日常", "currency": "CNY"},
            device_id="d-app",
        )
        _push(
            client,
            hdr_app,
            "lg-trip",
            "ledger",
            "lg-trip",
            {"syncId": "lg-trip", "ledgerName": "旅行", "currency": "CNY"},
            device_id="d-app",
        )
        _push(
            client,
            hdr_app,
            "lg-main",
            "account",
            "cc-multi",
            {
                "syncId": "cc-multi",
                "name": "招行 Visa",
                "type": "credit_card",
                "currency": "CNY",
                "billingDay": 5,
                "paymentDueDay": 23,
                "billingDayRule": "current_cycle",
            },
            device_id="d-app",
        )
        # 一笔早于 2026-11-05 00:00+08:00（UTC 2026-11-04 16:00），一笔在账期内（跨账本）
        _push(
            client,
            hdr_app,
            "lg-main",
            "transaction",
            "tx-before",
            {
                "syncId": "tx-before",
                "type": "expense",
                "amount": 520.0,
                "happenedAt": "2026-11-04T15:30:00Z",
                "accountId": "cc-multi",
                "accountName": "招行 Visa",
            },
            device_id="d-app",
        )
        _push(
            client,
            hdr_app,
            "lg-trip",
            "transaction",
            "tx-in-cycle",
            {
                "syncId": "tx-in-cycle",
                "type": "expense",
                "amount": 1000.0,
                "happenedAt": "2026-11-04T16:30:00Z",
                "accountId": "cc-multi",
                "accountName": "招行 Visa",
            },
            device_id="d-app",
        )

        # /read/ledgers/{id}/accounts 下发 billing_day_rule
        r_ledger = client.get("/api/v1/read/ledgers/lg-main/accounts", headers=hdr_web)
        assert r_ledger.status_code == 200, r_ledger.text
        acc_ledger = next(x for x in r_ledger.json() if x["id"] == "cc-multi")
        assert acc_ledger["billing_day_rule"] == "current_cycle"

        # /read/workspace/accounts 多账本去重唯一 + 下发 billing_day_rule + 余额含两账本
        r_ws = client.get("/api/v1/read/workspace/accounts", headers=hdr_web)
        assert r_ws.status_code == 200, r_ws.text
        matches = [x for x in r_ws.json() if x["id"] == "cc-multi"]
        assert len(matches) == 1
        assert matches[0]["billing_day_rule"] == "current_cycle"
        assert matches[0]["balance"] == -1520.0

        # /read/workspace/transactions 带 +08:00 时区偏移的 date_from 按 UTC 准确过滤
        r_txs = client.get(
            "/api/v1/read/workspace/transactions",
            params={
                "account_sync_id": "cc-multi",
                "date_from": "2026-11-05T00:00:00+08:00",
                "limit": 100,
            },
            headers=hdr_web,
        )
        assert r_txs.status_code == 200, r_txs.text
        ids = [item["id"] for item in r_txs.json()["items"]]
        assert ids == ["tx-in-cycle"]
    finally:
        app.dependency_overrides.clear()


def test_web_write_account_billing_day_rule_lifecycle():
    client, TS = _make_client()
    try:
        app_tok = _login(client, "bdr5@t.com", device_id="d-app", client_type="app")
        web_tok = _login(client, "bdr5@t.com", device_id="d-web", client_type="web")
        hdr_app = {"Authorization": f"Bearer {app_tok}"}
        hdr_web = {"Authorization": f"Bearer {web_tok}", "X-Device-ID": "d-web"}

        _push(
            client,
            hdr_app,
            "lgw",
            "ledger",
            "lgw",
            {"syncId": "lgw", "ledgerName": "账本", "currency": "CNY"},
            device_id="d-app",
        )

        # 非法枚举应被 Pydantic 422 拒绝
        r_bad = client.post(
            "/api/v1/write/ledgers/lgw/accounts",
            headers=hdr_web,
            json={
                "base_change_id": 0,
                "name": "非法规则卡",
                "account_type": "credit_card",
                "billing_day": 5,
                "billing_day_rule": "bogus",
            },
        )
        assert r_bad.status_code == 422

        # POST 创建带 billing_day_rule=current_cycle
        r_create = client.post(
            "/api/v1/write/ledgers/lgw/accounts",
            headers=hdr_web,
            json={
                "base_change_id": 0,
                "name": "招行 Visa",
                "account_type": "credit_card",
                "currency": "CNY",
                "billing_day": 5,
                "payment_due_day": 23,
                "billing_day_rule": "current_cycle",
            },
        )
        assert r_create.status_code == 200, r_create.text
        acc_id = r_create.json()["entity_id"]
        assert _account_row(TS, "bdr5@t.com", acc_id).billing_day_rule == "current_cycle"

        # PATCH 只改 note、不带 billing_day_rule → 保持 current_cycle
        r_keep = client.patch(
            f"/api/v1/write/ledgers/lgw/accounts/{acc_id}",
            headers=hdr_web,
            json={"base_change_id": 0, "note": "主卡"},
        )
        assert r_keep.status_code == 200, r_keep.text
        row = _account_row(TS, "bdr5@t.com", acc_id)
        assert row.note == "主卡"
        assert row.billing_day_rule == "current_cycle"

        # PATCH 切换为 next_cycle → 写投影 + 反向 SyncChange 带 billingDayRule
        r_switch = client.patch(
            f"/api/v1/write/ledgers/lgw/accounts/{acc_id}",
            headers=hdr_web,
            json={"base_change_id": 0, "billing_day_rule": "next_cycle"},
        )
        assert r_switch.status_code == 200, r_switch.text
        assert _account_row(TS, "bdr5@t.com", acc_id).billing_day_rule == "next_cycle"
        change = _latest_account_change(TS, "bdr5@t.com", acc_id)
        assert change.payload_json.get("billingDayRule") == "next_cycle"

        # App 端 /sync/pull 可收到 billingDayRule
        r_pull = client.get("/api/v1/sync/pull?since=0", headers=hdr_app)
        assert r_pull.status_code == 200, r_pull.text
        acc_changes = [
            c
            for c in r_pull.json()["changes"]
            if c["entity_type"] == "account" and c["entity_sync_id"] == acc_id
        ]
        assert acc_changes[-1]["payload"]["billingDayRule"] == "next_cycle"

        # PATCH 显式传 null → 清空回未设置
        r_clear = client.patch(
            f"/api/v1/write/ledgers/lgw/accounts/{acc_id}",
            headers=hdr_web,
            json={"base_change_id": 0, "billing_day_rule": None},
        )
        assert r_clear.status_code == 200, r_clear.text
        assert _account_row(TS, "bdr5@t.com", acc_id).billing_day_rule is None
    finally:
        app.dependency_overrides.clear()

"""统一账户大改造（unified-accounts-overhaul Iter 1）& 账户不计入总资产（BeeCount #651）
Cloud 端全链路契约测试：

1. Alembic 迁移 0028 → 0029 → 0028 升级/回滚 + 既有行默认值验证
2. Sync push / pull / full snapshot / rebuild_from_snapshot 与 merge 缺键保留语义
3. Web POST/PATCH 写入与读端点（/read/ledgers/{id}/accounts、/read/workspace/accounts），
   含 `deposit` / `receivable` 新类型、跨账本去重与 `investment`/`deposit`/`loan`/`receivable`
   收支及转账余额计算
4. Workspace 净值历史 & MCP（`get_account_balances` / `get_net_worth_history` / `manage_account`
   / `list_accounts`）：跳过 `exclude_from_total` 账户 + `loan` 溢缴正余额对称计入正资产
   且不冲抵其他负债欠款
5. 共享账本隐私脱敏：`/ledgers/{id}/shared-resources` 与 WS `shared_resource_change`
   （含 `WebSocketRelay`）下发 `hidden` & `exclude_from_total` / `excludeFromTotal`，
   并对非 Owner 成员脱敏 `initial_balance` / `initialBalance` 为 `0.0`
"""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
import sqlalchemy as sa
from alembic.config import Config as AlembicConfig
from alembic.script import ScriptDirectory
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from alembic import command as alembic_command
from src import _mcp_internal_client, ws_relay
from src.config import get_settings
from src.database import Base, get_db
from src.deps import require_any_scopes
from src.main import app
from src.mcp import capability_tools as capabilities
from src.mcp import server as mcp_server
from src.mcp.tools import read_tools as rt
from src.mcp.tools import write_tools as wt
from src.models import (
    Ledger,
    LedgerMember,
    SyncChange,
    User,
    UserAccountProjection,
)
from src.projection import rebuild_from_snapshot
from src.routers import attachments as attachment_router
from src.routers.write import _shared as write_shared
from src.security import SCOPE_APP_WRITE, SCOPE_WEB_WRITE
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


def _run(coro):
    async def invoke():
        try:
            return await coro
        finally:
            await _mcp_internal_client.close_internal_client()

    return asyncio.run(invoke())


@pytest.fixture
def mcp_ctx(monkeypatch, tmp_path):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    sessions = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override_db():
        with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = override_db
    scope_dep = require_any_scopes(SCOPE_WEB_WRITE, SCOPE_APP_WRITE)
    app.dependency_overrides[write_shared._WRITE_SCOPE_DEP] = scope_dep
    app.dependency_overrides[attachment_router._WRITE_SCOPE_DEP] = scope_dep
    for module in (wt, rt, mcp_server):
        monkeypatch.setattr(module, "SessionLocal", sessions)
    monkeypatch.setattr(get_settings(), "attachment_storage_dir", str(tmp_path / "attachments"))
    client = TestClient(app)

    response = client.post(
        "/api/v1/auth/register",
        json={
            "email": "mcp-ex@example.com",
            "password": "Pa$$word1!",
            "client_type": "web",
            "device_name": "mcp-test",
            "platform": "web",
        },
    )
    assert response.status_code == 200, response.text
    auth = response.json()
    headers = {
        "Authorization": f"Bearer {auth['access_token']}",
        "X-Device-ID": auth["device_id"],
    }
    created = client.post(
        "/api/v1/write/ledgers",
        json={"ledger_name": "个人总账", "currency": "CNY"},
        headers=headers,
    )
    assert created.status_code == 200, created.text
    with sessions() as db:
        user = db.scalar(select(User).where(User.email == "mcp-ex@example.com"))
        assert user is not None
        db.expunge(user)

    try:
        yield SimpleNamespace(
            user=user,
            ledger_id=created.json()["entity_id"],
            headers=headers,
            client=client,
            sessions=sessions,
        )
    finally:
        app.dependency_overrides.clear()
        client.close()
        engine.dispose()


# --------------------------------------------------------------------------- #
# 1. Alembic 0028 → 0029 → 0028 迁移与回滚                                     #
# --------------------------------------------------------------------------- #


def test_alembic_0029_upgrade_downgrade(monkeypatch, tmp_path):
    """验证 0028 → 0029 → 0028 → head 迁移链、既有行 server_default=false 与回滚干净。"""
    repo_root = Path(__file__).resolve().parent.parent
    db_path = tmp_path / "alembic_0029.db"
    db_url = f"sqlite:///{db_path}"

    monkeypatch.setattr(get_settings(), "database_url", db_url)
    cfg = AlembicConfig(str(repo_root / "alembic.ini"))
    cfg.set_main_option("script_location", str(repo_root / "alembic"))
    cfg.set_main_option("sqlalchemy.url", db_url)

    script = ScriptDirectory.from_config(cfg)
    assert script.get_heads() == ["0029_account_exclude_from_total"]
    rev_0029 = script.get_revision("0029_account_exclude_from_total")
    assert rev_0029 is not None
    assert rev_0029.down_revision == "0028_account_billing_day_rule"

    # 1) 升到 0028，插入一条既有用户与账户行
    alembic_command.upgrade(cfg, "0028_account_billing_day_rule")
    engine = create_engine(db_url)
    try:
        cols_0028 = {c["name"] for c in sa.inspect(engine).get_columns("user_account_projection")}
        assert "exclude_from_total" not in cols_0028

        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO users (id, email, password_hash, is_admin, is_enabled, totp_enabled, created_at) "
                    "VALUES ('u-mig', 'mig@t.com', 'hash', 0, 1, 0, '2026-01-01 00:00:00')"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO user_account_projection "
                    "(user_id, sync_id, name, account_type, currency, initial_balance, source_change_id, hidden) "
                    "VALUES ('u-mig', 'acc-legacy', '老账户', 'cash', 'CNY', 500.0, 1, 0)"
                )
            )

        # 2) 升到 0029：列出现、NOT NULL、既有行默认 False
        alembic_command.upgrade(cfg, "0029_account_exclude_from_total")
        cols_0029 = {c["name"]: c for c in sa.inspect(engine).get_columns("user_account_projection")}
        assert "exclude_from_total" in cols_0029
        assert cols_0029["exclude_from_total"]["nullable"] is False

        with engine.connect() as conn:
            val = conn.execute(
                text(
                    "SELECT exclude_from_total FROM user_account_projection "
                    "WHERE user_id = 'u-mig' AND sync_id = 'acc-legacy'"
                )
            ).scalar_one()
            assert bool(val) is False

        # 3) 回滚到 0028：列被干净移除，数据仍完整
        alembic_command.downgrade(cfg, "0028_account_billing_day_rule")
        cols_after_down = {
            c["name"] for c in sa.inspect(engine).get_columns("user_account_projection")
        }
        assert "exclude_from_total" not in cols_after_down
        with engine.connect() as conn:
            name = conn.execute(
                text(
                    "SELECT name FROM user_account_projection "
                    "WHERE user_id = 'u-mig' AND sync_id = 'acc-legacy'"
                )
            ).scalar_one()
            assert name == "老账户"

        # 4) 再升回 head
        alembic_command.upgrade(cfg, "head")
        cols_head = {c["name"] for c in sa.inspect(engine).get_columns("user_account_projection")}
        assert "exclude_from_total" in cols_head
    finally:
        engine.dispose()


# --------------------------------------------------------------------------- #
# 2. Sync push / merge / pull / snapshot / rebuild_from_snapshot              #
# --------------------------------------------------------------------------- #


def test_mobile_push_account_partial_update_keeps_exclude_from_total():
    """merge 契约：partial update 不带 excludeFromTotal 键时保留原值；显式 False 覆盖。"""
    client, TS = _make_client()
    try:
        hdr = {"Authorization": f"Bearer {_login(client, 'ex1@t.com')}"}
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "acc-1",
            {
                "syncId": "acc-1",
                "name": "个税",
                "type": "cash",
                "currency": "CNY",
                "excludeFromTotal": True,
            },
        )
        assert _account_row(TS, "ex1@t.com", "acc-1").exclude_from_total is True

        # partial update 仅改名，不带 excludeFromTotal → 保留 True
        _push(client, hdr, "lg1", "account", "acc-1", {"syncId": "acc-1", "name": "个税改名"})
        row = _account_row(TS, "ex1@t.com", "acc-1")
        assert row.name == "个税改名"
        assert row.exclude_from_total is True

        # 显式 False → 覆盖为 False
        _push(client, hdr, "lg1", "account", "acc-1", {"syncId": "acc-1", "excludeFromTotal": False})
        assert _account_row(TS, "ex1@t.com", "acc-1").exclude_from_total is False

        # 新建不带 excludeFromTotal → 默认 False
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "acc-2",
            {"syncId": "acc-2", "name": "现金", "type": "cash", "currency": "CNY"},
        )
        assert _account_row(TS, "ex1@t.com", "acc-2").exclude_from_total is False
    finally:
        app.dependency_overrides.clear()


def test_pull_snapshot_builder_and_rebuild_preserve_exclude_from_total():
    """/sync/pull 透传、/sync/full (snapshot_builder.build) 显式输出、rebuild_from_snapshot 保留。"""
    client, TS = _make_client()
    try:
        hdr = {"Authorization": f"Bearer {_login(client, 'ex2@t.com')}"}
        _push(
            client,
            hdr,
            "lg1",
            "ledger",
            "lg1",
            {"syncId": "lg1", "ledgerName": "账本", "currency": "CNY"},
        )
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "acc-ex",
            {
                "syncId": "acc-ex",
                "name": "三年定存",
                "type": "deposit",
                "currency": "CNY",
                "initialBalance": 50000.0,
                "excludeFromTotal": True,
            },
        )
        _push(
            client,
            hdr,
            "lg1",
            "account",
            "acc-in",
            {
                "syncId": "acc-in",
                "name": "借给朋友",
                "type": "receivable",
                "currency": "CNY",
                "initialBalance": 2000.0,
            },
        )

        # /sync/pull 透传 excludeFromTotal 与 deposit/receivable 类型
        r_pull = client.get("/api/v1/sync/pull?since=0", headers=hdr)
        assert r_pull.status_code == 200, r_pull.text
        pulled_ex = next(
            c for c in r_pull.json()["changes"] if c["entity_sync_id"] == "acc-ex"
        )
        assert pulled_ex["payload"]["type"] == "deposit"
        assert pulled_ex["payload"]["excludeFromTotal"] is True

        # snapshot_builder.build 显式输出 excludeFromTotal
        with TS() as db:
            ledger = db.scalar(select(Ledger).where(Ledger.external_id == "lg1"))
            assert ledger is not None
            snap = build(db, ledger)
            ledger_id = ledger.id
            user_id = ledger.user_id

        by_id = {acc["syncId"]: acc for acc in snap["accounts"]}
        assert by_id["acc-ex"]["excludeFromTotal"] is True
        assert by_id["acc-ex"]["type"] == "deposit"
        assert by_id["acc-in"]["excludeFromTotal"] is False
        assert by_id["acc-in"]["type"] == "receivable"

        # 清空重建 projection，验证 rebuild_from_snapshot 还原 exclude_from_total
        with TS() as db:
            db.execute(sa.delete(UserAccountProjection).where(UserAccountProjection.user_id == user_id))
            db.commit()
            rebuild_from_snapshot(
                db,
                ledger_id=ledger_id,
                user_id=user_id,
                snapshot=snap,
                source_change_id=99,
            )
            db.commit()

        rebuilt_ex = _account_row(TS, "ex2@t.com", "acc-ex")
        rebuilt_in = _account_row(TS, "ex2@t.com", "acc-in")
        assert rebuilt_ex.exclude_from_total is True
        assert rebuilt_ex.account_type == "deposit"
        assert rebuilt_in.exclude_from_total is False
        assert rebuilt_in.account_type == "receivable"
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 3. Web 读写、deposit/receivable 类型、统一流水余额计算                         #
# --------------------------------------------------------------------------- #


def test_web_create_patch_and_unified_account_types_balances():
    """Web POST/PATCH exclude_from_total 与 deposit/receivable/investment/loan 统一流水与转账余额。"""
    client, TS = _make_client()
    try:
        hdr_app = {"Authorization": f"Bearer {_login(client, 'ex3@t.com', device_id='d-app')}"}
        hdr_web = {
            "Authorization": f"Bearer {_login(client, 'ex3@t.com', device_id='d-web', client_type='web')}",
            "X-Device-ID": "d-web",
        }
        _push(
            client,
            hdr_app,
            "lg1",
            "ledger",
            "lg1",
            {"syncId": "lg1", "ledgerName": "主账本", "currency": "CNY"},
            device_id="d-app",
        )
        _push(
            client,
            hdr_app,
            "lg2",
            "ledger",
            "lg2",
            {"syncId": "lg2", "ledgerName": "投资账本", "currency": "CNY"},
            device_id="d-app",
        )

        # Web POST 直接建 deposit 账户并开 exclude_from_total=True
        r_post = client.post(
            "/api/v1/write/ledgers/lg1/accounts",
            headers=hdr_web,
            json={
                "base_change_id": 0,
                "name": "招行定期",
                "account_type": "deposit",
                "currency": "CNY",
                "initial_balance": 10000.0,
                "exclude_from_total": True,
            },
        )
        assert r_post.status_code == 200, r_post.text
        deposit_id = r_post.json()["entity_id"]
        assert _account_row(TS, "ex3@t.com", deposit_id).exclude_from_total is True
        assert _account_row(TS, "ex3@t.com", deposit_id).account_type == "deposit"

        # PATCH 只改 note，不带 exclude_from_total → 保留 True
        r_patch_keep = client.patch(
            f"/api/v1/write/ledgers/lg1/accounts/{deposit_id}",
            headers=hdr_web,
            json={"base_change_id": 0, "note": "不可提前支取"},
        )
        assert r_patch_keep.status_code == 200, r_patch_keep.text
        assert _account_row(TS, "ex3@t.com", deposit_id).exclude_from_total is True

        # PATCH 显式改 False，验证反向 SyncChange 携带 excludeFromTotal=False
        r_patch_off = client.patch(
            f"/api/v1/write/ledgers/lg1/accounts/{deposit_id}",
            headers=hdr_web,
            json={"base_change_id": 0, "exclude_from_total": False},
        )
        assert r_patch_off.status_code == 200, r_patch_off.text
        assert _account_row(TS, "ex3@t.com", deposit_id).exclude_from_total is False
        with TS() as db:
            latest = db.scalar(
                select(SyncChange)
                .where(
                    SyncChange.entity_type == "account",
                    SyncChange.entity_sync_id == deposit_id,
                )
                .order_by(SyncChange.change_id.desc())
            )
            assert latest is not None
            assert latest.payload_json.get("excludeFromTotal") is False

        # 再切回 True，供读端点验证
        r_patch_on = client.patch(
            f"/api/v1/write/ledgers/lg1/accounts/{deposit_id}",
            headers=hdr_web,
            json={"base_change_id": 0, "exclude_from_total": True},
        )
        assert r_patch_on.status_code == 200, r_patch_on.text

        # Push investment / loan / receivable 账户 + 跨账本收支与转账流水
        for sid, name, atype, init_bal in [
            ("acc-inv", "沪深300", "investment", 20000.0),
            ("acc-loan", "房贷", "loan", -100000.0),
            ("acc-recv", "垫付报销", "receivable", 1500.0),
            ("acc-bank", "储蓄卡", "bank_card", 50000.0),
        ]:
            _push(
                client,
                hdr_app,
                "lg1",
                "account",
                sid,
                {
                    "syncId": sid,
                    "name": name,
                    "type": atype,
                    "currency": "CNY",
                    "initialBalance": init_bal,
                },
                device_id="d-app",
            )

        # 跨账本流水：
        # 1) 储蓄卡 -> 招行定期 转账 5000（deposit: 10000 + 5000 = 15000）
        _push(
            client,
            hdr_app,
            "lg1",
            "transaction",
            "tx-dep",
            {
                "syncId": "tx-dep",
                "type": "transfer",
                "amount": 5000.0,
                "fromAccountId": "acc-bank",
                "toAccountId": deposit_id,
                "happenedAt": "2026-02-01T00:00:00+00:00",
            },
            device_id="d-app",
        )
        # 2) lg2 投资收益 income 3200（investment: 20000 + 3200 = 23200）
        _push(
            client,
            hdr_app,
            "lg2",
            "transaction",
            "tx-inv-gain",
            {
                "syncId": "tx-inv-gain",
                "type": "income",
                "amount": 3200.0,
                "accountId": "acc-inv",
                "happenedAt": "2026-02-02T00:00:00+00:00",
            },
            device_id="d-app",
        )
        # 3) 储蓄卡 -> 房贷 还本金转账 4000（loan: -100000 + 4000 = -96000）
        _push(
            client,
            hdr_app,
            "lg1",
            "transaction",
            "tx-loan-repay",
            {
                "syncId": "tx-loan-repay",
                "type": "transfer",
                "amount": 4000.0,
                "fromAccountId": "acc-bank",
                "toAccountId": "acc-loan",
                "happenedAt": "2026-02-03T00:00:00+00:00",
            },
            device_id="d-app",
        )
        # 4) 应收款回款转账 -> 储蓄卡 500（receivable: 1500 - 500 = 1000）
        _push(
            client,
            hdr_app,
            "lg1",
            "transaction",
            "tx-recv-in",
            {
                "syncId": "tx-recv-in",
                "type": "transfer",
                "amount": 500.0,
                "fromAccountId": "acc-recv",
                "toAccountId": "acc-bank",
                "happenedAt": "2026-02-04T00:00:00+00:00",
            },
            device_id="d-app",
        )

        # /read/ledgers/lg1/accounts 含 exclude_from_total
        r_led = client.get("/api/v1/read/ledgers/lg1/accounts", headers=hdr_web)
        assert r_led.status_code == 200, r_led.text
        led_by_id = {x["id"]: x for x in r_led.json()}
        assert led_by_id[deposit_id]["exclude_from_total"] is True
        assert led_by_id["acc-recv"]["exclude_from_total"] is False

        # /read/workspace/accounts 跨账本去重 + 准确计算各类余额并展示被排除账户的真实余额
        r_ws = client.get("/api/v1/read/workspace/accounts", headers=hdr_web)
        assert r_ws.status_code == 200, r_ws.text
        ws_rows = r_ws.json()
        assert len([x for x in ws_rows if x["id"] == deposit_id]) == 1
        ws_by_id = {x["id"]: x for x in ws_rows}
        assert ws_by_id[deposit_id]["exclude_from_total"] is True
        assert ws_by_id[deposit_id]["balance"] == 15000.0
        assert ws_by_id["acc-inv"]["balance"] == 23200.0
        assert ws_by_id["acc-loan"]["balance"] == -96000.0
        assert ws_by_id["acc-recv"]["balance"] == 1000.0
        assert ws_by_id["acc-bank"]["balance"] == 41500.0
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 4. Workspace 净值历史 & MCP 统计排除 + 负债正余额（loan 溢缴）对称口径         #
# --------------------------------------------------------------------------- #


def test_net_worth_history_skips_excluded_and_counts_loan_overpayment_as_asset():
    """Workspace 净值历史：
    1) 跳过 exclude_from_total 账户（含资产户与负债户），向排除户转账导致计入户减少；
    2) loan 正余额（超额还本/溢缴）按正资产计入，绝不冲抵其他 credit_card/loan 的负负债。
    """
    client, _ = _make_client()
    try:
        hdr_app = {"Authorization": f"Bearer {_login(client, 'ex4@t.com', device_id='d-app')}"}
        hdr_web = {
            "Authorization": f"Bearer {_login(client, 'ex4@t.com', device_id='d-web', client_type='web')}"
        }
        _push(
            client,
            hdr_app,
            "lg1",
            "ledger",
            "lg1",
            {"syncId": "lg1", "ledgerName": "账本", "currency": "CNY"},
            device_id="d-app",
        )
        # 计入户：储蓄卡 10000、信用卡欠款 -1000、贷款初始 -500（随后超额还本变 +200）
        # 排除户：个税 5000 (asset)、公司报销借款 -3000 (liability)
        for sid, name, atype, init_bal, excluded in [
            ("acc-bank", "储蓄卡", "bank_card", 10000.0, False),
            ("acc-cc", "信用卡", "credit_card", -1000.0, False),
            ("acc-loan", "小额贷", "loan", -500.0, False),
            ("acc-tax", "个税", "cash", 5000.0, True),
            ("acc-ex-loan", "代管借款", "loan", -3000.0, True),
        ]:
            _push(
                client,
                hdr_app,
                "lg1",
                "account",
                sid,
                {
                    "syncId": sid,
                    "name": name,
                    "type": atype,
                    "initialBalance": init_bal,
                    "currency": "CNY",
                    "excludeFromTotal": excluded,
                },
                device_id="d-app",
            )

        # 2026-01：储蓄卡向排除户转账 300 → bank=9700, cc=-1000, loan=-500
        # => assets=9700, liabilities=-1500, net_worth=8200
        _push(
            client,
            hdr_app,
            "lg1",
            "transaction",
            "tx-1",
            {
                "syncId": "tx-1",
                "type": "transfer",
                "amount": 300.0,
                "fromAccountId": "acc-bank",
                "toAccountId": "acc-tax",
                "happenedAt": "2026-01-15T00:00:00+00:00",
            },
            device_id="d-app",
        )
        # 2026-02：储蓄卡向贷款超额还本转账 700 → bank=9000, loan=+200, cc=-1000
        # => loan=+200 计入正资产，不冲抵 cc=-1000：assets=9200, liabilities=-1000, net_worth=8200
        _push(
            client,
            hdr_app,
            "lg1",
            "transaction",
            "tx-2",
            {
                "syncId": "tx-2",
                "type": "transfer",
                "amount": 700.0,
                "fromAccountId": "acc-bank",
                "toAccountId": "acc-loan",
                "happenedAt": "2026-02-15T00:00:00+00:00",
            },
            device_id="d-app",
        )

        r = client.get(
            "/api/v1/read/workspace/net-worth-history",
            headers=hdr_web,
            params={"scope": "all"},
        )
        assert r.status_code == 200, r.text
        by_bucket = {s["bucket"]: s for s in r.json()["series"]}

        assert by_bucket["2026-01"]["assets"] == 9700.0
        assert by_bucket["2026-01"]["liabilities"] == -1500.0
        assert by_bucket["2026-01"]["net_worth"] == 8200.0

        assert by_bucket["2026-02"]["assets"] == 9200.0
        assert by_bucket["2026-02"]["liabilities"] == -1000.0
        assert by_bucket["2026-02"]["net_worth"] == 8200.0
    finally:
        app.dependency_overrides.clear()


def test_mcp_account_exclude_from_total_and_loan_overpayment_symmetry(mcp_ctx):
    """MCP manage_account / list_accounts / get_account_balances / get_net_worth_history 闭环。"""
    # 1) manage_account 创建 deposit（不计入）+ bank_card + credit_card（欠款）+ loan（溢缴）
    dep = _run(
        capabilities.manage_account(
            mcp_ctx.user,
            action="create",
            ledger_id=mcp_ctx.ledger_id,
            data=capabilities.AccountFields(
                name="专属定存",
                account_type="deposit",
                currency="CNY",
                initial_balance=5000.0,
                exclude_from_total=True,
            ),
        )
    )
    assert dep["status"] == "completed", dep
    dep_id = dep["sync_ids"][0]

    # partial update 不带 exclude_from_total 时保持 True
    renamed = _run(
        capabilities.manage_account(
            mcp_ctx.user,
            action="update",
            ledger_id=mcp_ctx.ledger_id,
            account_id=dep_id,
            data=capabilities.AccountFields(name="专属三年定存"),
        )
    )
    assert renamed["status"] == "completed", renamed

    for name, atype, bal, excl in [
        ("主银行卡", "bank_card", 10000.0, False),
        ("招行信用卡", "credit_card", -1000.0, False),
        ("结清溢缴贷", "loan", 200.0, False),
        ("排除负债户", "loan", -4000.0, True),
    ]:
        res = _run(
            capabilities.manage_account(
                mcp_ctx.user,
                action="create",
                ledger_id=mcp_ctx.ledger_id,
                data=capabilities.AccountFields(
                    name=name,
                    account_type=atype,
                    currency="CNY",
                    initial_balance=bal,
                    exclude_from_total=excl,
                ),
            )
        )
        assert res["status"] == "completed", res

    # 2) read_tools.list_accounts 返回 exclude_from_total
    listed = {item["id"]: item for item in rt.list_accounts(mcp_ctx.user)}
    assert listed[dep_id]["name"] == "专属三年定存"
    assert listed[dep_id]["account_type"] == "deposit"
    assert listed[dep_id]["exclude_from_total"] is True

    # 3) get_account_balances：单账户返回真实余额 + exclude_from_total，totals 跳过排除户，
    #    且 loan=+200 归 assets 不冲抵 credit_card=-1000 负债
    balances = capabilities.get_account_balances(mcp_ctx.user)
    slots_by_id = {row["account_id"]: row for row in balances["accounts"]}
    assert slots_by_id[dep_id]["balance"] == 5000.0
    assert slots_by_id[dep_id]["exclude_from_total"] is True

    cny_totals = balances["totals_by_currency"]["CNY"]
    assert cny_totals["assets"] == 10200.0
    assert cny_totals["liabilities"] == 1000.0
    assert cny_totals["net_worth"] == 9200.0

    # 4) get_net_worth_history (asset_history.history)：同口径跳过排除户 + loan=+200 归 assets
    history = capabilities.get_net_worth_history(mcp_ctx.user)
    latest_point = history["series"][-1]
    assert latest_point["assets"] == 10200.0
    assert latest_point["liabilities"] == 1000.0
    assert latest_point["net_worth"] == 9200.0


# --------------------------------------------------------------------------- #
# 5. 共享账本隐私脱敏：shared-resources 与 WS shared_resource_change            #
# --------------------------------------------------------------------------- #


def test_shared_resources_privacy_and_flags():
    """shared-resources：
    - 返回 hidden 与 exclude_from_total（不丢行，确保历史共享账单可按 sync_id 回显名称）；
    - 非 Owner（Editor）调用时 initial_balance 脱敏为 0.0；
    - Owner 自身调用时保留真实 initial_balance。
    """
    client, TS = _make_client()
    try:
        owner_app_tok = _login(client, "owner-priv@t.com", device_id="d-owner-app", client_type="app")
        owner_web_tok = _login(client, "owner-priv@t.com", device_id="d-owner-web", client_type="web")
        editor_tok = _login(client, "editor-priv@t.com", device_id="d-editor", client_type="app")

        hdr_owner_app = {"Authorization": f"Bearer {owner_app_tok}"}
        hdr_owner_web = {"Authorization": f"Bearer {owner_web_tok}", "X-Device-ID": "d-owner-web"}
        hdr_editor = {"Authorization": f"Bearer {editor_tok}", "X-Device-ID": "d-editor"}

        # Owner 创建共享账本并推送 3 个账户（普通、隐藏、不计入总资产）
        r_lg = client.post(
            "/api/v1/write/ledgers",
            json={"ledger_id": "shared-priv", "ledger_name": "家庭账本", "currency": "CNY"},
            headers=hdr_owner_web,
        )
        assert r_lg.status_code == 200, r_lg.text

        for sid, name, bal, hidden, excl in [
            ("acc-normal", "家用卡", 88888.0, False, False),
            ("acc-hidden", "停用旧卡", 12345.0, True, False),
            ("acc-private", "私人股票户", 500000.0, False, True),
        ]:
            _push(
                client,
                hdr_owner_app,
                "shared-priv",
                "account",
                sid,
                {
                    "syncId": sid,
                    "name": name,
                    "type": "bank_card",
                    "currency": "CNY",
                    "initialBalance": bal,
                    "hidden": hidden,
                    "excludeFromTotal": excl,
                },
                device_id="d-owner-app",
            )

        # 邀请 Editor 加入
        r_inv = client.post(
            "/api/v1/ledgers/shared-priv/invites",
            json={"role": "editor", "expires_in_hours": 24},
            headers=hdr_owner_web,
        )
        assert r_inv.status_code in (200, 201), r_inv.text
        code = r_inv.json()["code"]
        r_acc = client.post(f"/api/v1/invites/{code}/accept", headers=hdr_editor)
        assert r_acc.status_code == 200, r_acc.text

        # Editor 视角：全部账户都在（保留历史名称解析），带 hidden/exclude_from_total，且 initial_balance 全脱敏为 0.0
        r_ed = client.get("/api/v1/ledgers/shared-priv/shared-resources", headers=hdr_editor)
        assert r_ed.status_code == 200, r_ed.text
        ed_accts = {a["sync_id"]: a for a in r_ed.json()["accounts"]}
        assert set(ed_accts.keys()) == {"acc-normal", "acc-hidden", "acc-private"}
        assert ed_accts["acc-normal"]["initial_balance"] == 0.0
        assert ed_accts["acc-normal"]["hidden"] is False
        assert ed_accts["acc-normal"]["exclude_from_total"] is False
        assert ed_accts["acc-hidden"]["initial_balance"] == 0.0
        assert ed_accts["acc-hidden"]["hidden"] is True
        assert ed_accts["acc-hidden"]["exclude_from_total"] is False
        assert ed_accts["acc-private"]["initial_balance"] == 0.0
        assert ed_accts["acc-private"]["hidden"] is False
        assert ed_accts["acc-private"]["exclude_from_total"] is True

        # Owner 视角：保留真实 initial_balance + 正确标志位
        r_ow = client.get("/api/v1/ledgers/shared-priv/shared-resources", headers=hdr_owner_web)
        assert r_ow.status_code == 200, r_ow.text
        ow_accts = {a["sync_id"]: a for a in r_ow.json()["accounts"]}
        assert ow_accts["acc-normal"]["initial_balance"] == 88888.0
        assert ow_accts["acc-hidden"]["initial_balance"] == 12345.0
        assert ow_accts["acc-hidden"]["hidden"] is True
        assert ow_accts["acc-private"]["initial_balance"] == 500000.0
        assert ow_accts["acc-private"]["exclude_from_total"] is True
    finally:
        app.dependency_overrides.clear()


def test_ws_relay_shared_account_frame_includes_flags_and_masks_initial_balance(tmp_path):
    """WebSocketRelay 渲染 shared_resource_change(account) 给非 Owner 成员时：
    携带 hidden & excludeFromTotal，并脱敏 initialBalance 为 0.0。
    """
    engine = create_engine(f"sqlite:///{tmp_path / 'shared_acct.db'}")
    Base.metadata.create_all(engine)
    relay = ws_relay.WebSocketRelay(engine.url)
    try:
        with Session(engine) as db:
            db.add_all(
                [
                    User(id="owner", email="owner@example.com", password_hash="unused"),
                    User(id="editor", email="editor@example.com", password_hash="unused"),
                ]
            )
            db.flush()
            ledger = Ledger(user_id="owner", external_id="shared-ws")
            db.add(ledger)
            db.flush()
            db.add(LedgerMember(ledger_id=ledger.id, user_id="owner", role="owner"))
            db.add(LedgerMember(ledger_id=ledger.id, user_id="editor", role="editor"))
            db.add(
                UserAccountProjection(
                    user_id="owner",
                    sync_id="acc-ws-priv",
                    name="私房定存",
                    account_type="deposit",
                    currency="CNY",
                    initial_balance=300000.0,
                    hidden=True,
                    exclude_from_total=True,
                    source_change_id=10,
                )
            )
            db.commit()

        raw = json.dumps(
            {
                "type": "shared_resource_change",
                "resourceType": "account",
                "ledgerId": "shared-ws",
                "action": "upsert",
                "payload": {"syncId": "acc-ws-priv"},
            }
        )
        relay.publish("editor", raw, "owner")
        frames = relay.read_after(0)
        assert len(frames) == 1
        frame = json.loads(frames[0].payload)
        assert frame["action"] == "upsert"
        assert frame["payload"]["syncId"] == "acc-ws-priv"
        assert frame["payload"]["type"] == "deposit"
        assert frame["payload"]["hidden"] is True
        assert frame["payload"]["excludeFromTotal"] is True
        assert frame["payload"]["initialBalance"] == 0.0
    finally:
        relay.engine.dispose()
        engine.dispose()


def test_push_and_web_write_shared_resource_broadcast_masks_initial_balance_and_keeps_flags():
    """Owner 通过 sync/push 与 web PATCH 更新账户时，发给共享账本非 Owner 成员的
    shared_resource_change 事件包含 hidden / excludeFromTotal 且 initialBalance 脱敏为 0.0。
    """
    client, _ = _make_client()
    captured: list[tuple[str, dict, str | None]] = []
    orig_broadcast = app.state.ws_manager.broadcast_to_user

    async def spy_broadcast(user_id: str, payload: dict, *, shared_owner_id: str | None = None):
        captured.append((user_id, payload, shared_owner_id))

    app.state.ws_manager.broadcast_to_user = spy_broadcast
    try:
        owner_app_tok = _login(client, "owner-ws@t.com", device_id="d-owner-app", client_type="app")
        owner_web_tok = _login(client, "owner-ws@t.com", device_id="d-owner-web", client_type="web")
        editor_tok = _login(client, "editor-ws@t.com", device_id="d-editor", client_type="app")

        hdr_owner_app = {"Authorization": f"Bearer {owner_app_tok}"}
        hdr_owner_web = {"Authorization": f"Bearer {owner_web_tok}", "X-Device-ID": "d-owner-web"}
        hdr_editor = {"Authorization": f"Bearer {editor_tok}", "X-Device-ID": "d-editor"}

        r_lg = client.post(
            "/api/v1/write/ledgers",
            json={"ledger_id": "shared-bcast", "ledger_name": "家用", "currency": "CNY"},
            headers=hdr_owner_web,
        )
        assert r_lg.status_code == 200, r_lg.text
        code = client.post(
            "/api/v1/ledgers/shared-bcast/invites",
            json={"role": "editor", "expires_in_hours": 24},
            headers=hdr_owner_web,
        ).json()["code"]
        assert client.post(f"/api/v1/invites/{code}/accept", headers=hdr_editor).status_code == 200

        # 1) sync/push 推送账户（含高额期初余额 + excludeFromTotal=True）
        captured.clear()
        _push(
            client,
            hdr_owner_app,
            "shared-bcast",
            "account",
            "acc-bcast",
            {
                "syncId": "acc-bcast",
                "name": "个人定存",
                "type": "deposit",
                "currency": "CNY",
                "initialBalance": 250000.0,
                "hidden": False,
                "excludeFromTotal": True,
            },
            device_id="d-owner-app",
        )
        push_events = [
            ev
            for _, ev, owner in captured
            if ev.get("type") == "shared_resource_change"
            and ev.get("resourceType") == "account"
            and owner is not None
        ]
        assert len(push_events) == 1
        assert push_events[0]["payload"]["excludeFromTotal"] is True
        assert push_events[0]["payload"]["hidden"] is False
        assert push_events[0]["payload"]["initialBalance"] == 0.0

        # 2) Web PATCH 仅改 note，确认 shared_resource_change 仍带 hidden/excludeFromTotal 且脱敏 initialBalance
        captured.clear()
        r_patch = client.patch(
            "/api/v1/write/ledgers/shared-bcast/accounts/acc-bcast",
            headers=hdr_owner_web,
            json={"base_change_id": 0, "note": "仅自己可见"},
        )
        assert r_patch.status_code == 200, r_patch.text
        web_events = [
            ev
            for _, ev, owner in captured
            if ev.get("type") == "shared_resource_change"
            and ev.get("resourceType") == "account"
            and owner is not None
        ]
        assert len(web_events) == 1
        assert web_events[0]["payload"]["excludeFromTotal"] is True
        assert web_events[0]["payload"]["hidden"] is False
        assert web_events[0]["payload"]["initialBalance"] == 0.0
    finally:
        app.state.ws_manager.broadcast_to_user = orig_broadcast
        app.dependency_overrides.clear()

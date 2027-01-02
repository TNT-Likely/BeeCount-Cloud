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
    assert script.get_heads() == ["0032_tag_workflow"]
    assert script.get_revision("0032_tag_workflow").down_revision == "0031_github_community"
    rev_0029 = script.get_revision("0029_account_exclude_from_total")
    assert rev_0029 is not None
    assert rev_0029.down_revision == "0028_account_billing_day_rule"
    rev_0030 = script.get_revision("0030_annual_reminders")
    assert rev_0030 is not None
    assert rev_0030.down_revision == "0029_account_exclude_from_total"
    rev_0031 = script.get_revision("0031_github_community")
    assert rev_0031 is not None
    assert rev_0031.down_revision == "0030_annual_reminders"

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
        app.dependency_overrides.clear()
        app.state.ws_manager.broadcast_to_user = orig_broadcast


# --------------------------------------------------------------------------- #
# 6. /sync/full & MCP 共享账本隐私隔离（缓存不污染 + 5 个 MCP 工具）            #
# --------------------------------------------------------------------------- #


def test_sync_full_masks_non_owner_initial_balance_without_poisoning_cache():
    """Editor 调 /sync/full 脱敏 initialBalance=0.0，且不污染 snapshot_cache；
    验证 Editor 先查→Owner 后查，以及 Owner 先查→Editor 后查→Owner 再查两种顺序。
    """
    from src import snapshot_cache

    client, _ = _make_client()
    snapshot_cache._instance.clear()
    try:
        owner_app_tok = _login(client, "owner-full@t.com", device_id="d-owner-app", client_type="app")
        owner_web_tok = _login(client, "owner-full@t.com", device_id="d-owner-web", client_type="web")
        editor_tok = _login(client, "editor-full@t.com", device_id="d-editor", client_type="app")

        hdr_owner_app = {"Authorization": f"Bearer {owner_app_tok}"}
        hdr_owner_web = {"Authorization": f"Bearer {owner_web_tok}", "X-Device-ID": "d-owner-web"}
        hdr_editor = {"Authorization": f"Bearer {editor_tok}", "X-Device-ID": "d-editor"}

        r_lg = client.post(
            "/api/v1/write/ledgers",
            json={"ledger_id": "shared-full", "ledger_name": "家用", "currency": "CNY"},
            headers=hdr_owner_web,
        )
        assert r_lg.status_code == 200, r_lg.text
        _push(
            client,
            hdr_owner_app,
            "shared-full",
            "account",
            "acc-secret",
            {
                "syncId": "acc-secret",
                "name": "私房存款",
                "type": "deposit",
                "currency": "CNY",
                "initialBalance": 123456.0,
                "excludeFromTotal": True,
            },
            device_id="d-owner-app",
        )
        _push(
            client,
            hdr_owner_app,
            "shared-full",
            "account",
            "acc-shared",
            {
                "syncId": "acc-shared",
                "name": "家用卡",
                "type": "bank_card",
                "currency": "CNY",
                "initialBalance": 8888.0,
            },
            device_id="d-owner-app",
        )
        # 写入一笔交易让 ledger_change_id > 0
        _push(
            client,
            hdr_owner_app,
            "shared-full",
            "transaction",
            "tx-full-1",
            {
                "syncId": "tx-full-1",
                "type": "expense",
                "amount": 50.0,
                "accountId": "acc-shared",
                "happenedAt": "2026-03-01T00:00:00+00:00",
            },
            device_id="d-owner-app",
        )
        code = client.post(
            "/api/v1/ledgers/shared-full/invites",
            json={"role": "editor", "expires_in_hours": 24},
            headers=hdr_owner_web,
        ).json()["code"]
        assert client.post(f"/api/v1/invites/{code}/accept", headers=hdr_editor).status_code == 200

        def _fetch_accounts(hdr):
            resp = client.get("/api/v1/sync/full", params={"ledger_id": "shared-full"}, headers=hdr)
            assert resp.status_code == 200, resp.text
            snap = json.loads(resp.json()["snapshot"]["payload"]["content"])
            return {a["syncId"]: a for a in snap["accounts"]}

        # 顺序 1: 冷缓存下 Editor 先请求 → 必须脱敏为 0.0；随后 Owner 命中同一缓存仍拿真实值
        ed_first = _fetch_accounts(hdr_editor)
        assert ed_first["acc-secret"]["initialBalance"] == 0.0
        assert ed_first["acc-shared"]["initialBalance"] == 0.0
        assert ed_first["acc-secret"]["excludeFromTotal"] is True

        ow_after_ed = _fetch_accounts(hdr_owner_app)
        assert ow_after_ed["acc-secret"]["initialBalance"] == 123456.0
        assert ow_after_ed["acc-shared"]["initialBalance"] == 8888.0

        # 顺序 2: 清缓存后 Owner 先请求 → 真实值；Editor 后请求 → 脱敏；Owner 再请求 → 仍为真实值
        snapshot_cache._instance.clear()
        ow_first = _fetch_accounts(hdr_owner_app)
        assert ow_first["acc-secret"]["initialBalance"] == 123456.0
        ed_second = _fetch_accounts(hdr_editor)
        assert ed_second["acc-secret"]["initialBalance"] == 0.0
        assert ed_second["acc-shared"]["initialBalance"] == 0.0
        ow_third = _fetch_accounts(hdr_owner_app)
        assert ow_third["acc-secret"]["initialBalance"] == 123456.0
        assert ow_third["acc-shared"]["initialBalance"] == 8888.0
    finally:
        snapshot_cache._instance.clear()
        app.dependency_overrides.clear()


def test_mcp_shared_ledger_privacy_guards(mcp_ctx):
    """覆盖 5 个 MCP 工具在共享账本上的隐私防护：
    1) list_accounts: 非 Owner 过滤 hidden & exclude_from_total 且脱敏 initial_balance=0.0
    2) get_account_balances: 传他人 ledger_id 拒访；ledger_id=None（含 scope='visible'）仅限本人
    3) get_net_worth_history: 传他人 ledger_id 拒访；ledger_id=None 仅限本人
    4) reconcile_account: 传他人 ledger_id 拒访
    5) list_changes: 非 Owner 读取 account 变更时脱敏 initialBalance / initial_balance 为 0.0，
       且不破坏 Owner 随后读取的真实值
    """
    from src.mcp import workflow_tools as workflows

    # Owner 建 3 个账户（普通、隐藏、不计入总资产）
    for name, bal, hidden, excl in [
        ("家用账户", 10000.0, False, False),
        ("隐藏账户", 20000.0, True, False),
        ("私人定存", 300000.0, False, True),
    ]:
        res = _run(
            capabilities.manage_account(
                mcp_ctx.user,
                action="create",
                ledger_id=mcp_ctx.ledger_id,
                data=capabilities.AccountFields(
                    name=name,
                    account_type="bank_card",
                    currency="CNY",
                    initial_balance=bal,
                    hidden=hidden,
                    exclude_from_total=excl,
                ),
            )
        )
        assert res["status"] == "completed", res

    # 注册 Editor（也有自己的个人账本与个人账户）并加入 Owner 共享账本
    reg = mcp_ctx.client.post(
        "/api/v1/auth/register",
        json={
            "email": "mcp-editor@example.com",
            "password": "Pa$$word1!",
            "client_type": "web",
            "device_name": "mcp-ed",
            "platform": "web",
        },
    )
    assert reg.status_code == 200, reg.text
    ed_auth = reg.json()
    ed_headers = {
        "Authorization": f"Bearer {ed_auth['access_token']}",
        "X-Device-ID": ed_auth["device_id"],
    }
    ed_ledger_id = mcp_ctx.client.post(
        "/api/v1/write/ledgers",
        json={"ledger_name": "编辑者个人账本", "currency": "CNY"},
        headers=ed_headers,
    ).json()["entity_id"]

    with mcp_ctx.sessions() as db:
        editor = db.scalar(select(User).where(User.email == "mcp-editor@example.com"))
        assert editor is not None
        owner_ledger = db.scalar(select(Ledger).where(Ledger.external_id == mcp_ctx.ledger_id))
        assert owner_ledger is not None
        db.add(LedgerMember(ledger_id=owner_ledger.id, user_id=editor.id, role="editor"))
        # 插入一条同时含 snake_case initial_balance 的历史 account SyncChange，验证双键脱敏
        db.add(
            SyncChange(
                user_id=mcp_ctx.user.id,
                ledger_id=None,
                scope="user",
                entity_type="account",
                entity_sync_id="acc-legacy-snake",
                action="upsert",
                payload_json={
                    "syncId": "acc-legacy-snake",
                    "name": "老格式账户",
                    "initialBalance": 9999.0,
                    "initial_balance": 9999.0,
                },
                updated_at=datetime.now(timezone.utc),
                updated_by_device_id="d1",
                updated_by_user_id=mcp_ctx.user.id,
            )
        )
        db.commit()
        db.refresh(editor)
        db.expunge(editor)

    ed_acc_res = _run(
        capabilities.manage_account(
            editor,
            action="create",
            ledger_id=ed_ledger_id,
            data=capabilities.AccountFields(
                name="编辑者现金",
                account_type="cash",
                currency="CNY",
                initial_balance=500.0,
            ),
        )
    )
    assert ed_acc_res["status"] == "completed", ed_acc_res
    ed_acc_id = ed_acc_res["sync_ids"][0]

    # 1) list_accounts: Editor 只见非隐藏且非排除账户，且 initial_balance == 0.0；Owner 全见且真实余额
    ed_listed = rt.list_accounts(editor, ledger_id=mcp_ctx.ledger_id)
    assert [a["name"] for a in ed_listed] == ["家用账户"]
    assert ed_listed[0]["initial_balance"] == 0.0
    ow_listed = {a["name"]: a for a in rt.list_accounts(mcp_ctx.user, ledger_id=mcp_ctx.ledger_id)}
    assert set(ow_listed.keys()) == {"家用账户", "隐藏账户", "私人定存"}
    assert ow_listed["家用账户"]["initial_balance"] == 10000.0
    assert ow_listed["私人定存"]["initial_balance"] == 300000.0

    # 2) get_account_balances: 传 Owner 的 ledger_id 必须拒绝；scope="visible" 与 "personal" 均不泄漏 Owner 账户
    with pytest.raises(ValueError, match="Insufficient ledger role"):
        capabilities.get_account_balances(editor, ledger_id=mcp_ctx.ledger_id)

    for scope in ("personal", "visible"):
        bal = capabilities.get_account_balances(editor, scope=scope)
        returned_ids = {a["account_id"] for a in bal["accounts"]}
        assert returned_ids == {ed_acc_id}
        assert bal["totals_by_currency"]["CNY"]["net_worth"] == 500.0

    # 3) get_net_worth_history: 传 Owner 的 ledger_id 必须拒绝；无参仅含 Editor 个人资产
    with pytest.raises(ValueError, match="Insufficient ledger role"):
        capabilities.get_net_worth_history(editor, ledger_id=mcp_ctx.ledger_id)
    ed_hist = capabilities.get_net_worth_history(editor)
    assert ed_hist["series"][-1]["net_worth"] == 500.0

    # 4) reconcile_account: 传 Owner 的 ledger_id 必须拒绝；Owner 自己调用正常
    owner_normal_id = ow_listed["家用账户"]["id"]
    with pytest.raises(ValueError, match="Insufficient ledger role"):
        workflows.reconcile_account(
            editor,
            ledger_id=mcp_ctx.ledger_id,
            account_id=owner_normal_id,
            at="2026-12-31",
            actual_balance=10000.0,
        )
    owner_rec = workflows.reconcile_account(
        mcp_ctx.user,
        ledger_id=mcp_ctx.ledger_id,
        account_id=owner_normal_id,
        at="2026-12-31",
        actual_balance=10000.0,
    )
    assert owner_rec["reconciled"] is True

    # 5) list_changes: Editor 读到脱敏 0.0，Owner 仍读到真实值
    ed_changes = capabilities.list_changes(editor, mcp_ctx.ledger_id)
    ed_acct_changes = [c for c in ed_changes["items"] if c["entity_type"] == "account"]
    assert len(ed_acct_changes) >= 4
    for c in ed_acct_changes:
        assert c["payload"]["initialBalance"] == 0.0
        if "initial_balance" in c["payload"]:
            assert c["payload"]["initial_balance"] == 0.0

    ow_changes = capabilities.list_changes(mcp_ctx.user, mcp_ctx.ledger_id)
    ow_by_sid = {
        c["sync_id"]: c["payload"]
        for c in ow_changes["items"]
        if c["entity_type"] == "account"
    }
    assert ow_by_sid[owner_normal_id]["initialBalance"] == 10000.0
    assert ow_by_sid["acc-legacy-snake"]["initialBalance"] == 9999.0
    assert ow_by_sid["acc-legacy-snake"]["initial_balance"] == 9999.0


# --------------------------------------------------------------------------- #
# 7. AI 上下文过滤共享账本 exclude_from_total 账户                             #
# --------------------------------------------------------------------------- #


def test_ai_ledger_context_filters_excluded_accounts_for_shared_editor():
    """共享账本 Editor 调 AI 上下文加载时跳过 Owner 的 exclude_from_total 与 hidden 账户；
    Owner 自身仅跳过 hidden，仍保留 exclude_from_total 账户供自己记账。
    """
    from src.routers.ai.parse_tx_image import _load_ledger_context_with_hierarchy

    client, TS = _make_client()
    try:
        owner_app_tok = _login(client, "owner-ai@t.com", device_id="d-owner-app", client_type="app")
        owner_web_tok = _login(client, "owner-ai@t.com", device_id="d-owner-web", client_type="web")
        editor_tok = _login(client, "editor-ai@t.com", device_id="d-editor", client_type="web")

        hdr_owner_app = {"Authorization": f"Bearer {owner_app_tok}"}
        hdr_owner_web = {"Authorization": f"Bearer {owner_web_tok}", "X-Device-ID": "d-owner-web"}
        hdr_editor = {"Authorization": f"Bearer {editor_tok}", "X-Device-ID": "d-editor"}

        assert (
            client.post(
                "/api/v1/write/ledgers",
                json={"ledger_id": "shared-ai", "ledger_name": "家庭", "currency": "CNY"},
                headers=hdr_owner_web,
            ).status_code
            == 200
        )
        for sid, name, hidden, excl in [
            ("acc-ai-normal", "家用卡", False, False),
            ("acc-ai-hidden", "旧卡", True, False),
            ("acc-ai-private", "私人基金", False, True),
        ]:
            _push(
                client,
                hdr_owner_app,
                "shared-ai",
                "account",
                sid,
                {
                    "syncId": sid,
                    "name": name,
                    "type": "bank_card",
                    "currency": "CNY",
                    "hidden": hidden,
                    "excludeFromTotal": excl,
                },
                device_id="d-owner-app",
            )
        code = client.post(
            "/api/v1/ledgers/shared-ai/invites",
            json={"role": "editor", "expires_in_hours": 24},
            headers=hdr_owner_web,
        ).json()["code"]
        assert client.post(f"/api/v1/invites/{code}/accept", headers=hdr_editor).status_code == 200

        with TS() as db:
            owner_id = db.scalar(select(User.id).where(User.email == "owner-ai@t.com"))
            editor_id = db.scalar(select(User.id).where(User.email == "editor-ai@t.com"))
            assert owner_id and editor_id

            _, _, editor_accts, _ = _load_ledger_context_with_hierarchy(db, "shared-ai", editor_id)
            _, _, owner_accts, _ = _load_ledger_context_with_hierarchy(db, "shared-ai", owner_id)
            _, _, owner_all_accts, _ = _load_ledger_context_with_hierarchy(db, None, owner_id)

        assert [name for name, _ in editor_accts] == ["家用卡"]
        assert [name for name, _ in owner_accts] == ["家用卡", "私人基金"]
        assert [name for name, _ in owner_all_accts] == ["家用卡", "私人基金"]
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 8. 共享账本 POST / PATCH 写交易拒绝非 Owner 成员传入非 Owner 字典 ID         #
# --------------------------------------------------------------------------- #


def test_shared_ledger_tx_write_rejects_foreign_account_and_category_ids():
    """非 Owner Editor 向共享账本 POST / PATCH 交易时：
    - 传入自己个人账户 / 分类 ID（不属于 ledger.user_id 字典）→ 400 拒绝
    - 传入 Owner 合法账户 / 分类 ID 或留空 → 200 放行
    """
    client, _ = _make_client()
    try:
        owner_app_tok = _login(client, "owner-txval@t.com", device_id="d-oa", client_type="app")
        owner_web_tok = _login(client, "owner-txval@t.com", device_id="d-ow", client_type="web")
        editor_app_tok = _login(client, "editor-txval@t.com", device_id="d-ea", client_type="app")
        editor_web_tok = _login(client, "editor-txval@t.com", device_id="d-ew", client_type="web")

        hdr_owner_app = {"Authorization": f"Bearer {owner_app_tok}"}
        hdr_owner_web = {"Authorization": f"Bearer {owner_web_tok}", "X-Device-ID": "d-ow"}
        hdr_editor_app = {"Authorization": f"Bearer {editor_app_tok}"}
        hdr_editor_web = {"Authorization": f"Bearer {editor_web_tok}", "X-Device-ID": "d-ew"}

        assert (
            client.post(
                "/api/v1/write/ledgers",
                json={"ledger_id": "shared-txval", "ledger_name": "家庭账本", "currency": "CNY"},
                headers=hdr_owner_web,
            ).status_code
            == 200
        )
        # Owner 字典：账户 + 分类
        _push(
            client,
            hdr_owner_app,
            "shared-txval",
            "account",
            "ow-acc-1",
            {"syncId": "ow-acc-1", "name": "家用卡1", "type": "bank_card", "currency": "CNY"},
            device_id="d-oa",
        )
        _push(
            client,
            hdr_owner_app,
            "shared-txval",
            "account",
            "ow-acc-2",
            {"syncId": "ow-acc-2", "name": "家用卡2", "type": "bank_card", "currency": "CNY"},
            device_id="d-oa",
        )
        _push(
            client,
            hdr_owner_app,
            "shared-txval",
            "category",
            "ow-cat-1",
            {"syncId": "ow-cat-1", "name": "买菜", "kind": "expense"},
            device_id="d-oa",
        )

        # Editor 自己的个人字典
        _push(
            client,
            hdr_editor_app,
            "ed-personal",
            "account",
            "ed-acc-priv",
            {"syncId": "ed-acc-priv", "name": "编辑者私卡", "type": "bank_card", "currency": "CNY"},
            device_id="d-ea",
        )
        _push(
            client,
            hdr_editor_app,
            "ed-personal",
            "category",
            "ed-cat-priv",
            {"syncId": "ed-cat-priv", "name": "编辑者私分类", "kind": "expense"},
            device_id="d-ea",
        )

        # 邀请 Editor 加入
        code = client.post(
            "/api/v1/ledgers/shared-txval/invites",
            json={"role": "editor", "expires_in_hours": 24},
            headers=hdr_owner_web,
        ).json()["code"]
        assert client.post(f"/api/v1/invites/{code}/accept", headers=hdr_editor_web).status_code == 200

        base_tx = {
            "base_change_id": 0,
            "tx_type": "expense",
            "amount": 35.0,
            "happened_at": "2026-04-01T00:00:00+00:00",
        }

        # POST 传 Editor 个人 account_id → 400
        r_bad_acc = client.post(
            "/api/v1/write/ledgers/shared-txval/transactions",
            headers=hdr_editor_web,
            json={**base_tx, "account_id": "ed-acc-priv"},
        )
        assert r_bad_acc.status_code == 400, r_bad_acc.text

        # POST transfer 传 Editor 个人 to_account_id → 400
        r_bad_to = client.post(
            "/api/v1/write/ledgers/shared-txval/transactions",
            headers=hdr_editor_web,
            json={
                **base_tx,
                "tx_type": "transfer",
                "from_account_id": "ow-acc-1",
                "to_account_id": "ed-acc-priv",
            },
        )
        assert r_bad_to.status_code == 400, r_bad_to.text

        # POST transfer 传 Editor 个人 from_account_id → 400
        r_bad_from = client.post(
            "/api/v1/write/ledgers/shared-txval/transactions",
            headers=hdr_editor_web,
            json={
                **base_tx,
                "tx_type": "transfer",
                "from_account_id": "ed-acc-priv",
                "to_account_id": "ow-acc-2",
            },
        )
        assert r_bad_from.status_code == 400, r_bad_from.text

        # POST 传 Editor 个人 category_id → 400
        r_bad_cat = client.post(
            "/api/v1/write/ledgers/shared-txval/transactions",
            headers=hdr_editor_web,
            json={**base_tx, "account_id": "ow-acc-1", "category_id": "ed-cat-priv"},
        )
        assert r_bad_cat.status_code == 400, r_bad_cat.text

        # POST 传 Owner 合法 account_id & category_id → 200
        r_ok = client.post(
            "/api/v1/write/ledgers/shared-txval/transactions",
            headers=hdr_editor_web,
            json={**base_tx, "account_id": "ow-acc-1", "category_id": "ow-cat-1"},
        )
        assert r_ok.status_code == 200, r_ok.text
        tx_id = r_ok.json()["entity_id"]

        # PATCH 改用 Editor 个人 account_id / to_account_id / category_id → 均 400
        for bad_patch in (
            {"base_change_id": 0, "account_id": "ed-acc-priv"},
            {"base_change_id": 0, "to_account_id": "ed-acc-priv"},
            {"base_change_id": 0, "category_id": "ed-cat-priv"},
        ):
            r_bad_p = client.patch(
                f"/api/v1/write/ledgers/shared-txval/transactions/{tx_id}",
                headers=hdr_editor_web,
                json=bad_patch,
            )
            assert r_bad_p.status_code == 400, r_bad_p.text

        # PATCH 改用 Owner 合法 account_id 或仅改 note → 200
        r_ok_p = client.patch(
            f"/api/v1/write/ledgers/shared-txval/transactions/{tx_id}",
            headers=hdr_editor_web,
            json={"base_change_id": 0, "account_id": "ow-acc-2", "note": "合法更新"},
        )
        assert r_ok_p.status_code == 200, r_ok_p.text
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 9. workspace.py 排除加入的他人共享账本 + admin target_user_id + 币种大写归一   #
# --------------------------------------------------------------------------- #


def test_workspace_excludes_joined_shared_ledgers_and_uses_target_user_id(monkeypatch):
    """验证：
    1) list_workspace_accounts 与 workspace_net_worth_history 未传 ledger_id 时
       仅聚合 target_user_id 自有账本，排除加入的他人共享账本流水；
    2) workspace_net_worth_history 在 admin 指定 user_id 时一致使用 target_user_id
       拉取账户、主币种与手动汇率覆盖。
    """
    from src.models import UserExchangeRateProjection, UserProfile
    from src.routers.read import workspace as workspace_router

    client, TS = _make_client()
    try:
        owner_app_tok = _login(client, "owner-ws2@t.com", device_id="d-oa", client_type="app")
        owner_web_tok = _login(client, "owner-ws2@t.com", device_id="d-ow", client_type="web")
        editor_app_tok = _login(client, "editor-ws2@t.com", device_id="d-ea", client_type="app")
        editor_web_tok = _login(client, "editor-ws2@t.com", device_id="d-ew", client_type="web")

        hdr_owner_app = {"Authorization": f"Bearer {owner_app_tok}"}
        hdr_owner_web = {"Authorization": f"Bearer {owner_web_tok}", "X-Device-ID": "d-ow"}
        hdr_editor_app = {"Authorization": f"Bearer {editor_app_tok}"}
        hdr_editor_web = {"Authorization": f"Bearer {editor_web_tok}", "X-Device-ID": "d-ew"}

        # Owner 共享账本（故意使用同名 sync_id="acc-collide" 测试流水不被混入 Editor 个人聚合）
        assert (
            client.post(
                "/api/v1/write/ledgers",
                json={"ledger_id": "shared-ws2", "ledger_name": "家庭共享", "currency": "CNY"},
                headers=hdr_owner_web,
            ).status_code
            == 200
        )
        _push(
            client,
            hdr_owner_app,
            "shared-ws2",
            "account",
            "acc-collide",
            {
                "syncId": "acc-collide",
                "name": "家庭卡",
                "type": "bank_card",
                "currency": "USD",
                "initialBalance": 100.0,
            },
            device_id="d-oa",
        )
        _push(
            client,
            hdr_owner_app,
            "shared-ws2",
            "transaction",
            "tx-shared-big",
            {
                "syncId": "tx-shared-big",
                "type": "expense",
                "amount": 900.0,
                "accountId": "acc-collide",
                "happenedAt": "2026-02-10T00:00:00+00:00",
            },
            device_id="d-oa",
        )

        # Editor 个人账本 + 个人账户（sync_id="acc-collide"，期初 2000，支出 100 → 余额 1900）
        _push(
            client,
            hdr_editor_app,
            "ed-own",
            "ledger",
            "ed-own",
            {"syncId": "ed-own", "ledgerName": "个人", "currency": "CNY"},
            device_id="d-ea",
        )
        _push(
            client,
            hdr_editor_app,
            "ed-own",
            "account",
            "acc-collide",
            {
                "syncId": "acc-collide",
                "name": "个人卡",
                "type": "bank_card",
                "currency": "CNY",
                "initialBalance": 2000.0,
            },
            device_id="d-ea",
        )
        _push(
            client,
            hdr_editor_app,
            "ed-own",
            "transaction",
            "tx-ed-1",
            {
                "syncId": "tx-ed-1",
                "type": "expense",
                "amount": 100.0,
                "accountId": "acc-collide",
                "happenedAt": "2026-02-15T00:00:00+00:00",
            },
            device_id="d-ea",
        )

        # Editor 加入 Owner 的共享账本
        code = client.post(
            "/api/v1/ledgers/shared-ws2/invites",
            json={"role": "editor", "expires_in_hours": 24},
            headers=hdr_owner_web,
        ).json()["code"]
        assert client.post(f"/api/v1/invites/{code}/accept", headers=hdr_editor_web).status_code == 200

        # 1) Editor 个人 workspace/accounts 与 net-worth-history 必须排除 shared-ws2 的 -900 流水
        r_acc = client.get("/api/v1/read/workspace/accounts", headers=hdr_editor_web)
        assert r_acc.status_code == 200, r_acc.text
        ed_acc = next(a for a in r_acc.json() if a["id"] == "acc-collide")
        assert ed_acc["balance"] == 1900.0
        assert ed_acc["tx_count"] == 1

        r_nwh = client.get("/api/v1/read/workspace/net-worth-history", headers=hdr_editor_web)
        assert r_nwh.status_code == 200, r_nwh.text
        by_bucket = {s["bucket"]: s["net_worth"] for s in r_nwh.json()["series"]}
        assert by_bucket["2026-02"] == 1900.0

        # 2) Admin 模式下查询 Owner 的 net-worth-history：必须用 target_user_id 读 Owner 的账户/主币种/汇率覆盖
        with TS() as db:
            owner_id = db.scalar(select(User.id).where(User.email == "owner-ws2@t.com"))
            assert owner_id is not None
            prof = db.scalar(select(UserProfile).where(UserProfile.user_id == owner_id))
            if prof is None:
                db.add(UserProfile(user_id=owner_id, primary_currency="CNY"))
            else:
                prof.primary_currency = "CNY"
            db.add(
                UserExchangeRateProjection(
                    user_id=owner_id,
                    sync_id="rate-owner-usd",
                    base_currency="CNY",
                    quote_currency="USD",
                    rate="8.0",
                )
            )
            db.commit()

        monkeypatch.setattr(workspace_router, "_is_admin", lambda _user: True)
        r_admin_nwh = client.get(
            "/api/v1/read/workspace/net-worth-history",
            headers=hdr_editor_web,
            params={"user_id": owner_id},
        )
        assert r_admin_nwh.status_code == 200, r_admin_nwh.text
        admin_by_bucket = {s["bucket"]: s["net_worth"] for s in r_admin_nwh.json()["series"]}
        # Owner: USD 100 - 900 = -800 USD × 8.0 = -6400 CNY
        assert admin_by_bucket["2026-02"] == -6400.0
    finally:
        app.dependency_overrides.clear()


def test_uppercase_currency_normalization_in_mutator_and_mcp(mcp_ctx):
    """create_account / update_account 写入大写 currency；MCP 余额与净值历史对存量小写币种也归一大写。"""
    from src.models import UserExchangeRateProjection, UserProfile

    # 1) create_account 传小写带空格 " usd " → 落库 "USD"
    created = _run(
        capabilities.manage_account(
            mcp_ctx.user,
            action="create",
            ledger_id=mcp_ctx.ledger_id,
            data=capabilities.AccountFields(
                name="美元户",
                account_type="bank_card",
                currency=" usd ",
                initial_balance=100.0,
            ),
        )
    )
    assert created["status"] == "completed", created
    usd_id = created["sync_ids"][0]
    with mcp_ctx.sessions() as db:
        row = db.get(UserAccountProjection, (mcp_ctx.user.id, usd_id))
        assert row is not None
        assert row.currency == "USD"

    # 2) update_account 传小写带空格 " eur " → 落库 "EUR"
    updated = _run(
        capabilities.manage_account(
            mcp_ctx.user,
            action="update",
            ledger_id=mcp_ctx.ledger_id,
            account_id=usd_id,
            data=capabilities.AccountFields(currency=" eur "),
        )
    )
    assert updated["status"] == "completed", updated
    with mcp_ctx.sessions() as db:
        row = db.get(UserAccountProjection, (mcp_ctx.user.id, usd_id))
        assert row is not None
        assert row.currency == "EUR"

        # 3) 模拟存量投影行残留小写币种 " eur "，验证 MCP get_account_balances / get_net_worth_history 仍归一为 "EUR"
        db.add(
            UserAccountProjection(
                user_id=mcp_ctx.user.id,
                sync_id="acc-legacy-eur",
                name="老欧元户",
                account_type="cash",
                currency=" eur ",
                initial_balance=50.0,
                source_change_id=10,
            )
        )
        prof = db.scalar(select(UserProfile).where(UserProfile.user_id == mcp_ctx.user.id))
        if prof is None:
            db.add(UserProfile(user_id=mcp_ctx.user.id, primary_currency="CNY"))
        else:
            prof.primary_currency = "CNY"
        db.add(
            UserExchangeRateProjection(
                user_id=mcp_ctx.user.id,
                sync_id="rate-eur",
                base_currency="CNY",
                quote_currency="EUR",
                rate="8.0",
            )
        )
        db.commit()

    balances = capabilities.get_account_balances(mcp_ctx.user)
    assert list(balances["totals_by_currency"].keys()) == ["EUR"]
    assert balances["totals_by_currency"]["EUR"]["net_worth"] == 150.0
    assert all(a["currency"] == "EUR" for a in balances["accounts"])

    hist = capabilities.get_net_worth_history(mcp_ctx.user, base_currency=" cny ")
    assert hist["currency"] == "CNY"
    assert hist["conversion_complete"] is True
    assert hist["missing_conversion_currencies"] == []
    assert hist["series"][-1]["net_worth"] == 1200.0
    assert list(hist["series_by_currency"][-1]["by_currency"].keys()) == ["EUR"]


# --------------------------------------------------------------------------- #
# 10. 服务端 asset <-> liability 账户类型切换守卫                               #
# --------------------------------------------------------------------------- #


def test_update_account_rejects_asset_liability_cross_switch():
    """snapshot_mutator.update_account & HTTP PATCH 禁止资产/负债跨方向切换，允许同侧切换与空类型补填。"""
    from src.snapshot_mutator import update_account

    client, _ = _make_client()
    try:
        hdr_web = {
            "Authorization": f"Bearer {_login(client, 'switch@t.com', device_id='d-web', client_type='web')}",
            "X-Device-ID": "d-web",
        }
        assert (
            client.post(
                "/api/v1/write/ledgers",
                json={"ledger_id": "lg-sw", "ledger_name": "账本", "currency": "CNY"},
                headers=hdr_web,
            ).status_code
            == 200
        )

        # 创建资产户与负债户
        bank_id = client.post(
            "/api/v1/write/ledgers/lg-sw/accounts",
            headers=hdr_web,
            json={"base_change_id": 0, "name": "银行卡", "account_type": "bank_card", "currency": "CNY"},
        ).json()["entity_id"]
        cc_id = client.post(
            "/api/v1/write/ledgers/lg-sw/accounts",
            headers=hdr_web,
            json={"base_change_id": 0, "name": "信用卡", "account_type": "credit_card", "currency": "CNY"},
        ).json()["entity_id"]

        # 跨方向切换 → HTTP 400
        for acc_id, target_type in [
            (bank_id, "credit_card"),
            (bank_id, "loan"),
            (cc_id, "bank_card"),
            (cc_id, "deposit"),
            (cc_id, None),
        ]:
            resp = client.patch(
                f"/api/v1/write/ledgers/lg-sw/accounts/{acc_id}",
                headers=hdr_web,
                json={"base_change_id": 0, "account_type": target_type},
            )
            assert resp.status_code == 400, resp.text
            assert "cannot switch between asset and liability account types" in resp.text

        # 同侧切换 → HTTP 200
        r_asset_ok = client.patch(
            f"/api/v1/write/ledgers/lg-sw/accounts/{bank_id}",
            headers=hdr_web,
            json={"base_change_id": 0, "account_type": "deposit"},
        )
        assert r_asset_ok.status_code == 200, r_asset_ok.text

        r_liab_ok = client.patch(
            f"/api/v1/write/ledgers/lg-sw/accounts/{cc_id}",
            headers=hdr_web,
            json={"base_change_id": 0, "account_type": "loan"},
        )
        assert r_liab_ok.status_code == 200, r_liab_ok.text

        # 旧数据 old_type 为空时允许补填为负债类型
        snap = {
            "accounts": [
                {"syncId": "acc-untyped", "name": "旧账户", "type": None, "currency": "CNY"}
            ]
        }
        updated = update_account(snap, "acc-untyped", {"account_type": "credit_card"})
        assert updated["accounts"][0]["type"] == "credit_card"
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 11. rebuild_from_snapshot 恢复 pre-0029 备份时保留既有 exclude_from_total     #
# --------------------------------------------------------------------------- #


def test_rebuild_from_snapshot_preserves_exclude_from_total_for_pre_0029_backup():
    """恢复缺少 excludeFromTotal 键的 pre-0029 快照时，保留 UserAccountProjection 既有标记。"""
    client, TS = _make_client()
    try:
        hdr = {"Authorization": f"Bearer {_login(client, 'rebuild-pre29@t.com')}"}
        _push(
            client,
            hdr,
            "lg-pre29",
            "ledger",
            "lg-pre29",
            {"syncId": "lg-pre29", "ledgerName": "账本", "currency": "CNY"},
        )
        _push(
            client,
            hdr,
            "lg-pre29",
            "account",
            "acc-keep-true",
            {
                "syncId": "acc-keep-true",
                "name": "老不计入户",
                "type": "deposit",
                "currency": "CNY",
                "initialBalance": 1000.0,
                "excludeFromTotal": True,
            },
        )
        _push(
            client,
            hdr,
            "lg-pre29",
            "account",
            "acc-explicit-false",
            {
                "syncId": "acc-explicit-false",
                "name": "显式重置户",
                "type": "cash",
                "currency": "CNY",
                "initialBalance": 500.0,
                "excludeFromTotal": True,
            },
        )

        with TS() as db:
            ledger = db.scalar(select(Ledger).where(Ledger.external_id == "lg-pre29"))
            assert ledger is not None
            legacy_snapshot = {
                "ledgerName": "账本",
                "currency": "CNY",
                "items": [],
                "accounts": [
                    # pre-0029 备份：完全不含 excludeFromTotal / exclude_from_total 键
                    {
                        "syncId": "acc-keep-true",
                        "name": "老不计入户(备份)",
                        "type": "deposit",
                        "currency": "CNY",
                        "initialBalance": 1000.0,
                    },
                    # 显式带 excludeFromTotal=False → 应覆盖为 False
                    {
                        "syncId": "acc-explicit-false",
                        "name": "显式重置户",
                        "type": "cash",
                        "currency": "CNY",
                        "initialBalance": 500.0,
                        "excludeFromTotal": False,
                    },
                    # 全新账户且不含键 → 默认 False
                    {
                        "syncId": "acc-new-legacy",
                        "name": "备份新户",
                        "type": "cash",
                        "currency": "CNY",
                        "initialBalance": 200.0,
                    },
                    # snake_case 兼容键 → 识别为 True
                    {
                        "syncId": "acc-snake-true",
                        "name": "下划线键户",
                        "type": "cash",
                        "currency": "CNY",
                        "initialBalance": 300.0,
                        "exclude_from_total": True,
                    },
                ],
                "categories": [],
                "tags": [],
                "budgets": [],
            }
            rebuild_from_snapshot(
                db,
                ledger_id=ledger.id,
                user_id=ledger.user_id,
                snapshot=legacy_snapshot,
                source_change_id=123,
            )
            db.commit()

        keep_row = _account_row(TS, "rebuild-pre29@t.com", "acc-keep-true")
        assert keep_row.name == "老不计入户(备份)"
        assert keep_row.exclude_from_total is True

        reset_row = _account_row(TS, "rebuild-pre29@t.com", "acc-explicit-false")
        assert reset_row.exclude_from_total is False

        new_row = _account_row(TS, "rebuild-pre29@t.com", "acc-new-legacy")
        assert new_row.exclude_from_total is False

        snake_row = _account_row(TS, "rebuild-pre29@t.com", "acc-snake-true")
        assert snake_row.exclude_from_total is True
    finally:
        app.dependency_overrides.clear()

"""父分类支持直接记账（方案 1）端到端回归测试：

覆盖：
1. /read/workspace/analytics 一级归并（含 direct_total / direct_tx_count / sub_categories）
   + 年度 anomaly_months 按一级分类归因 + 同名收支分类不混计 tx_count
2. /read/workspace/transactions & /read/workspace/transactions.csv：
   - 默认 include_children=true 展开父+子
   - direct_only=true / include_children=false 仅命中父分类直挂交易
   - 共享账本下按账本 Owner（而非 caller）的分类树展开
3. /read/workspace/attachments：父分类展开 + direct_only 过滤
4. /sync/push L2→L1 升级时显式清空 parentSyncId / parentName
5. AI 上下文加载：保留有二级子分类的一级父分类，并在 prompt 中结构化展示父子层级
6. MCP read_tools.list_transactions / get_analytics_summary / analysis_tools.analyze_transactions
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app
from src.mcp import analysis_tools
from src.mcp.tools import read_tools as mcp_read
from src.models import Ledger, LedgerMember, ReadTxProjection, User, UserCategoryProjection
from src.routers.ai.parse_tx_image import (
    _load_ledger_context,
    _load_ledger_context_with_hierarchy,
)
from src.services.ai.prompts import build_parse_tx_text_messages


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


def _register_and_token(
    client: TestClient, email: str, *, device_id: str, client_type: str
) -> str:
    client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": device_id,
            "client_type": client_type,
            "device_name": f"pytest-{client_type}",
            "platform": "test",
        },
    )
    r = client.post(
        "/api/v1/auth/login",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": device_id,
            "client_type": client_type,
            "device_name": f"pytest-{client_type}",
            "platform": "test",
        },
    )
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _two_tokens(client: TestClient, email: str) -> tuple[str, str]:
    app_token = _register_and_token(client, email, device_id="d-app", client_type="app")
    web_token = _register_and_token(client, email, device_id="d-web", client_type="web")
    return app_token, web_token


def _push(client, hdr, ledger_id, entity_type, sync_id, payload, *, action="upsert"):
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
        json={"device_id": "d-app", "changes": [body]},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _seed_hierarchy_ledger(client: TestClient, hdr_app: dict[str, str], ledger_id="lg1"):
    _push(
        client,
        hdr_app,
        ledger_id,
        "ledger",
        ledger_id,
        {"syncId": ledger_id, "ledgerName": "测试账本", "currency": "CNY"},
    )
    # 支出父分类：餐饮 + 2 个二级子分类（外卖、咖啡）
    _push(
        client,
        hdr_app,
        ledger_id,
        "category",
        "cat_food",
        {"syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 1, "sortOrder": 1},
    )
    _push(
        client,
        hdr_app,
        ledger_id,
        "category",
        "cat_delivery",
        {
            "syncId": "cat_delivery",
            "name": "外卖",
            "kind": "expense",
            "level": 2,
            "parentSyncId": "cat_food",
            "parentName": "餐饮",
            "sortOrder": 2,
        },
    )
    _push(
        client,
        hdr_app,
        ledger_id,
        "category",
        "cat_coffee",
        {
            "syncId": "cat_coffee",
            "name": "咖啡",
            "kind": "expense",
            "level": 2,
            "parentSyncId": "cat_food",
            "parentName": "餐饮",
            "sortOrder": 3,
        },
    )
    # 支出无子分类：交通
    _push(
        client,
        hdr_app,
        ledger_id,
        "category",
        "cat_transit",
        {"syncId": "cat_transit", "name": "交通", "kind": "expense", "level": 1, "sortOrder": 4},
    )
    # 同名收入分类「其他」与支出分类「其他」，验证收支不混计
    _push(
        client,
        hdr_app,
        ledger_id,
        "category",
        "cat_other_exp",
        {"syncId": "cat_other_exp", "name": "其他", "kind": "expense", "level": 1, "sortOrder": 5},
    )
    _push(
        client,
        hdr_app,
        ledger_id,
        "category",
        "cat_other_inc",
        {"syncId": "cat_other_inc", "name": "其他", "kind": "income", "level": 1, "sortOrder": 6},
    )


def test_workspace_analytics_rolls_up_l2_with_direct_and_sub_categories():
    client, _ = _make_client()
    try:
        app_token, web_token = _two_tokens(client, "rollup-an@t.com")
        hdr_app = {"Authorization": f"Bearer {app_token}"}
        hdr_web = {"Authorization": f"Bearer {web_token}"}
        _seed_hierarchy_ledger(client, hdr_app)

        # 直接记在父分类「餐饮」100 + 外卖 60 + 咖啡 40 + 交通 50 + 其他(支出) 20 + 其他(收入) 300
        _push(
            client, hdr_app, "lg1", "transaction", "tx_food_direct",
            {
                "syncId": "tx_food_direct", "type": "expense", "amount": 100,
                "categoryId": "cat_food", "categoryName": "餐饮", "categoryKind": "expense",
                "happenedAt": "2026-06-10T08:00:00+00:00",
            },
        )
        _push(
            client, hdr_app, "lg1", "transaction", "tx_delivery",
            {
                "syncId": "tx_delivery", "type": "expense", "amount": 60,
                "categoryId": "cat_delivery", "categoryName": "外卖", "categoryKind": "expense",
                "happenedAt": "2026-06-11T08:00:00+00:00",
            },
        )
        _push(
            client, hdr_app, "lg1", "transaction", "tx_coffee",
            {
                "syncId": "tx_coffee", "type": "expense", "amount": 40,
                "categoryId": "cat_coffee", "categoryName": "咖啡", "categoryKind": "expense",
                "happenedAt": "2026-06-12T08:00:00+00:00",
            },
        )
        _push(
            client, hdr_app, "lg1", "transaction", "tx_transit",
            {
                "syncId": "tx_transit", "type": "expense", "amount": 50,
                "categoryId": "cat_transit", "categoryName": "交通", "categoryKind": "expense",
                "happenedAt": "2026-06-13T08:00:00+00:00",
            },
        )
        _push(
            client, hdr_app, "lg1", "transaction", "tx_other_exp",
            {
                "syncId": "tx_other_exp", "type": "expense", "amount": 20,
                "categoryId": "cat_other_exp", "categoryName": "其他", "categoryKind": "expense",
                "happenedAt": "2026-06-14T08:00:00+00:00",
            },
        )
        _push(
            client, hdr_app, "lg1", "transaction", "tx_other_inc",
            {
                "syncId": "tx_other_inc", "type": "income", "amount": 300,
                "categoryId": "cat_other_inc", "categoryName": "其他", "categoryKind": "income",
                "happenedAt": "2026-06-15T08:00:00+00:00",
            },
        )

        r = client.get(
            "/api/v1/read/workspace/analytics",
            params={"ledger_id": "lg1", "scope": "month", "period": "2026-06", "metric": "expense"},
            headers=hdr_web,
        )
        assert r.status_code == 200, r.text
        ranks = r.json()["category_ranks"]
        assert [row["category_name"] for row in ranks] == ["餐饮", "交通", "其他"]

        food = ranks[0]
        assert food["category_id"] == "cat_food"
        assert food["total"] == 200.0
        assert food["tx_count"] == 3
        assert food["direct_total"] == 100.0
        assert food["direct_tx_count"] == 1
        assert [sub["category_name"] for sub in food["sub_categories"]] == ["外卖", "咖啡"]
        assert food["sub_categories"][0]["category_id"] == "cat_delivery"
        assert food["sub_categories"][0]["total"] == 60.0
        assert food["sub_categories"][1]["total"] == 40.0

        # 同名收入不污染支出「其他」的 tx_count
        other_exp = ranks[2]
        assert other_exp["category_id"] == "cat_other_exp"
        assert other_exp["total"] == 20.0
        assert other_exp["tx_count"] == 1

        # 收入维度独立返回
        r_inc = client.get(
            "/api/v1/read/workspace/analytics",
            params={"ledger_id": "lg1", "scope": "month", "period": "2026-06", "metric": "income"},
            headers=hdr_web,
        )
        assert r_inc.status_code == 200
        inc_ranks = r_inc.json()["category_ranks"]
        assert len(inc_ranks) == 1
        assert inc_ranks[0]["category_id"] == "cat_other_inc"
        assert inc_ranks[0]["tx_count"] == 1
        assert inc_ranks[0]["total"] == 300.0
    finally:
        app.dependency_overrides.clear()


def test_workspace_analytics_anomaly_months_attributes_to_l1_parent():
    client, _ = _make_client()
    try:
        app_token, web_token = _two_tokens(client, "anomaly-l1@t.com")
        hdr_app = {"Authorization": f"Bearer {app_token}"}
        hdr_web = {"Authorization": f"Bearer {web_token}"}
        _seed_hierarchy_ledger(client, hdr_app)

        # 1~3 月正常月：餐饮直挂 50 + 外卖 50 = 100
        for month in ("01", "02", "03"):
            _push(
                client, hdr_app, "lg1", "transaction", f"tx_m{month}_d",
                {
                    "syncId": f"tx_m{month}_d", "type": "expense", "amount": 50,
                    "categoryId": "cat_food", "categoryName": "餐饮", "categoryKind": "expense",
                    "happenedAt": f"2026-{month}-10T08:00:00+00:00",
                },
            )
            _push(
                client, hdr_app, "lg1", "transaction", f"tx_m{month}_s",
                {
                    "syncId": f"tx_m{month}_s", "type": "expense", "amount": 50,
                    "categoryId": "cat_delivery", "categoryName": "外卖", "categoryKind": "expense",
                    "happenedAt": f"2026-{month}-11T08:00:00+00:00",
                },
            )
        # 4 月异常月：餐饮直挂 300 + 外卖 400 + 咖啡 200 = 900（应整体归因到一级分类「餐饮」）
        for sid, cid, cname, amt in [
            ("tx_m04_d", "cat_food", "餐饮", 300),
            ("tx_m04_s1", "cat_delivery", "外卖", 400),
            ("tx_m04_s2", "cat_coffee", "咖啡", 200),
        ]:
            _push(
                client, hdr_app, "lg1", "transaction", sid,
                {
                    "syncId": sid, "type": "expense", "amount": amt,
                    "categoryId": cid, "categoryName": cname, "categoryKind": "expense",
                    "happenedAt": "2026-04-10T08:00:00+00:00",
                },
            )

        r = client.get(
            "/api/v1/read/workspace/analytics",
            params={"ledger_id": "lg1", "scope": "year", "period": "2026", "metric": "expense"},
            headers=hdr_web,
        )
        assert r.status_code == 200, r.text
        anomalies = r.json()["anomaly_months"]
        assert len(anomalies) == 1
        assert anomalies[0]["bucket"] == "2026-04"
        top_attr = anomalies[0]["top_attributions"][0]
        assert top_attr["category_name"] == "餐饮"
        assert top_attr["amount"] == 900.0
    finally:
        app.dependency_overrides.clear()


def test_transactions_csv_and_shared_ledger_owner_category_filtering():
    client, Session = _make_client()
    try:
        owner_app, owner_web = _two_tokens(client, "owner-flt@t.com")
        _, editor_web = _two_tokens(client, "editor-flt@t.com")
        hdr_owner_app = {"Authorization": f"Bearer {owner_app}"}
        hdr_owner_web = {"Authorization": f"Bearer {owner_web}"}
        hdr_editor_web = {"Authorization": f"Bearer {editor_web}"}

        _seed_hierarchy_ledger(client, hdr_owner_app, ledger_id="lg_shared")
        _push(
            client, hdr_owner_app, "lg_shared", "transaction", "tx_p",
            {
                "syncId": "tx_p", "type": "expense", "amount": 80,
                "categoryId": "cat_food", "categoryName": "餐饮", "categoryKind": "expense",
                "note": "父分类直挂", "happenedAt": "2026-06-10T08:00:00+00:00",
            },
        )
        _push(
            client, hdr_owner_app, "lg_shared", "transaction", "tx_c",
            {
                "syncId": "tx_c", "type": "expense", "amount": 35,
                "categoryId": "cat_delivery", "categoryName": "外卖", "categoryKind": "expense",
                "note": "二级外卖", "happenedAt": "2026-06-11T08:00:00+00:00",
            },
        )
        _push(
            client, hdr_owner_app, "lg_shared", "transaction", "tx_other",
            {
                "syncId": "tx_other", "type": "expense", "amount": 15,
                "categoryId": "cat_transit", "categoryName": "交通", "categoryKind": "expense",
                "note": "地铁", "happenedAt": "2026-06-12T08:00:00+00:00",
            },
        )

        # Editor 名下存在同名分类，且历史流水缺失 category_sync_id。
        assert client.post("/api/v1/write/ledgers", headers=hdr_editor_web, json={
            "ledger_id": "lg_private", "ledger_name": "个人账本", "currency": "CNY",
        }).is_success
        category = client.post("/api/v1/write/ledgers/lg_private/categories",
                               headers=hdr_editor_web, json={
            "base_change_id": 0, "name": "餐饮", "kind": "expense",
        })
        assert category.is_success, category.text
        tx_private = client.post("/api/v1/write/ledgers/lg_private/transactions",
                                 headers=hdr_editor_web, json={
            "base_change_id": 0, "tx_type": "expense", "amount": 10,
            "category_id": category.json()["entity_id"], "note": "其他Owner的历史交易",
            "happened_at": "2026-06-12T08:00:00+00:00",
        })
        assert tx_private.is_success, tx_private.text
        private_sync_id = tx_private.json()["entity_id"]
        # 仅提交分类 ID 时，流水显示名称从同一 Owner 的分类树读取。
        private_read = client.get("/api/v1/read/workspace/transactions",
                                  params={"ledger_id": "lg_private"},
                                  headers=hdr_editor_web)
        assert private_read.status_code == 200
        assert private_read.json()["items"][0]["category_name"] == "餐饮"

        # 把 editor 加入 lg_shared。

        with Session() as db:
            led = db.scalar(select(Ledger).where(Ledger.external_id == "lg_shared"))
            editor = db.scalar(select(User).where(User.email == "editor-flt@t.com"))
            db.add(LedgerMember(ledger_id=led.id, user_id=editor.id, role="editor"))
            for sync_id in ("tx_c", private_sync_id):
                legacy = db.scalar(select(ReadTxProjection).where(
                    ReadTxProjection.sync_id == sync_id
                ))
                legacy.category_sync_id = None
                if sync_id == private_sync_id:
                    legacy.category_name = "餐饮"
                    legacy.category_kind = "expense"
            db.commit()

        # 1. Owner 默认 include_children=true 查父分类 → 命中父 + 子
        r_all = client.get(
            "/api/v1/read/workspace/transactions",
            params={"ledger_id": "lg_shared", "category_sync_id": "cat_food"},
            headers=hdr_owner_web,
        )
        assert r_all.status_code == 200
        assert {item["id"] for item in r_all.json()["items"]} == {"tx_p", "tx_c"}

        # 2. Owner direct_only=true → 仅命中父分类直挂
        r_direct = client.get(
            "/api/v1/read/workspace/transactions",
            params={"ledger_id": "lg_shared", "category_sync_id": "cat_food", "direct_only": "true"},
            headers=hdr_owner_web,
        )
        assert r_direct.status_code == 200
        assert [item["id"] for item in r_direct.json()["items"]] == ["tx_p"]

        # 3. Editor 查共享账本父分类 → 按 Owner 分类树展开（即使 Editor 自己无分类）
        r_editor_all = client.get(
            "/api/v1/read/workspace/transactions",
            params={"ledger_id": "lg_shared", "category_sync_id": "cat_food"},
            headers=hdr_editor_web,
        )
        assert r_editor_all.status_code == 200
        assert {item["id"] for item in r_editor_all.json()["items"]} == {"tx_p", "tx_c"}

        r_editor_workspace = client.get(
            "/api/v1/read/workspace/transactions",
            params={"category_sync_id": "cat_food"},
            headers=hdr_editor_web,
        )
        assert r_editor_workspace.status_code == 200
        assert {item["id"] for item in r_editor_workspace.json()["items"]} == {"tx_p", "tx_c"}
        csv_editor_workspace = client.get(
            "/api/v1/read/workspace/transactions.csv",
            params={"category_sync_id": "cat_food"},
            headers=hdr_editor_web,
        )
        assert csv_editor_workspace.status_code == 200
        assert "餐饮,外卖," in csv_editor_workspace.text
        assert "其他Owner的历史交易" not in csv_editor_workspace.text

        r_editor_direct = client.get(
            "/api/v1/read/workspace/transactions",
            params={"ledger_id": "lg_shared", "category_sync_id": "cat_food", "include_children": "false"},
            headers=hdr_editor_web,
        )
        assert r_editor_direct.status_code == 200
        assert [item["id"] for item in r_editor_direct.json()["items"]] == ["tx_p"]

        # 4. CSV 导出同步遵守 include_children / direct_only
        csv_all = client.get(
            "/api/v1/read/workspace/transactions.csv",
            params={"ledger_id": "lg_shared", "category_sync_id": "cat_food", "lang": "zh-CN"},
            headers=hdr_owner_web,
        )
        assert csv_all.status_code == 200
        assert "父分类直挂" in csv_all.text
        assert "二级外卖" in csv_all.text
        assert "地铁" not in csv_all.text

        csv_direct = client.get(
            "/api/v1/read/workspace/transactions.csv",
            params={
                "ledger_id": "lg_shared",
                "category_sync_id": "cat_food",
                "direct_only": "true",
                "lang": "zh-CN",
            },
            headers=hdr_owner_web,
        )
        assert csv_direct.status_code == 200
        assert "父分类直挂" in csv_direct.text
        assert "二级外卖" not in csv_direct.text
    finally:
        app.dependency_overrides.clear()


def test_sync_applier_l2_to_l1_promotion_clears_parent_fields():
    client, Session = _make_client()
    try:
        app_token, _ = _two_tokens(client, "l2-promote@t.com")
        hdr_app = {"Authorization": f"Bearer {app_token}"}
        _seed_hierarchy_ledger(client, hdr_app)

        # 将二级分类 cat_delivery 升级为一级分类，不带 parentSyncId/parentName 或带空串
        _push(
            client,
            hdr_app,
            "lg1",
            "category",
            "cat_delivery",
            {"syncId": "cat_delivery", "name": "外卖", "kind": "expense", "level": 1},
        )

        with Session() as db:
            row = db.scalar(
                select(UserCategoryProjection).where(
                    UserCategoryProjection.sync_id == "cat_delivery"
                )
            )
            assert row is not None
            assert row.level == 1
            assert row.parent_sync_id is None
            assert row.parent_name is None
    finally:
        app.dependency_overrides.clear()


def test_ai_context_includes_parent_categories_with_children_and_hierarchy_hint():
    client, Session = _make_client()
    try:
        app_token, _ = _two_tokens(client, "ai-parent@t.com")
        hdr_app = {"Authorization": f"Bearer {app_token}"}
        _seed_hierarchy_ledger(client, hdr_app)

        with Session() as db:
            user = db.scalar(select(User).where(User.email == "ai-parent@t.com"))
            cats, accts, currency = _load_ledger_context(db, "lg1", user.id)
            assert "餐饮" in cats
            assert "外卖" in cats
            assert "咖啡" in cats
            assert "交通" in cats
            assert currency == "CNY"

            cats2, hierarchy, _, _ = _load_ledger_context_with_hierarchy(db, "lg1", user.id)
            assert cats2 == cats
            msgs = build_parse_tx_text_messages(
                text="吃饭花了 58",
                categories=cats2,
                category_hierarchy=hierarchy,
                accounts=accts,
                ledger_currency=currency,
                now=datetime(2026, 6, 15, tzinfo=timezone.utc),
                locale="zh",
            )
            prompt = str(msgs[0]["content"])
            assert "餐饮（子类: 外卖、咖啡）" in prompt
            assert "可直接选一级父分类" in prompt
    finally:
        app.dependency_overrides.clear()


def test_mcp_list_analyze_and_summary_support_parent_category_hierarchy(monkeypatch):
    client, Session = _make_client()
    monkeypatch.setattr(mcp_read, "SessionLocal", Session)
    try:
        app_token, _ = _two_tokens(client, "mcp-parent@t.com")
        hdr_app = {"Authorization": f"Bearer {app_token}"}
        _seed_hierarchy_ledger(client, hdr_app)

        _push(
            client, hdr_app, "lg1", "transaction", "tx_p",
            {
                "syncId": "tx_p", "type": "expense", "amount": 120,
                "categoryId": "cat_food", "categoryName": "餐饮", "categoryKind": "expense",
                "happenedAt": "2026-06-10T08:00:00+00:00",
            },
        )
        _push(
            client, hdr_app, "lg1", "transaction", "tx_c",
            {
                "syncId": "tx_c", "type": "expense", "amount": 45,
                "categoryId": "cat_delivery", "categoryName": "外卖", "categoryKind": "expense",
                "happenedAt": "2026-06-11T08:00:00+00:00",
            },
        )

        with Session() as db:
            user = db.scalar(select(User).where(User.email == "mcp-parent@t.com"))

        # 1. MCP list_transactions by category_id & by category name
        res_family = mcp_read.list_transactions(user, ledger_id="lg1", category_id="cat_food")
        assert {i["sync_id"] for i in res_family["items"]} == {"tx_p", "tx_c"}

        res_direct = mcp_read.list_transactions(
            user, ledger_id="lg1", category_id="cat_food", direct_only=True
        )
        assert [i["sync_id"] for i in res_direct["items"]] == ["tx_p"]

        res_name_family = mcp_read.list_transactions(user, ledger_id="lg1", category="餐饮")
        assert {i["sync_id"] for i in res_name_family["items"]} == {"tx_p", "tx_c"}

        res_name_direct = mcp_read.list_transactions(
            user, ledger_id="lg1", category="餐饮", direct_only=True
        )
        assert [i["sync_id"] for i in res_name_direct["items"]] == ["tx_p"]

        # 2. MCP analyze_transactions: filter expands parent + category_level="top" rolls up
        an_top = analysis_tools.analyze_transactions(
            user,
            ledger_id="lg1",
            filters=analysis_tools.TransactionFilter(category_ids=["cat_food"]),
            group_by="category",
            category_level="top",
        )
        assert an_top["totals"]["expense"] == 165.0
        assert len(an_top["groups"]) == 1
        g = an_top["groups"][0]
        assert g["key"] == "cat_food"
        assert g["category_name"] == "餐饮"
        assert g["expense"] == 165.0
        assert g["direct_expense"] == 120.0
        assert g["direct_tx_count"] == 1
        assert g["sub_categories"][0]["category_id"] == "cat_delivery"
        assert g["sub_categories"][0]["expense"] == 45.0
        assert an_top["drill_down"]["include_children"] is True
        assert an_top["drill_down"]["direct_only"] is False

        an_direct = analysis_tools.analyze_transactions(
            user,
            ledger_id="lg1",
            filters=analysis_tools.TransactionFilter(
                category_ids=["cat_food"], direct_only=True
            ),
            group_by="category",
        )
        assert an_direct["totals"]["expense"] == 120.0
        assert an_direct["drill_down"]["direct_only"] is True

        # 3. MCP get_analytics_summary exposes direct_total + sub_categories
        summary = mcp_read.get_analytics_summary(
            user, scope="month", period="2026-06", ledger_id="lg1"
        )
        assert summary["top_categories"][0]["category_id"] == "cat_food"
        assert summary["top_categories"][0]["name"] == "餐饮"
        assert summary["top_categories"][0]["total"] == 165.0
        assert summary["top_categories"][0]["direct_total"] == 120.0
        assert summary["top_categories"][0]["sub_categories"][0]["category_name"] == "外卖"

        for sid, category, name, amount, excluded in (
            ("tx_other", "cat_transit", "交通", 15, False),
            ("tx_excluded", "cat_food", "餐饮", 99, True),
        ):
            _push(
                client, hdr_app, "lg1", "transaction", sid,
                {
                    "syncId": sid, "type": "expense", "amount": amount,
                    "categoryId": category, "categoryName": name,
                    "excludeFromStats": excluded, "happenedAt": "2026-06-12T08:00:00+00:00",
                },
            )

        for ids, direct_only, expected in (
            (["cat_food"], False, {"tx_p", "tx_c"}),
            (["cat_food"], True, {"tx_p"}),
            (["cat_food", "cat_transit"], False, {"tx_p", "tx_c", "tx_other"}),
        ):
            analysis = analysis_tools.analyze_transactions(
                user, ledger_id="lg1", group_by="category",
                filters=analysis_tools.TransactionFilter(
                    category_ids=ids, direct_only=direct_only, tx_type="expense"
                ),
            )
            args = {key: value for key, value in analysis["drill_down"].items()
                    if key not in {"tool", "revision"}}
            rows = mcp_read.list_transactions(user, **args)["items"]
            assert {row["sync_id"] for row in rows} == expected
            assert sum(row["native_amount"] or row["amount"] for row in rows) == analysis["totals"]["expense"]
        regular = mcp_read.list_transactions(user, ledger_id="lg1", category_id="cat_food")
        assert {row["sync_id"] for row in regular["items"]} == {"tx_p", "tx_c", "tx_excluded"}
    finally:
        app.dependency_overrides.clear()


def test_attachment_gallery_expands_parent_category_and_respects_direct_only():
    client, _ = _make_client()
    try:
        app_token, web_token = _two_tokens(client, "att-parent@t.com")
        hdr_app = {"Authorization": f"Bearer {app_token}"}
        hdr_web = {"Authorization": f"Bearer {web_token}"}
        _seed_hierarchy_ledger(client, hdr_app)

        _push(
            client, hdr_app, "lg1", "transaction", "tx_att_parent",
            {
                "syncId": "tx_att_parent", "type": "expense", "amount": 90,
                "categoryId": "cat_food", "categoryName": "餐饮", "categoryKind": "expense",
                "happenedAt": "2026-06-10T08:00:00+00:00",
                "attachments": [{"fileName": "parent_receipt.jpg"}],
            },
        )
        _push(
            client, hdr_app, "lg1", "transaction", "tx_att_child",
            {
                "syncId": "tx_att_child", "type": "expense", "amount": 40,
                "categoryId": "cat_delivery", "categoryName": "外卖", "categoryKind": "expense",
                "happenedAt": "2026-06-11T08:00:00+00:00",
                "attachments": [{"fileName": "child_receipt.jpg"}],
            },
        )
        _push(
            client, hdr_app, "lg1", "transaction", "tx_att_other",
            {
                "syncId": "tx_att_other", "type": "expense", "amount": 20,
                "categoryId": "cat_transit", "categoryName": "交通", "categoryKind": "expense",
                "happenedAt": "2026-06-12T08:00:00+00:00",
                "attachments": [{"fileName": "transit_receipt.jpg"}],
            },
        )

        # 默认 include_children=true 查父分类 → 返回父 + 子共 2 张
        r_family = client.get(
            "/api/v1/read/workspace/attachments",
            params={"ledger_id": "lg1", "category_sync_id": "cat_food"},
            headers=hdr_web,
        )
        assert r_family.status_code == 200, r_family.text
        names_family = {i["attachment"]["fileName"] for i in r_family.json()["items"]}
        assert names_family == {"parent_receipt.jpg", "child_receipt.jpg"}

        # direct_only=true 仅返回父分类直挂 1 张
        r_direct = client.get(
            "/api/v1/read/workspace/attachments",
            params={"ledger_id": "lg1", "category_sync_id": "cat_food", "direct_only": "true"},
            headers=hdr_web,
        )
        assert r_direct.status_code == 200, r_direct.text
        names_direct = [i["attachment"]["fileName"] for i in r_direct.json()["items"]]
        assert names_direct == ["parent_receipt.jpg"]
    finally:
        app.dependency_overrides.clear()

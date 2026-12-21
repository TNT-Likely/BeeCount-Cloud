"""分类写入全路径的默认 Material 图标兜底回归测试。

验证 Web 写接口、CSV 导入、MCP create_category、/sync/push 以及 apply/rebuild
路径都不会把 Material 分类的空/缺失 icon 写进 SyncChange.payload_json 或
user_category_projection，同时保证：
  - 显式图标（含 'category'）与局部更新中的既有图标不被覆盖；
  - custom / community 图标类型的空 icon 保持原样。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.deps import require_any_scopes
from src.main import app
from src.mcp.tools import read_tools as mcp_read_tools
from src.mcp.tools import write_tools as mcp_write_tools
from src.models import Ledger, SyncChange, User, UserCategoryProjection
from src.projection import rebuild_from_snapshot
from src.routers.write import _shared as write_shared
from src.security import SCOPE_APP_WRITE, SCOPE_WEB_WRITE
from src.services.category_icon import (
    ensure_material_category_icon,
    is_material_icon_type,
)
from src.sync_applier import apply_user_change_to_projection


def _make_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    session_maker = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override():
        db = session_maker()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    return TestClient(app), session_maker


def _register_and_login(
    client: TestClient,
    email: str,
    *,
    device_id: str,
    client_type: str = "app",
) -> str:
    reg = client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": "Pa$$word1!"},
    )
    assert reg.status_code in (200, 409), reg.text
    res = client.post(
        "/api/v1/auth/login",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": device_id,
            "client_type": client_type,
            "device_name": f"pytest-{device_id}",
            "platform": "test",
        },
    )
    assert res.status_code == 200, res.text
    return res.json()["access_token"]


def _create_ledger(client: TestClient, token: str, name: str = "Main") -> str:
    res = client.post(
        "/api/v1/write/ledgers",
        headers={"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"},
        json={"ledger_name": name, "currency": "CNY"},
    )
    assert res.status_code == 200, res.text
    return res.json()["entity_id"]


def _push_category(
    client: TestClient,
    token: str,
    device_id: str,
    sync_id: str,
    payload: dict,
) -> dict:
    res = client.post(
        "/api/v1/sync/push",
        headers={"Authorization": f"Bearer {token}"},
        json={
            "device_id": device_id,
            "changes": [
                {
                    "ledger_id": "__user_global__",
                    "scope": "user",
                    "entity_type": "category",
                    "entity_sync_id": sync_id,
                    "action": "upsert",
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                    "payload": {"syncId": sync_id, **payload},
                }
            ],
            "return_results": True,
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["accepted"] == 1, body
    return body


def test_ensure_material_category_icon_rules() -> None:
    assert is_material_icon_type(None)
    assert is_material_icon_type("")
    assert is_material_icon_type("material")
    assert is_material_icon_type(" MATERIAL ")
    assert not is_material_icon_type("custom")
    assert not is_material_icon_type("community")

    filled = ensure_material_category_icon({"name": "医疗", "icon": None})
    assert filled["icon"] == "medical_services"

    blank = ensure_material_category_icon({"name": "未知分类", "icon": "   ", "iconType": "material"})
    assert blank["icon"] == "circle"

    explicit = {"name": "医疗", "icon": "local_hospital", "iconType": "material"}
    assert ensure_material_category_icon(explicit) is explicit

    default_cat = {"name": "医疗", "icon": "category", "iconType": "material"}
    assert ensure_material_category_icon(default_cat) is default_cat

    custom = {"name": "医疗", "icon": None, "iconType": "custom", "iconCloudFileId": "f1"}
    assert ensure_material_category_icon(custom) is custom

    community = {"name": "医疗", "icon": None, "iconType": "community"}
    assert ensure_material_category_icon(community) is community


def test_web_write_category_create_and_update_fill_default_material_icon() -> None:
    client, session_maker = _make_client()
    try:
        token = _register_and_login(
            client, "web-cat-icon@example.com", device_id="d-web", client_type="web"
        )
        hdr = {"Authorization": f"Bearer {token}", "X-Device-ID": "d-web"}
        ledger_id = _create_ledger(client, token)

        # 1. 新建时不传 icon → SyncChange 与 projection 均补齐 byName 默认图标
        r1 = client.post(
            f"/api/v1/write/ledgers/{ledger_id}/categories",
            headers=hdr,
            json={"base_change_id": 0, "name": "医疗", "kind": "expense", "level": 1},
        )
        assert r1.status_code == 200, r1.text
        med_id = r1.json()["entity_id"]

        # 2. 新建 custom 图标且 icon=None → 保持 icon=None 不被覆盖
        r2 = client.post(
            f"/api/v1/write/ledgers/{ledger_id}/categories",
            headers=hdr,
            json={
                "base_change_id": 0,
                "name": "自定义",
                "kind": "expense",
                "level": 1,
                "icon": None,
                "icon_type": "custom",
                "icon_cloud_file_id": "file-1",
            },
        )
        assert r2.status_code == 200, r2.text
        custom_id = r2.json()["entity_id"]

        with session_maker() as db:
            med_proj = db.scalar(
                select(UserCategoryProjection).where(UserCategoryProjection.sync_id == med_id)
            )
            med_change = db.scalar(
                select(SyncChange)
                .where(
                    SyncChange.entity_type == "category",
                    SyncChange.entity_sync_id == med_id,
                )
                .order_by(SyncChange.change_id.desc())
            )
            assert med_proj is not None and med_proj.icon == "medical_services"
            assert med_change is not None and med_change.payload_json["icon"] == "medical_services"

            custom_proj = db.scalar(
                select(UserCategoryProjection).where(UserCategoryProjection.sync_id == custom_id)
            )
            custom_change = db.scalar(
                select(SyncChange)
                .where(
                    SyncChange.entity_type == "category",
                    SyncChange.entity_sync_id == custom_id,
                )
                .order_by(SyncChange.change_id.desc())
            )
            assert custom_proj is not None and custom_proj.icon is None
            assert custom_change is not None and custom_change.payload_json["icon"] is None

        # 3. 改显式图标后改名，不应覆盖用户显式图标
        assert client.patch(
            f"/api/v1/write/ledgers/{ledger_id}/categories/{med_id}",
            headers=hdr,
            json={"base_change_id": 0, "icon": "local_hospital"},
        ).status_code == 200
        assert client.patch(
            f"/api/v1/write/ledgers/{ledger_id}/categories/{med_id}",
            headers=hdr,
            json={"base_change_id": 0, "name": "体检"},
        ).status_code == 200

        # 4. custom 切回 material 且不带 icon → 自动补齐默认图标
        assert client.patch(
            f"/api/v1/write/ledgers/{ledger_id}/categories/{custom_id}",
            headers=hdr,
            json={"base_change_id": 0, "icon_type": "material", "icon": None},
        ).status_code == 200

        with session_maker() as db:
            med_proj = db.scalar(
                select(UserCategoryProjection).where(UserCategoryProjection.sync_id == med_id)
            )
            assert med_proj is not None and med_proj.icon == "local_hospital"

            custom_proj = db.scalar(
                select(UserCategoryProjection).where(UserCategoryProjection.sync_id == custom_id)
            )
            custom_change = db.scalar(
                select(SyncChange)
                .where(
                    SyncChange.entity_type == "category",
                    SyncChange.entity_sync_id == custom_id,
                )
                .order_by(SyncChange.change_id.desc())
            )
            assert custom_proj is not None and custom_proj.icon == "circle"
            assert custom_change is not None and custom_change.payload_json["icon"] == "circle"
    finally:
        app.dependency_overrides.clear()


def test_sync_push_backfills_material_icon_in_event_log_and_preserves_partial_and_custom() -> None:
    client, session_maker = _make_client()
    try:
        old_tok = _register_and_login(client, "push-icon@example.com", device_id="old-phone")
        new_tok = _register_and_login(client, "push-icon@example.com", device_id="new-phone")

        # 1. push 空 icon 的 Material 分类 → SyncChange、projection 与 pull 响应均带默认图标
        _push_category(
            client, old_tok, "old-phone", "cat-med",
            {"name": "医疗", "kind": "expense", "level": 1, "iconType": "material", "icon": None},
        )
        pull_res = client.get(
            "/api/v1/sync/pull",
            headers={"Authorization": f"Bearer {new_tok}"},
            params={"device_id": "new-phone", "since": 0},
        )
        assert pull_res.status_code == 200, pull_res.text
        pulled = [c for c in pull_res.json()["changes"] if c["entity_sync_id"] == "cat-med"]
        assert len(pulled) == 1
        assert pulled[0]["payload"]["icon"] == "medical_services"

        # 2. 设置显式图标后做局部更新（不带 icon 键）→ 保留既有显式图标，不回退到 byName
        _push_category(
            client, new_tok, "new-phone", "cat-med",
            {"name": "医疗", "kind": "expense", "level": 1, "icon": "local_hospital"},
        )
        _push_category(
            client, new_tok, "new-phone", "cat-med",
            {"name": "医疗健康"},
        )

        # 3. push custom / community 空 icon → 均保持 None 不被填上 Material 图标
        _push_category(
            client, new_tok, "new-phone", "cat-custom",
            {
                "name": "医疗自定义",
                "kind": "expense",
                "level": 1,
                "iconType": "custom",
                "icon": None,
                "iconCloudFileId": "cf-1",
            },
        )
        _push_category(
            client, new_tok, "new-phone", "cat-community",
            {
                "name": "医院社区",
                "kind": "expense",
                "level": 1,
                "iconType": "community",
                "icon": None,
            },
        )

        with session_maker() as db:
            med_proj = db.scalar(
                select(UserCategoryProjection).where(UserCategoryProjection.sync_id == "cat-med")
            )
            assert med_proj is not None and med_proj.icon == "local_hospital"
            med_latest_change = db.scalar(
                select(SyncChange)
                .where(
                    SyncChange.entity_type == "category",
                    SyncChange.entity_sync_id == "cat-med",
                )
                .order_by(SyncChange.change_id.desc())
            )
            assert med_latest_change is not None
            assert "icon" not in med_latest_change.payload_json

            for sid in ("cat-custom", "cat-community"):
                proj = db.scalar(
                    select(UserCategoryProjection).where(UserCategoryProjection.sync_id == sid)
                )
                chg = db.scalar(
                    select(SyncChange)
                    .where(
                        SyncChange.entity_type == "category",
                        SyncChange.entity_sync_id == sid,
                    )
                    .order_by(SyncChange.change_id.desc())
                )
                assert proj is not None and proj.icon is None
                assert chg is not None and chg.payload_json["icon"] is None
    finally:
        app.dependency_overrides.clear()


def test_mcp_create_category_without_icon_fills_default_material_icon(monkeypatch) -> None:
    client, session_maker = _make_client()
    app.dependency_overrides[write_shared._WRITE_SCOPE_DEP] = require_any_scopes(
        SCOPE_WEB_WRITE, SCOPE_APP_WRITE
    )
    monkeypatch.setattr(mcp_read_tools, "SessionLocal", session_maker)
    monkeypatch.setattr(mcp_write_tools, "SessionLocal", session_maker)
    try:
        token = _register_and_login(
            client, "mcp-cat-icon@example.com", device_id="d-web", client_type="web"
        )
        ledger_id = _create_ledger(client, token, "MCP")
        with session_maker() as db:
            user = db.scalar(select(User).where(User.email == "mcp-cat-icon@example.com"))
            assert user is not None
            db.expunge(user)

        created = asyncio.run(
            mcp_write_tools.create_category(
                user, name="餐饮", kind="expense", ledger_id=ledger_id
            )
        )
        cat_id = created["sync_id"]

        with session_maker() as db:
            proj = db.scalar(
                select(UserCategoryProjection).where(UserCategoryProjection.sync_id == cat_id)
            )
            chg = db.scalar(
                select(SyncChange)
                .where(
                    SyncChange.entity_type == "category",
                    SyncChange.entity_sync_id == cat_id,
                )
                .order_by(SyncChange.change_id.desc())
            )
            assert proj is not None and proj.icon == "restaurant"
            assert chg is not None and chg.payload_json["icon"] == "restaurant"
    finally:
        app.dependency_overrides.clear()


def test_apply_and_rebuild_preserve_custom_icon_and_backfill_material_icon() -> None:
    client, session_maker = _make_client()
    try:
        token = _register_and_login(
            client, "apply-icon@example.com", device_id="d-web", client_type="web"
        )
        ledger_ext_id = _create_ledger(client, token, "Rebuild")
        with session_maker() as db:
            user = db.scalar(select(User).where(User.email == "apply-icon@example.com"))
            ledger = db.scalar(select(Ledger).where(Ledger.external_id == ledger_ext_id))
            assert user is not None and ledger is not None

            custom_change = SyncChange(
                user_id=user.id,
                ledger_id=None,
                scope="user",
                entity_type="category",
                entity_sync_id="apply-custom",
                action="upsert",
                payload_json={
                    "syncId": "apply-custom",
                    "name": "医院",
                    "kind": "expense",
                    "level": 1,
                    "iconType": "custom",
                    "icon": None,
                },
                updated_at=datetime.now(timezone.utc),
            )
            db.add(custom_change)
            db.flush()
            apply_user_change_to_projection(db, user_id=user.id, change=custom_change)

            rebuild_from_snapshot(
                db,
                ledger_id=ledger.id,
                user_id=user.id,
                source_change_id=custom_change.change_id,
                snapshot={
                    "categories": [
                        {
                            "syncId": "rebuild-mat",
                            "name": "医院",
                            "kind": "expense",
                            "level": 1,
                            "icon": None,
                        },
                        {
                            "syncId": "rebuild-custom",
                            "name": "医院自定义",
                            "kind": "expense",
                            "level": 1,
                            "iconType": "custom",
                            "icon": None,
                        },
                    ]
                },
            )
            db.commit()

            assert db.get(UserCategoryProjection, (user.id, "apply-custom")).icon is None
            assert db.get(UserCategoryProjection, (user.id, "rebuild-mat")).icon == "medical_services"
            assert db.get(UserCategoryProjection, (user.id, "rebuild-custom")).icon is None
    finally:
        app.dependency_overrides.clear()


def test_csv_import_created_categories_fill_default_material_icon() -> None:
    client, session_maker = _make_client()
    try:
        token = _register_and_login(
            client, "import-cat-icon@example.com", device_id="d-web", client_type="web"
        )
        hdr = {"Authorization": f"Bearer {token}"}
        ledger_id = _create_ledger(client, token, "Import")
        csv_body = (
            "类型,金额,时间,分类,账户,备注\n"
            "支出,35.00,2026-05-01 12:30,餐饮,微信,午饭\n"
            "收入,8000.00,2026-05-05 18:00,工资,招商银行,发薪\n"
        )
        up = client.post(
            "/api/v1/import/upload",
            files={"file": ("cats.csv", csv_body.encode("utf-8"), "text/csv")},
            data={"target_ledger_id": ledger_id},
            headers=hdr,
        )
        assert up.status_code == 200, up.text
        import_token = up.json()["import_token"]

        with client.stream(
            "POST",
            f"/api/v1/import/{import_token}/execute",
            headers=hdr,
        ) as resp:
            assert resp.status_code == 200, resp.read()
            payload = resp.read().decode("utf-8")
            assert "event: complete" in payload, payload

        with session_maker() as db:
            projs = {
                row.name: row.icon
                for row in db.scalars(select(UserCategoryProjection)).all()
            }
            assert projs["餐饮"] == "restaurant"
            assert projs["工资"] == "attach_money"

            changes = {
                c.payload_json["name"]: c.payload_json["icon"]
                for c in db.scalars(
                    select(SyncChange).where(
                        SyncChange.entity_type == "category",
                        SyncChange.action == "upsert",
                    )
                ).all()
            }
            assert changes["餐饮"] == "restaurant"
            assert changes["工资"] == "attach_money"
    finally:
        app.dependency_overrides.clear()

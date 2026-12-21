"""issue #126 回归：同步推送分类 upsert 的完整性校验。

此前 /sync/push 与 sync apply 两侧都不做分类完整性校验：空名称分类、无父级 /
父级不存在 / 父级 kind 不匹配的二级分类都会被照单全收并污染
user_category_projection。修复后：

- 空名称（缺失 / 空串 / 纯空白）→ push 拒绝，reason=invalid_category_name；
- 二级分类（level=2）必须有合法父级（同 kind、level=1 的一级分类）→
  否则拒绝，reason=invalid_category_parent；
- 合法二级分类正常写入，且 parentName 以服务端父分类真实名称规范化；
- 只带部分字段的局部更新（如只改 name）依赖 merge 继承现有父级，不被误拒；
- apply 层兜底：非法分类变更直接跳过、不落投影。
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app
from src.models import SyncChange, User, UserCategoryProjection
from src.sync_applier import apply_user_change_to_projection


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
        json={"email": email, "password": "Pa$$word1!"},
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


def _push(
    client,
    hdr,
    ledger_id,
    entity_type,
    sync_id,
    payload,
    *,
    action="upsert",
    operation_id=None,
    updated_at=None,
):
    body = {
        "ledger_id": ledger_id,
        "entity_type": entity_type,
        "entity_sync_id": sync_id,
        "action": action,
        "updated_at": updated_at or _iso(),
        "payload": payload,
    }
    if operation_id is not None:
        body["operation_id"] = operation_id
    r = client.post(
        "/api/v1/sync/push",
        headers=hdr,
        json={"device_id": "d-app", "changes": [body], "return_results": True},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _category_row(Session, sync_id: str):
    with Session() as db:
        return db.scalar(
            select(UserCategoryProjection).where(
                UserCategoryProjection.sync_id == sync_id
            )
        )


def test_push_rejects_empty_category_name():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-empty@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        cases = [
            ("cat_empty", {"syncId": "cat_empty", "name": "", "kind": "expense", "level": 1}),
            ("cat_blank", {"syncId": "cat_blank", "name": "   ", "kind": "expense", "level": 1}),
            ("cat_no_name", {"syncId": "cat_no_name", "kind": "expense", "level": 1}),
        ]
        for sync_id, payload in cases:
            res = _push(client, hdr, "lg1", "category", sync_id, payload)
            assert res["accepted"] == 0, res
            assert res["rejected"] == 1, res
            assert res["results"][0]["status"] == "rejected"
            assert res["results"][0]["reason"] == "invalid_category_name"
            assert _category_row(Session, sync_id) is None
    finally:
        app.dependency_overrides.clear()


def test_push_rejects_level2_without_parent():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-orphan@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        res = _push(
            client, hdr, "lg1", "category", "cat_orphan",
            {"syncId": "cat_orphan", "name": "外卖", "kind": "expense", "level": 2},
        )
        assert res["accepted"] == 0, res
        assert res["rejected"] == 1, res
        assert res["results"][0]["reason"] == "invalid_category_parent"
        assert _category_row(Session, "cat_orphan") is None
    finally:
        app.dependency_overrides.clear()


def test_push_rejects_level2_with_unknown_parent():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-badparent@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        res = _push(
            client, hdr, "lg1", "category", "cat_bad",
            {
                "syncId": "cat_bad", "name": "外卖", "kind": "expense", "level": 2,
                "parentSyncId": "cat_missing", "parentName": "不存在的父级",
            },
        )
        assert res["accepted"] == 0, res
        assert res["rejected"] == 1, res
        assert res["results"][0]["reason"] == "invalid_category_parent"
        assert _category_row(Session, "cat_bad") is None
    finally:
        app.dependency_overrides.clear()


def test_push_rejects_level2_with_wrong_kind_parent():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-kind@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        parent = _push(
            client, hdr, "lg1", "category", "cat_income_parent",
            {"syncId": "cat_income_parent", "name": "收入父级", "kind": "income", "level": 1},
        )
        assert parent["accepted"] == 1, parent
        res = _push(
            client, hdr, "lg1", "category", "cat_wrong_kind",
            {
                "syncId": "cat_wrong_kind", "name": "外卖", "kind": "expense", "level": 2,
                "parentSyncId": "cat_income_parent", "parentName": "收入父级",
            },
        )
        assert res["accepted"] == 0, res
        assert res["rejected"] == 1, res
        assert res["results"][0]["reason"] == "invalid_category_parent"
        assert _category_row(Session, "cat_wrong_kind") is None
    finally:
        app.dependency_overrides.clear()


def test_push_rejects_level2_parent_pointing_to_level2():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-nested@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        assert _push(
            client, hdr, "lg1", "category", "cat_food",
            {"syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 1},
        )["accepted"] == 1
        assert _push(
            client, hdr, "lg1", "category", "cat_delivery",
            {
                "syncId": "cat_delivery", "name": "外卖", "kind": "expense", "level": 2,
                "parentSyncId": "cat_food", "parentName": "餐饮",
            },
        )["accepted"] == 1
        res = _push(
            client, hdr, "lg1", "category", "cat_nested",
            {
                "syncId": "cat_nested", "name": "夜宵", "kind": "expense", "level": 2,
                "parentSyncId": "cat_delivery", "parentName": "外卖",
            },
        )
        assert res["accepted"] == 0, res
        assert res["rejected"] == 1, res
        assert res["results"][0]["reason"] == "invalid_category_parent"
        assert _category_row(Session, "cat_nested") is None
    finally:
        app.dependency_overrides.clear()


def test_push_accepts_valid_level2_and_canonicalizes_parent_name():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-ok@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        assert _push(
            client, hdr, "lg1", "category", "cat_food",
            {"syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 1},
        )["accepted"] == 1
        res = _push(
            client, hdr, "lg1", "category", "cat_delivery",
            {
                "syncId": "cat_delivery", "name": "外卖", "kind": "expense", "level": 2,
                "parentSyncId": "cat_food", "parentName": "写错的父级名",
            },
        )
        assert res["accepted"] == 1, res
        assert res["rejected"] == 0, res
        row = _category_row(Session, "cat_delivery")
        assert row is not None
        assert row.parent_sync_id == "cat_food"
        # 以服务端父分类真实名称规范化 parentName
        assert row.parent_name == "餐饮"
        with Session() as db:
            chg = db.scalar(
                select(SyncChange)
                .where(
                    SyncChange.entity_type == "category",
                    SyncChange.entity_sync_id == "cat_delivery",
                )
                .order_by(SyncChange.change_id.desc())
            )
            assert chg is not None
            assert chg.payload_json["parentSyncId"] == "cat_food"
            assert chg.payload_json["parentName"] == "餐饮"
    finally:
        app.dependency_overrides.clear()


def test_push_accepts_level2_with_parent_name_only():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-byname@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        assert _push(
            client, hdr, "lg1", "category", "cat_food",
            {"syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 1},
        )["accepted"] == 1
        res = _push(
            client, hdr, "lg1", "category", "cat_coffee",
            {"syncId": "cat_coffee", "name": "咖啡", "kind": "expense", "level": 2, "parentName": "餐饮"},
        )
        assert res["accepted"] == 1, res
        row = _category_row(Session, "cat_coffee")
        assert row is not None
        assert row.parent_sync_id == "cat_food"
        assert row.parent_name == "餐饮"
    finally:
        app.dependency_overrides.clear()


def test_push_partial_update_of_existing_child_still_accepted():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-partial@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        assert _push(
            client, hdr, "lg1", "category", "cat_food",
            {"syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 1},
        )["accepted"] == 1
        assert _push(
            client, hdr, "lg1", "category", "cat_delivery",
            {
                "syncId": "cat_delivery", "name": "外卖", "kind": "expense", "level": 2,
                "parentSyncId": "cat_food", "parentName": "餐饮",
            },
        )["accepted"] == 1
        # 局部更新：只带 name，靠 merge 继承现有 kind/level/parent 字段 → 不应被误拒
        res = _push(
            client, hdr, "lg1", "category", "cat_delivery",
            {"syncId": "cat_delivery", "name": "外卖2"},
        )
        assert res["accepted"] == 1, res
        row = _category_row(Session, "cat_delivery")
        assert row is not None
        assert row.name == "外卖2"
        assert row.level == 2
        assert row.parent_sync_id == "cat_food"
        assert row.parent_name == "餐饮"
    finally:
        app.dependency_overrides.clear()


def test_apply_layer_skips_invalid_category_change():
    """apply 层兜底：即便绕过 push 校验（如直接 materialize），非法分类也不落投影。"""
    client, Session = _make_client()
    try:
        _register_and_token(client, "cat-apply@t.com", device_id="d-app", client_type="app")
        with Session() as db:
            user = db.scalar(select(User).where(User.email == "cat-apply@t.com"))
            assert user is not None
            change = SyncChange(
                user_id=user.id,
                ledger_id=None,
                scope="user",
                entity_type="category",
                entity_sync_id="bad_cat",
                action="upsert",
                payload_json={"syncId": "bad_cat", "name": "", "kind": "expense", "level": 1},
                updated_at=datetime.now(timezone.utc),
            )
            db.add(change)
            db.flush()
            apply_user_change_to_projection(db, user_id=user.id, change=change)
            db.commit()
            row = db.scalar(
                select(UserCategoryProjection).where(
                    UserCategoryProjection.sync_id == "bad_cat"
                )
            )
            assert row is None
    finally:
        app.dependency_overrides.clear()


def test_push_rejects_self_parent_category():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-self@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        assert _push(
            client, hdr, "lg1", "category", "cat_food",
            {"syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 1},
        )["accepted"] == 1
        res = _push(
            client, hdr, "lg1", "category", "cat_food",
            {
                "syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 2,
                "parentSyncId": "cat_food",
            },
        )
        assert res["accepted"] == 0, res
        assert res["rejected"] == 1, res
        assert res["results"][0]["reason"] == "invalid_category_parent"
        row = _category_row(Session, "cat_food")
        assert row is not None and row.level == 1 and row.parent_sync_id is None
    finally:
        app.dependency_overrides.clear()


def test_push_rejects_demoting_or_retyping_parent_with_children():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-haschild@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        assert _push(
            client, hdr, "lg1", "category", "cat_food",
            {"syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 1},
        )["accepted"] == 1
        assert _push(
            client, hdr, "lg1", "category", "cat_other",
            {"syncId": "cat_other", "name": "生活", "kind": "expense", "level": 1},
        )["accepted"] == 1
        assert _push(
            client, hdr, "lg1", "category", "cat_delivery",
            {
                "syncId": "cat_delivery", "name": "外卖", "kind": "expense", "level": 2,
                "parentSyncId": "cat_food",
            },
        )["accepted"] == 1

        demote = _push(
            client, hdr, "lg1", "category", "cat_food",
            {
                "syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 2,
                "parentSyncId": "cat_other",
            },
        )
        assert demote["accepted"] == 0 and demote["results"][0]["reason"] == "invalid_category_parent"

        retype = _push(
            client, hdr, "lg1", "category", "cat_food",
            {"syncId": "cat_food", "name": "餐饮", "kind": "income", "level": 1},
        )
        assert retype["accepted"] == 0 and retype["results"][0]["reason"] == "invalid_category_parent"

        row = _category_row(Session, "cat_food")
        assert row is not None and row.level == 1 and row.kind == "expense"
    finally:
        app.dependency_overrides.clear()


def test_push_rejects_invalid_level_kind_and_level1_with_parent():
    client, Session = _make_client()
    try:
        tok = _register_and_token(client, "cat-bounds@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        cases = [
            ("cat_lvl3", {"syncId": "cat_lvl3", "name": "三级", "kind": "expense", "level": 3}, "invalid_category_level"),
            ("cat_lvl_bool", {"syncId": "cat_lvl_bool", "name": "布尔", "kind": "expense", "level": True}, "invalid_category_level"),
            ("cat_bad_kind", {"syncId": "cat_bad_kind", "name": "坏类型", "kind": "bogus", "level": 1}, "invalid_category_kind"),
            (
                "cat_lvl1_parent",
                {"syncId": "cat_lvl1_parent", "name": "一级带父", "kind": "expense", "level": 1, "parentSyncId": "missing"},
                "invalid_category_parent",
            ),
        ]
        for sync_id, payload, expected_reason in cases:
            res = _push(client, hdr, "lg1", "category", sync_id, payload)
            assert res["accepted"] == 0, res
            assert res["results"][0]["reason"] == expected_reason, res
            assert _category_row(Session, sync_id) is None
    finally:
        app.dependency_overrides.clear()


def test_push_deleted_category_partial_update_still_returns_entity_deleted_conflict():
    client, _ = _make_client()
    try:
        tok = _register_and_token(client, "cat-del-conflict@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        assert _push(
            client, hdr, "lg1", "category", "cat_del",
            {"syncId": "cat_del", "name": "餐饮", "kind": "expense", "level": 1},
        )["accepted"] == 1
        assert _push(
            client, hdr, "lg1", "category", "cat_del",
            {}, action="delete",
        )["accepted"] == 1

        # 已删分类的局部更新（无 name）必须走 entity_deleted 冲突并带 winner，
        # 不能被提前拦截成 invalid_category_name。
        res = _push(
            client, hdr, "lg1", "category", "cat_del",
            {"syncId": "cat_del", "icon": "restaurant"},
        )
        assert res["accepted"] == 0, res
        assert res["conflict_count"] == 1, res
        assert res["results"][0]["status"] == "conflict", res
        assert res["results"][0]["reason"] == "entity_deleted", res
        assert res["results"][0]["winner"] is not None, res
    finally:
        app.dependency_overrides.clear()


def test_push_operation_id_replay_succeeds_after_parent_deleted():
    client, _ = _make_client()
    try:
        tok = _register_and_token(client, "cat-op-replay@t.com", device_id="d-app", client_type="app")
        hdr = {"Authorization": f"Bearer {tok}"}
        assert _push(
            client, hdr, "lg1", "category", "cat_food",
            {"syncId": "cat_food", "name": "餐饮", "kind": "expense", "level": 1},
        )["accepted"] == 1
        first = _push(
            client, hdr, "lg1", "category", "cat_delivery",
            {
                "syncId": "cat_delivery", "name": "外卖", "kind": "expense", "level": 2,
                "parentSyncId": "cat_food",
            },
            operation_id="op-create-child-1",
        )
        assert first["accepted"] == 1, first
        first_change_id = first["results"][0]["change_id"]

        # 父分类随后被删；客户端超时重放原 operation_id 仍必须返回原 accepted 回执
        assert _push(client, hdr, "lg1", "category", "cat_food", {}, action="delete")["accepted"] == 1
        replay = _push(
            client, hdr, "lg1", "category", "cat_delivery",
            {
                "syncId": "cat_delivery", "name": "外卖", "kind": "expense", "level": 2,
                "parentSyncId": "cat_food",
            },
            operation_id="op-create-child-1",
        )
        assert replay["accepted"] == 1, replay
        assert replay["rejected"] == 0, replay
        assert replay["results"][0]["status"] == "accepted", replay
        assert replay["results"][0]["change_id"] == first_change_id
    finally:
        app.dependency_overrides.clear()

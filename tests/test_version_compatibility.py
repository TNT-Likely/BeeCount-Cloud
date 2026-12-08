from __future__ import annotations

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src import version as version_mod
from src.database import Base, get_db
from src.main import app
from src.models import Device


def _make_client() -> tuple[TestClient, sessionmaker]:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    testing_session = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override_get_db():
        db = testing_session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app), testing_session


def _register_device(
    client: TestClient,
    email: str,
    *,
    platform: str = "ios",
    client_type: str = "app",
    app_version: str | None = "4.0.1+10",
) -> dict:
    payload: dict[str, object] = {
        "email": email,
        "password": "password123",
        "client_type": client_type,
        "device_name": f"{email}-device",
        "platform": platform,
    }
    if app_version is not None:
        payload["app_version"] = app_version
    res = client.post("/api/v1/auth/register", json=payload)
    assert res.status_code == 200, res.text
    return res.json()


def test_parse_semver_and_comparison() -> None:
    assert version_mod.parse_semver("4.1.0") == (4, 1, 0)
    assert version_mod.parse_semver("v4.1.0+123") == (4, 1, 0)
    assert version_mod.parse_semver("4.1.0 (123)") == (4, 1, 0)
    assert version_mod.parse_semver("4.1.0-beta.2") == (4, 1, 0)
    assert version_mod.parse_semver("web-1.11.0") is None
    assert version_mod.parse_semver("") is None
    assert version_mod.parse_semver(None) is None

    assert version_mod.is_version_below("3.9.9", "4.0.0") is True
    assert version_mod.is_version_below("0.0.1", "4.0.0") is False
    assert version_mod.is_version_below("4.0.0+1", "4.0.0") is False
    assert version_mod.is_version_below("4.1.0", "4.0.0") is False
    assert version_mod.is_version_below("web-1.0.0", "4.0.0") is False


# 构建期 manifest 的三字段(Dockerfile 烘焙 /app/version_manifest.json 的内容)
_FULL_MANIFEST = {
    "version": "1.11.0",
    "min_app_version": "4.0.0",
    "recommended_app_version": "4.1.0",
}


def test_compute_versions_prefers_manifest_over_pinned_old_env() -> None:
    """issue #152 的 guoxianru 场景:厂商编排把 env 钉在旧版本,镜像内
    manifest 是新的 → manifest 必须逐字段胜出,env 完全不参与上报。"""
    result = version_mod.compute_versions(
        environ={
            "APP_VERSION": "1.7.0",
            "MIN_APP_VERSION": "3.9.0",
            "RECOMMENDED_APP_VERSION": "4.0.0",
        },
        manifest=dict(_FULL_MANIFEST),
    )
    assert result == {
        "version": "1.11.0",
        "min_app_version": "4.0.0",
        "recommended_app_version": "4.1.0",
    }


def test_compute_versions_without_manifest_falls_back_to_env() -> None:
    """本地源码运行(无 manifest)→ 保持 env 优先级,行为与修前一致。"""
    result = version_mod.compute_versions(
        environ={
            "APP_VERSION": "1.7.0",
            "MIN_APP_VERSION": "3.9.0",
            "RECOMMENDED_APP_VERSION": "4.0.0",
        },
        manifest={},
    )
    assert result == {
        "version": "1.7.0",
        "min_app_version": "3.9.0",
        "recommended_app_version": "4.0.0",
    }


def test_compute_versions_invalid_manifest_field_falls_through_per_field() -> None:
    """manifest 某字段非法("dev" / 带前缀夹带 / 空串)只穿透该字段,
    其余字段仍走 manifest;穿透后的字段再按 env → default。"""
    result = version_mod.compute_versions(
        environ={"APP_VERSION": "1.7.0", "MIN_APP_VERSION": "3.9.0"},
        manifest={
            "version": "dev",
            "min_app_version": "web-1.11.0",
            "recommended_app_version": "",
        },
    )
    assert result == {
        "version": "1.7.0",
        "min_app_version": "3.9.0",
        "recommended_app_version": "4.1.0",
    }


def test_compute_versions_partial_manifest_merges_per_field() -> None:
    """manifest 只含部分字段 → 缺的字段逐项穿透,已有的字段仍胜出。"""
    result = version_mod.compute_versions(
        environ={"APP_VERSION": "1.7.0"},
        manifest={"version": "1.11.0"},
    )
    assert result == {
        "version": "1.11.0",
        "min_app_version": "4.0.0",
        "recommended_app_version": "4.1.0",
    }


def test_compute_versions_no_manifest_no_env_uses_defaults() -> None:
    result = version_mod.compute_versions(environ={}, manifest={})
    assert result == {
        "version": "1.0.0",
        "min_app_version": "4.0.0",
        "recommended_app_version": "4.1.0",
    }


def test_compute_versions_tolerates_whitespace_in_manifest_fields() -> None:
    result = version_mod.compute_versions(
        environ={},
        manifest={"version": " 1.11.0 ", "min_app_version": "4.0.0\n"},
    )
    assert result["version"] == "1.11.0"
    assert result["min_app_version"] == "4.0.0"


def test_load_version_manifest_rejects_malformed_files(tmp_path, monkeypatch) -> None:
    """缺失 / JSON 非法 / 顶层不是 object / 非 str 值 → None 或剔除该键。"""

    def _point_at(name: str) -> None:
        monkeypatch.setattr(version_mod, "VERSION_MANIFEST_PATH", str(tmp_path / name))

    _point_at("missing.json")
    assert version_mod._load_version_manifest() is None

    _point_at("broken.json")
    (tmp_path / "broken.json").write_text("{not json", encoding="utf-8")
    assert version_mod._load_version_manifest() is None

    _point_at("array.json")
    (tmp_path / "array.json").write_text('["1.11.0"]', encoding="utf-8")
    assert version_mod._load_version_manifest() is None

    _point_at("nonstr.json")
    (tmp_path / "nonstr.json").write_text('{"version": 111}', encoding="utf-8")
    assert version_mod._load_version_manifest() == {}

    _point_at("valid.json")
    (tmp_path / "valid.json").write_text(
        '{"version": "1.11.0", "min_app_version": "4.0.0"}', encoding="utf-8"
    )
    assert version_mod._load_version_manifest() == {
        "version": "1.11.0",
        "min_app_version": "4.0.0",
    }


def test_public_version_reports_manifest_over_pinned_old_env(monkeypatch) -> None:
    """端点级回归:issue #152 guoxianru 场景。

    同一容器:env APP_VERSION=1.7.0 钉旧(厂商编排),镜像内 manifest 已是
    1.11.0 → /api/v1/version 必须报 1.11.0(修前行为:报 1.7.0,App 被旧
    版本拦同步)。前半段同时固定"env 钉旧 + 无 manifest → 报 1.7.0"的
    旧链路语义,后半段模拟镜像内 manifest 恒存在后的新行为。
    """
    client, _ = _make_client()
    try:
        # 修前链路:env 钉旧、无 manifest → 上报旧版本
        monkeypatch.setenv("APP_VERSION", "1.7.0")
        monkeypatch.setenv("MIN_APP_VERSION", "4.0.0")
        monkeypatch.setenv("RECOMMENDED_APP_VERSION", "4.1.0")
        version_mod._reassign_versions()
        before = client.get("/api/v1/version")
        assert before.status_code == 200
        assert before.json()["version"] == "1.7.0"

        # 修后:镜像内 manifest 恒存在(env 依旧钉着 1.7.0)→ manifest 胜出
        monkeypatch.setattr(
            version_mod, "_load_version_manifest", lambda: dict(_FULL_MANIFEST)
        )
        version_mod._reassign_versions()
        try:
            after = client.get("/api/v1/version")
            assert after.status_code == 200
            body = after.json()
            assert body["version"] == "1.11.0"
            assert body["min_app_version"] == "4.0.0"
            assert body["recommended_app_version"] == "4.1.0"
        finally:
            monkeypatch.undo()
            version_mod._reassign_versions()
    finally:
        app.dependency_overrides.clear()


def test_public_version_exposes_app_compatibility_policy(monkeypatch) -> None:
    client, _ = _make_client()
    try:
        monkeypatch.setattr(version_mod, "__version__", "1.11.0")
        monkeypatch.setattr(version_mod, "MIN_APP_VERSION", "4.0.0")
        monkeypatch.setattr(version_mod, "RECOMMENDED_APP_VERSION", "4.1.0")
        res = client.get("/api/v1/version")
        assert res.status_code == 200
        body = res.json()
        assert body["version"] == "1.11.0"
        assert body["min_app_version"] == "4.0.0"
        assert body["recommended_app_version"] == "4.1.0"
        assert "recurring_rules_v1" in body["capabilities"]
    finally:
        app.dependency_overrides.clear()


def test_sync_refreshes_device_app_version_from_header() -> None:
    client, testing_session = _make_client()
    try:
        auth = _register_device(client, "upgrade@example.com", app_version="4.0.1")
        token = auth["access_token"]
        device_id = auth["device_id"]

        res = client.get(
            "/api/v1/sync/pull",
            params={"since": 0, "device_id": device_id},
            headers={
                "Authorization": f"Bearer {token}",
                "X-BeeCount-App-Version": "4.1.0+410",
            },
        )
        assert res.status_code == 200, res.text

        db = testing_session()
        try:
            device = db.scalar(select(Device).where(Device.id == device_id))
            assert device is not None
            assert device.app_version == "4.1.0+410"
        finally:
            db.close()

        push_res = client.post(
            "/api/v1/sync/push",
            json={"device_id": device_id, "changes": []},
            headers={
                "Authorization": f"Bearer {token}",
                "X-BeeCount-App-Version": "4.1.1",
            },
        )
        assert push_res.status_code == 200, push_res.text

        db = testing_session()
        try:
            device = db.scalar(select(Device).where(Device.id == device_id))
            assert device is not None
            assert device.app_version == "4.1.1"
        finally:
            db.close()
    finally:
        app.dependency_overrides.clear()


def test_sync_rejects_app_below_min_version_with_426(monkeypatch) -> None:
    client, testing_session = _make_client()
    try:
        monkeypatch.setattr(version_mod, "__version__", "1.12.0")
        monkeypatch.setattr(version_mod, "MIN_APP_VERSION", "4.1.0")
        monkeypatch.setattr(version_mod, "RECOMMENDED_APP_VERSION", "4.2.0")

        old_mobile = _register_device(client, "old-app@example.com", app_version="4.0.1")
        token = old_mobile["access_token"]
        device_id = old_mobile["device_id"]

        # 1. Header below min -> 426 on push, pull, and full.
        push_res = client.post(
            "/api/v1/sync/push",
            json={"device_id": device_id, "changes": []},
            headers={
                "Authorization": f"Bearer {token}",
                "X-BeeCount-App-Version": "4.0.1",
            },
        )
        assert push_res.status_code == 426
        body = push_res.json()
        assert body["error"]["code"] == "APP_UPGRADE_REQUIRED"
        assert body["code"] == "app_upgrade_required"
        assert body["min_app_version"] == "4.1.0"
        assert body["recommended_app_version"] == "4.2.0"
        assert body["server_version"] == "1.12.0"
        assert body["client_app_version"] == "4.0.1"

        # 2. Even without header, stored mobile device.app_version below min -> 426.
        pull_res = client.get(
            "/api/v1/sync/pull",
            params={"since": 0, "device_id": device_id},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert pull_res.status_code == 426

        full_res = client.get(
            "/api/v1/sync/full",
            params={"ledger_id": "ledger-1"},
            headers={
                "Authorization": f"Bearer {token}",
                "X-BeeCount-App-Version": "4.0.1",
            },
        )
        assert full_res.status_code == 426

        # 3. Once the same device upgrades and sends >= min header, sync succeeds
        #    and Device.app_version is updated.
        upgraded = client.post(
            "/api/v1/sync/push",
            json={"device_id": device_id, "changes": []},
            headers={
                "Authorization": f"Bearer {token}",
                "X-BeeCount-App-Version": "4.1.0",
            },
        )
        assert upgraded.status_code == 200

        db = testing_session()
        try:
            device = db.scalar(select(Device).where(Device.id == device_id))
            assert device is not None
            assert device.app_version == "4.1.0"
        finally:
            db.close()

        # 4. Web sessions (platform=web) are never blocked by mobile min_app_version.
        web = _register_device(
            client,
            "web-user@example.com",
            platform="web",
            client_type="web",
            app_version="1.12.0",
        )
        web_pull = client.get(
            "/api/v1/sync/pull",
            params={"since": 0, "device_id": web["device_id"]},
            headers={"Authorization": f"Bearer {web['access_token']}"},
        )
        assert web_pull.status_code == 200
    finally:
        app.dependency_overrides.clear()

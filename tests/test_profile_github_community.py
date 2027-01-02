"""profile.github_community 跨端同步契约与安全脱敏测试：

1. Alembic 0030 → 0031 → 0030 → head 迁移、列属性与既有数据保留；
2. GET /profile/me 初始返回 github_community: None 且响应始终包含该键；
3. PATCH /profile/me 写入完整 {version, token, tokenInvalid, updatedAt, profile, prefs} 后可读回（含 App/Web 双端）；
4. 单独 PATCH appearance / display_name 不清除 github_community，且 PATCH appearance 保留服务端字段；
5. PATCH /profile/me 传 {"github_community": {}} 彻底清空为 None；
6. 安全脱敏：服务端日志（caplog）与 WS profile_change 广播 payload 均不包含明文 Token。
"""
from __future__ import annotations

import json
import logging
from pathlib import Path

import sqlalchemy as sa
from alembic import command as alembic_command
from alembic.config import Config as AlembicConfig
from alembic.script import ScriptDirectory
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.config import get_settings
from src.database import Base, get_db
from src.main import app
from src.models import User, UserProfile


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


def _login(client: TestClient, email: str, *, device_id: str = "d1", client_type: str = "app") -> str:
    client.post("/api/v1/auth/register", json={"email": email, "password": "Pa$$word1!"})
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


def _sample_github_community(token: str = "github_pat_secret_test_token_12345") -> dict:
    return {
        "version": 1,
        "token": token,
        "tokenInvalid": False,
        "updatedAt": "2026-12-29T12:00:00Z",
        "profile": {
            "login": "beecount-fan",
            "avatarUrl": "https://avatars.githubusercontent.com/u/12345?v=4",
            "starredRepos": ["TNT-Likely/BeeCount", "TNT-Likely/BeeCount-Cloud"],
            "contributions": {
                "prsMerged": 3,
                "issuesOpened": 5,
            },
            "badges": ["stargazer", "contributor"],
            "tier": "core_supporter",
        },
        "prefs": {
            "showOnProfile": True,
            "showBadgeInHeader": True,
            "highlightStyle": "gold",
        },
    }


def test_alembic_0031_github_community_upgrade_downgrade(monkeypatch, tmp_path):
    """验证 0030 → 0031 → 0030 → head 迁移链、nullable=True 与既有行保留。"""
    repo_root = Path(__file__).resolve().parent.parent
    db_path = tmp_path / "alembic_0031.db"
    db_url = f"sqlite:///{db_path}"

    monkeypatch.setattr(get_settings(), "database_url", db_url)
    cfg = AlembicConfig(str(repo_root / "alembic.ini"))
    cfg.config_file_name = None  # 避免 fileConfig(disable_existing_loggers=True) 影响同进程其它测试日志
    cfg.set_main_option("script_location", str(repo_root / "alembic"))
    cfg.set_main_option("sqlalchemy.url", db_url)

    script = ScriptDirectory.from_config(cfg)
    assert script.get_heads() == ["0032_tag_workflow"]
    assert script.get_revision("0032_tag_workflow").down_revision == "0031_github_community"
    rev_0031 = script.get_revision("0031_github_community")
    assert rev_0031 is not None
    assert rev_0031.down_revision == "0030_annual_reminders"

    # 1) 升到 0030，插入一条既有用户与 user_profiles 行
    alembic_command.upgrade(cfg, "0030_annual_reminders")
    engine = create_engine(db_url)
    try:
        cols_0030 = {c["name"] for c in sa.inspect(engine).get_columns("user_profiles")}
        assert "github_community_json" not in cols_0030

        with engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO users (id, email, password_hash, is_admin, is_enabled, totp_enabled, created_at) "
                    "VALUES ('u-gh', 'gh-mig@t.com', 'hash', 0, 1, 0, '2026-12-29 00:00:00')"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO user_profiles (user_id, display_name, avatar_version, ai_config_json, updated_at) "
                    "VALUES ('u-gh', '老用户', 1, '{\"strategy\":\"cloud_first\"}', '2026-12-29 00:00:00')"
                )
            )

        # 2) 升到 0031：列出现、nullable=True、既有行值为 NULL 且原列不受影响
        alembic_command.upgrade(cfg, "0031_github_community")
        cols_0031 = {c["name"]: c for c in sa.inspect(engine).get_columns("user_profiles")}
        assert "github_community_json" in cols_0031
        assert cols_0031["github_community_json"]["nullable"] is True

        with engine.connect() as conn:
            row = conn.execute(
                text(
                    "SELECT display_name, ai_config_json, github_community_json "
                    "FROM user_profiles WHERE user_id = 'u-gh'"
                )
            ).one()
            assert row[0] == "老用户"
            assert row[1] == '{"strategy":"cloud_first"}'
            assert row[2] is None

        # 3) 写入值后回滚到 0030：列被干净移除，原有数据保留
        with engine.begin() as conn:
            conn.execute(
                text(
                    "UPDATE user_profiles SET github_community_json = :payload "
                    "WHERE user_id = 'u-gh'"
                ),
                {"payload": '{"version":1}'},
            )
        alembic_command.downgrade(cfg, "0030_annual_reminders")
        cols_after_down = {c["name"] for c in sa.inspect(engine).get_columns("user_profiles")}
        assert "github_community_json" not in cols_after_down

        with engine.connect() as conn:
            row = conn.execute(
                text("SELECT display_name, ai_config_json FROM user_profiles WHERE user_id = 'u-gh'")
            ).one()
            assert row[0] == "老用户"
            assert row[1] == '{"strategy":"cloud_first"}'

        # 4) 再升回 head
        alembic_command.upgrade(cfg, "head")
        cols_head = {c["name"] for c in sa.inspect(engine).get_columns("user_profiles")}
        assert "github_community_json" in cols_head
    finally:
        engine.dispose()


def test_get_profile_me_initial_github_community_is_none():
    client, _ = _make_client()
    try:
        hdr = {"Authorization": f"Bearer {_login(client, 'gh-init@t.com')}"}
        r = client.get("/api/v1/profile/me", headers=hdr)
        assert r.status_code == 200, r.text
        body = r.json()
        assert "github_community" in body
        assert body["github_community"] is None
    finally:
        app.dependency_overrides.clear()


def test_patch_and_get_github_community_roundtrip_cross_client():
    client, _ = _make_client()
    try:
        app_hdr = {
            "Authorization": f"Bearer {_login(client, 'gh-rt@t.com', device_id='d-app', client_type='app')}"
        }
        web_hdr = {
            "Authorization": f"Bearer {_login(client, 'gh-rt@t.com', device_id='d-web', client_type='web')}"
        }
        payload = _sample_github_community()

        r_patch = client.patch(
            "/api/v1/profile/me",
            headers=app_hdr,
            json={"github_community": payload},
        )
        assert r_patch.status_code == 200, r_patch.text
        assert r_patch.json()["github_community"] == payload

        # App 与 Web 均能读回完整结构
        for hdr in (app_hdr, web_hdr):
            r_get = client.get("/api/v1/profile/me", headers=hdr)
            assert r_get.status_code == 200, r_get.text
            assert r_get.json()["github_community"] == payload

        # Web 端更新后 App 端可读回最新数据
        updated = {**payload, "tokenInvalid": True, "updatedAt": "2026-12-29T15:00:00Z"}
        r_web_patch = client.patch(
            "/api/v1/profile/me",
            headers=web_hdr,
            json={"github_community": updated},
        )
        assert r_web_patch.status_code == 200, r_web_patch.text
        assert r_web_patch.json()["github_community"] == updated
        assert client.get("/api/v1/profile/me", headers=app_hdr).json()["github_community"] == updated
    finally:
        app.dependency_overrides.clear()


def test_partial_patch_display_name_and_appearance_preserves_github_community_and_server_fields():
    client, _ = _make_client()
    try:
        hdr = {"Authorization": f"Bearer {_login(client, 'gh-keep@t.com')}"}
        gh_payload = _sample_github_community()

        # 先写入 github_community + appearance + recording_category_sort
        r_init = client.patch(
            "/api/v1/profile/me",
            headers=hdr,
            json={
                "display_name": "小蜜蜂",
                "appearance": {
                    "header_decoration_style": "minimal",
                    "compact_amount": True,
                },
                "recording_category_sort": "count",
                "github_community": gh_payload,
            },
        )
        assert r_init.status_code == 200, r_init.text

        # 1) 单独 PATCH display_name 不清除 github_community 与 appearance
        r_name = client.patch(
            "/api/v1/profile/me",
            headers=hdr,
            json={"display_name": "蜂蜜达人"},
        )
        assert r_name.status_code == 200, r_name.text
        body = r_name.json()
        assert body["display_name"] == "蜂蜜达人"
        assert body["github_community"] == gh_payload
        assert body["appearance"] == {
            "header_decoration_style": "minimal",
            "compact_amount": True,
            "recording_category_sort": "count",
        }

        # 2) 单独 PATCH appearance（不含 recording_category_sort）：
        #    不清除 github_community，且服务端保留原有的 recording_category_sort 字段
        r_app = client.patch(
            "/api/v1/profile/me",
            headers=hdr,
            json={
                "appearance": {
                    "header_decoration_style": "none",
                    "compact_amount": False,
                },
            },
        )
        assert r_app.status_code == 200, r_app.text
        body = r_app.json()
        assert body["display_name"] == "蜂蜜达人"
        assert body["github_community"] == gh_payload
        assert body["appearance"] == {
            "header_decoration_style": "none",
            "compact_amount": False,
            "recording_category_sort": "count",
        }

        # GET /profile/me 与 PATCH 响应一致
        r_get = client.get("/api/v1/profile/me", headers=hdr)
        assert r_get.status_code == 200, r_get.text
        assert r_get.json()["github_community"] == gh_payload
        assert r_get.json()["appearance"] == {
            "header_decoration_style": "none",
            "compact_amount": False,
            "recording_category_sort": "count",
        }
    finally:
        app.dependency_overrides.clear()


def test_patch_empty_dict_clears_github_community():
    client, TS = _make_client()
    try:
        hdr = {"Authorization": f"Bearer {_login(client, 'gh-clear@t.com')}"}
        gh_payload = _sample_github_community()

        client.patch(
            "/api/v1/profile/me",
            headers=hdr,
            json={"display_name": "保留昵称", "github_community": gh_payload},
        )

        r_clear = client.patch(
            "/api/v1/profile/me",
            headers=hdr,
            json={"github_community": {}},
        )
        assert r_clear.status_code == 200, r_clear.text
        body = r_clear.json()
        assert "github_community" in body
        assert body["github_community"] is None
        assert body["display_name"] == "保留昵称"

        r_get = client.get("/api/v1/profile/me", headers=hdr)
        assert r_get.status_code == 200, r_get.text
        assert "github_community" in r_get.json()
        assert r_get.json()["github_community"] is None

        with TS() as db:
            user = db.scalar(select(User).where(User.email == "gh-clear@t.com"))
            assert user is not None
            prof = db.scalar(select(UserProfile).where(UserProfile.user_id == user.id))
            assert prof is not None
            assert prof.github_community_json is None
    finally:
        app.dependency_overrides.clear()


def test_github_community_token_never_leaks_to_logs_or_ws_broadcast(caplog, monkeypatch):
    client, TS = _make_client()
    secret_token = "github_pat_secret_test_token_12345"
    captured_ws: list[tuple[str, dict]] = []
    orig_broadcast = app.state.ws_manager.broadcast_to_user

    # 防止先前测试执行 alembic fileConfig(disable_existing_loggers=True) 静音该 logger
    profile_logger = logging.getLogger("src.routers.profile")
    monkeypatch.setattr(profile_logger, "disabled", False)
    monkeypatch.setattr(profile_logger, "propagate", True)

    async def spy_broadcast(user_id: str, message: dict):
        captured_ws.append((user_id, message))

    app.state.ws_manager.broadcast_to_user = spy_broadcast
    try:
        hdr = {"Authorization": f"Bearer {_login(client, 'gh-sec@t.com')}"}
        payload = _sample_github_community(token=secret_token)

        with caplog.at_level(logging.DEBUG):
            r = client.patch(
                "/api/v1/profile/me",
                headers=hdr,
                json={"github_community": payload},
            )
        assert r.status_code == 200, r.text
        assert r.json()["github_community"]["token"] == secret_token

        # 1) 服务端日志不得包含明文 Token，只记录 github_community_len
        expected_len = len(json.dumps(payload, ensure_ascii=False, sort_keys=True))
        assert secret_token not in caplog.text
        assert f"github_community_len={expected_len}" in caplog.text

        # 2) WS 广播 payload 绝不含明文 Token 或 github_community 字典，仅发变更事件触发对端 refetch
        assert len(captured_ws) == 1
        ws_user_id, ws_msg = captured_ws[0]
        assert ws_user_id == r.json()["user_id"]
        assert ws_msg["type"] == "profile_change"
        assert "github_community" not in ws_msg
        assert ws_msg.get("github_community_updated") is True
        assert secret_token not in json.dumps(ws_msg, ensure_ascii=False)

        # 3) 跨用户隔离：其它登录用户无法读取该用户的 github_community
        other_hdr = {"Authorization": f"Bearer {_login(client, 'gh-other@t.com')}"}
        r_other = client.get("/api/v1/profile/me", headers=other_hdr)
        assert r_other.status_code == 200, r_other.text
        assert r_other.json()["github_community"] is None

        # 4) 即使数据库中 github_community_json 损坏，解析告警日志也不得泄漏 Token 明文
        caplog.clear()
        with TS() as db:
            prof = db.scalar(select(UserProfile).where(UserProfile.user_id == ws_user_id))
            assert prof is not None
            prof.github_community_json = f'{{"token":"{secret_token}"'  # 故意截断制造非法 JSON
            db.commit()

        with caplog.at_level(logging.DEBUG):
            r_broken = client.get("/api/v1/profile/me", headers=hdr)
        assert r_broken.status_code == 200, r_broken.text
        assert r_broken.json()["github_community"] is None
        assert secret_token not in caplog.text
        assert "profile github_community_json parse failed: len=" in caplog.text
    finally:
        app.state.ws_manager.broadcast_to_user = orig_broadcast
        app.dependency_overrides.clear()

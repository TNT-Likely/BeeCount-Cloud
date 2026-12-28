"""POST /api/v1/ai/discover-models 端到端单元测试。"""
from __future__ import annotations

import re
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app

_EXCLUDED_BRAND_RE = re.compile(
    r"open[\s_.\-]*ai|chat[\s_\-]?gpt|\bgpt-\d|whisper-1|openrouter|\bgemini\b|generativelanguage\.googleapis\.com",
    re.IGNORECASE,
)


def _make_client() -> TestClient:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override_get_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app)


def _register_and_login(client: TestClient, email: str) -> str:
    client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": "d-web",
            "client_type": "web",
            "device_name": "pytest-web",
            "platform": "test",
        },
    )
    r = client.post(
        "/api/v1/auth/login",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": "d-web",
            "client_type": "web",
            "device_name": "pytest-web",
            "platform": "test",
        },
    )
    return r.json()["access_token"]


@pytest.fixture(autouse=True)
def _reset_rate_limit():
    from src.routers.ai.discover_models import _RATE_WINDOWS

    _RATE_WINDOWS.clear()
    yield
    _RATE_WINDOWS.clear()


def test_discover_requires_auth():
    client = _make_client()
    try:
        r = client.post(
            "/api/v1/ai/discover-models",
            json={"baseUrl": "https://api.deepseek.com", "apiKey": "sk-x"},
        )
        assert r.status_code in (401, 403)
    finally:
        app.dependency_overrides.clear()


def test_discover_data_shape_filters_normalizes_and_parses_efforts():
    """验证 {data: [...]} 解析、去重、排序、状态/非聊天模型/合规过滤以及 effortLevels 元数据。"""
    upstream_payload = {
        "data": [
            {"id": "qwen-vl-plus", "display_name": "Qwen VL Plus"},
            {"id": "qwen-vl-plus", "display_name": "Duplicate should drop"},
            {
                "id": "qwen3-max",
                "display_name": "Qwen3 Max",
                "capabilities": ["text", "tools"],
                "supported_reasoning_efforts": ["low", "medium", "high", "max", "high"],
            },
            {"id": "FunAudioLLM/SenseVoiceSmall"},
            {"id": "deepseek-reasoner"},
            # 不可用状态应被过滤
            {"id": "old-model-1", "status": "offline"},
            {"id": "old-model-2", "status": "deprecated"},
            {"id": "old-model-3", "status": "disabled"},
            {"id": "old-model-4", "status": "inactive"},
            {"id": "old-model-5", "status": "unavailable"},
            # embedding / rerank / moderation / 生图 / TTS 应被过滤
            {"id": "BAAI/bge-m3"},
            {"id": "BAAI/bge-reranker-v2-m3"},
            {"id": "text-embedding-v3"},
            {"id": "omni-moderation-latest"},
            {"id": "cogview-3-plus"},
            {"id": "wanx-v1"},
            {"id": "black-forest-labs/FLUX.1-schnell"},
            {"id": "sdxl-turbo"},
            {"id": "stable-diffusion-3"},
            {"id": "qwen-tts"},
            # 受限品牌模型应被过滤
            {"id": "gpt-4o"},
            {"id": "openai/o3-mini"},
            {"id": "gemini-2.5-pro"},
            {"id": "whisper-1"},
            {"id": "openrouter/auto"},
            {"id": "custom-alias", "display_name": "ChatGPT Mirror"},
        ]
    }

    async def fake_get(self, url, headers=None, params=None, **_):
        assert url == "https://api.siliconflow.cn/v1/models"
        assert headers["Authorization"] == "Bearer sk-sf"
        return httpx.Response(200, json=upstream_payload)

    client = _make_client()
    try:
        token = _register_and_login(client, "dm1@test.com")
        with patch("httpx.AsyncClient.get", fake_get):
            r = client.post(
                "/api/v1/ai/discover-models",
                json={
                    "baseUrl": "https://api.siliconflow.cn/v1/",
                    "apiKey": "sk-sf",
                    "templateId": "siliconflow",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        assert body["list_supported"] is True

        models = body["models"]
        ids = [m["id"] for m in models]
        assert ids == [
            "deepseek-reasoner",
            "FunAudioLLM/SenseVoiceSmall",
            "qwen-vl-plus",
            "qwen3-max",
        ]
        # 确认零受限品牌泄露
        assert not _EXCLUDED_BRAND_RE.search(r.text)

        by_id = {m["id"]: m for m in models}
        assert by_id["qwen3-max"]["thinkingControl"] == "effortLevels"
        assert by_id["qwen3-max"]["supportedEfforts"] == ["low", "high", "max"]
        assert "chatTools" in by_id["qwen3-max"]["capabilities"]
        assert "thinking" in by_id["qwen3-max"]["capabilities"]
        assert by_id["qwen3-max"]["verified"] is False

        assert "vision" in by_id["qwen-vl-plus"]["capabilities"]
        assert "speech" in by_id["FunAudioLLM/SenseVoiceSmall"]["capabilities"]
        assert by_id["deepseek-reasoner"]["thinkingControl"] == "fixedOn"
        assert "thinking" in by_id["deepseek-reasoner"]["capabilities"]
    finally:
        app.dependency_overrides.clear()


def test_discover_models_shape_and_pagination_has_more_last_id():
    """支持 {models: [...]} + has_more/last_id 翻页，最多 5 页。"""
    seen_params: list[dict | None] = []

    async def fake_get(self, url, headers=None, params=None, **_):
        seen_params.append(params)
        page_idx = len(seen_params)
        return httpx.Response(
            200,
            json={
                "models": [{"id": f"qwen-page-{page_idx}"}],
                "has_more": True,
                "last_id": f"qwen-page-{page_idx}",
            },
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "dm-page@test.com")
        with patch("httpx.AsyncClient.get", fake_get):
            r = client.post(
                "/api/v1/ai/discover-models",
                json={
                    "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                    "apiKey": "sk-ds",
                    "templateId": "aliyun_bailian",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        # 硬上限 5 页，不会死循环
        assert len(seen_params) == 5
        assert seen_params[0] is None
        assert seen_params[1] == {"after": "qwen-page-1"}
        assert len(body["models"]) == 5
    finally:
        app.dependency_overrides.clear()


def test_discover_pagination_next_page_cursor():
    """支持 next_page 游标翻页直到结束。"""
    seen_params: list[dict | None] = []

    async def fake_get(self, url, headers=None, params=None, **_):
        seen_params.append(params)
        if not params:
            return httpx.Response(
                200,
                json={"data": [{"id": "glm-4-flash"}], "next_page": "cur-2"},
            )
        return httpx.Response(
            200,
            json={"data": [{"id": "glm-4v-flash"}]},
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "dm-next@test.com")
        with patch("httpx.AsyncClient.get", fake_get):
            r = client.post(
                "/api/v1/ai/discover-models",
                json={
                    "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
                    "apiKey": "sk-zp",
                    "templateId": "zhipu_glm",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        body = r.json()
        assert body["success"] is True
        assert seen_params == [None, {"cursor": "cur-2"}]
        assert [m["id"] for m in body["models"]] == ["glm-4-flash", "glm-4v-flash"]
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "req_body,expected_code",
    [
        ({"baseUrl": "", "apiKey": "sk-x"}, "AI_DISCOVER_MISSING_FIELDS"),
        ({"baseUrl": "https://api.deepseek.com", "apiKey": ""}, "AI_DISCOVER_MISSING_FIELDS"),
        ({"baseUrl": "ftp://example.com/v1", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "https://api.openai.com/v1", "apiKey": "sk-x"}, "AI_DISCOVER_PROVIDER_UNAVAILABLE"),
        ({"baseUrl": "https://openrouter.ai/api/v1", "apiKey": "sk-x"}, "AI_DISCOVER_PROVIDER_UNAVAILABLE"),
        (
            {"baseUrl": "https://generativelanguage.googleapis.com/v1", "apiKey": "sk-x"},
            "AI_DISCOVER_PROVIDER_UNAVAILABLE",
        ),
        (
            {"baseUrl": "https://example.cn/v1", "apiKey": "sk-x", "providerId": "openai"},
            "AI_DISCOVER_PROVIDER_UNAVAILABLE",
        ),
    ],
)
def test_discover_validation_and_compliance_block_without_network(req_body, expected_code):
    called = False

    async def fail_if_called(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("network request must not be issued")

    client = _make_client()
    try:
        token = _register_and_login(client, "dm-val@test.com")
        with patch("httpx.AsyncClient.get", fail_if_called):
            r = client.post(
                "/api/v1/ai/discover-models",
                json=req_body,
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == expected_code
        assert called is False
        assert not _EXCLUDED_BRAND_RE.search(body.get("error_message") or "")
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "status_code,expected_code,expected_list_supported",
    [
        (401, "AI_DISCOVER_AUTH", True),
        (403, "AI_DISCOVER_AUTH", True),
        (429, "AI_DISCOVER_QUOTA", True),
        (404, "AI_DISCOVER_UNSUPPORTED", False),
        (405, "AI_DISCOVER_UNSUPPORTED", False),
        (501, "AI_DISCOVER_UNSUPPORTED", False),
        (500, "AI_DISCOVER_UNKNOWN", True),
    ],
)
def test_discover_upstream_status_mapping_and_sanitization(
    status_code, expected_code, expected_list_supported
):
    async def fake_get(self, url, **_):
        return httpx.Response(
            status_code,
            text='{"error":"OpenAI gpt-4o rejected via api.openai.com"}',
        )

    client = _make_client()
    try:
        token = _register_and_login(client, f"dm-err-{status_code}@test.com")
        with patch("httpx.AsyncClient.get", fake_get):
            r = client.post(
                "/api/v1/ai/discover-models",
                json={"baseUrl": "https://api.deepseek.com", "apiKey": "sk-x"},
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == expected_code
        assert body["list_supported"] is expected_list_supported
        assert not _EXCLUDED_BRAND_RE.search(body.get("error_message") or "")
    finally:
        app.dependency_overrides.clear()


def test_discover_timeout_and_network_errors():
    async def fake_timeout(self, url, **_):
        raise httpx.TimeoutException("read timeout")

    async def fake_net(self, url, **_):
        raise httpx.ConnectError("connection refused")

    client = _make_client()
    try:
        token = _register_and_login(client, "dm-net@test.com")
        with patch("httpx.AsyncClient.get", fake_timeout):
            r1 = client.post(
                "/api/v1/ai/discover-models",
                json={"baseUrl": "https://api.deepseek.com", "apiKey": "sk-x"},
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r1.json()["error_code"] == "AI_DISCOVER_TIMEOUT"

        with patch("httpx.AsyncClient.get", fake_net):
            r2 = client.post(
                "/api/v1/ai/discover-models",
                json={"baseUrl": "https://api.deepseek.com", "apiKey": "sk-x"},
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r2.json()["error_code"] == "AI_DISCOVER_NETWORK"
    finally:
        app.dependency_overrides.clear()


def test_discover_rate_limit_after_30_requests():
    async def fake_get(self, url, **_):
        return httpx.Response(200, json={"data": [{"id": "deepseek-chat"}]})

    client = _make_client()
    try:
        token = _register_and_login(client, "dm-rl@test.com")
        payload = {"baseUrl": "https://api.deepseek.com", "apiKey": "sk-x"}
        with patch("httpx.AsyncClient.get", fake_get):
            for i in range(30):
                r = client.post(
                    "/api/v1/ai/discover-models",
                    json=payload,
                    headers={"Authorization": f"Bearer {token}"},
                )
                assert r.status_code == 200, f"call {i} failed: {r.text}"
            r31 = client.post(
                "/api/v1/ai/discover-models",
                json=payload,
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r31.status_code == 429, r31.text
            assert r31.json()["error_code"] == "AI_DISCOVER_RATE_LIMITED"
    finally:
        app.dependency_overrides.clear()

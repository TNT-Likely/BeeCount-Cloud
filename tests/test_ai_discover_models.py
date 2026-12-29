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

from src.config import get_settings
from src.database import Base, get_db
from src.main import app

_EXCLUDED_BRAND_RE = re.compile(
    r"open[\s_.\-]*ai|chat[\s_\-]?gpt|\bgpt-(?:\d|oss\b)|whisper-1|"
    r"anthropic|claude|\bgemini\b|openrouter|\bgrok(?:[-_.\s/\d]|\b)|"
    r"(?<![a-z0-9])x[\s_.\-]*ai(?![a-z0-9])|groq|generativelanguage\.googleapis\.com",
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


def test_discover_data_shape_filters_normalizes_and_parses_efforts(monkeypatch):
    """验证 {data: [...]} 解析、去重、排序、状态/非聊天模型过滤、国内合规过滤以及 effortLevels 元数据。"""
    monkeypatch.setattr(get_settings(), "ai_domestic_only", True)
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
            # AI_DOMESTIC_ONLY=true 时受限国际品牌模型应被过滤
            {"id": "gpt-4o"},
            {"id": "gpt-oss-120b"},
            {"id": "openai/o3-mini"},
            {"id": "claude-sonnet-4-5"},
            {"id": "gemini-2.5-pro"},
            {"id": "grok-3-mini"},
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
    "template_id,base_url,model_id,expected_thinking_control",
    [
        ("openai", "https://api.openai.com/v1", "o4-mini", "effortLevels"),
        (
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-flash",
            "toggle",
        ),
        ("openrouter", "https://openrouter.ai/api/v1", "anthropic/claude-sonnet-4.5", "toggle"),
        ("xai", "https://api.x.ai/v1", "grok-3-mini", "effortLevels"),
        ("groq", "https://api.groq.com/openai/v1", "llama-3.3-70b-versatile", "unsupported"),
    ],
)
def test_discover_allows_international_providers_by_default(
    template_id, base_url, model_id, expected_thinking_control
):
    """默认 AI_DOMESTIC_ONLY=False 下放行 5 家国际主流服务商模型发现并正确推断思考能力。"""
    assert get_settings().ai_domestic_only is False

    async def fake_get(self, url, headers=None, params=None, **_):
        assert url == f"{base_url}/models"
        return httpx.Response(
            200,
            json={
                "data": [
                    {"id": model_id},
                    {"id": "text-embedding-3-small"},  # 非对话模型仍过滤
                ]
            },
        )

    client = _make_client()
    try:
        token = _register_and_login(client, f"dm-intl-{template_id}@test.com")
        with patch("httpx.AsyncClient.get", fake_get):
            r = client.post(
                "/api/v1/ai/discover-models",
                json={
                    "baseUrl": base_url,
                    "apiKey": "sk-intl",
                    "templateId": template_id,
                    "providerId": template_id,
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        assert [m["id"] for m in body["models"]] == [model_id]
        assert body["models"][0]["thinkingControl"] == expected_thinking_control
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "req_body,expected_code",
    [
        ({"baseUrl": "", "apiKey": "sk-x"}, "AI_DISCOVER_MISSING_FIELDS"),
        ({"baseUrl": "https://api.deepseek.com", "apiKey": ""}, "AI_DISCOVER_MISSING_FIELDS"),
        ({"baseUrl": "ftp://example.com/v1", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "https://example.com/v1?x=1", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "https://example.com/v1?", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "https://example.com/v1#frag", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "https://user:pass@example.com/v1", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "http://169.254.169.254/latest/meta-data", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "http://100.100.100.200/latest/meta-data", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "http://[fd00:ec2::254]/latest/meta-data", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "http://[fe80::1]/v1", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "http://0.0.0.0:8000/v1", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
        ({"baseUrl": "http://[::]:8000/v1", "apiKey": "sk-x"}, "AI_DISCOVER_NETWORK"),
    ],
)
def test_discover_validation_and_ssrf_block_without_network(req_body, expected_code):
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
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "req_body",
    [
        {"baseUrl": "https://api.openai.com/v1", "apiKey": "sk-x"},
        {"baseUrl": "https://api.anthropic.com/v1", "apiKey": "sk-x"},
        {"baseUrl": "https://openrouter.ai/api/v1", "apiKey": "sk-x"},
        {"baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai", "apiKey": "sk-x"},
        {"baseUrl": "https://api.x.ai/v1", "apiKey": "sk-x"},
        {"baseUrl": "https://api.groq.com/openai/v1", "apiKey": "sk-x"},
        {"baseUrl": "https://example.cn/v1", "apiKey": "sk-x", "providerId": "openai"},
        {"baseUrl": "https://example.cn/v1", "apiKey": "sk-x", "templateId": "anthropic"},
        {"baseUrl": "https://example.cn/v1", "apiKey": "sk-x", "templateId": "xai"},
        {"baseUrl": "https://example.cn/v1", "apiKey": "sk-x", "templateId": "groq"},
    ],
)
def test_discover_domestic_only_blocks_all_international_without_network(monkeypatch, req_body):
    """AI_DOMESTIC_ONLY=true 时严格拦截全部 6 家国际品牌与域名，零外发。"""
    monkeypatch.setattr(get_settings(), "ai_domestic_only", True)
    called = False

    async def fail_if_called(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("network request must not be issued")

    client = _make_client()
    try:
        token = _register_and_login(client, "dm-dom@test.com")
        with patch("httpx.AsyncClient.get", fail_if_called):
            r = client.post(
                "/api/v1/ai/discover-models",
                json=req_body,
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == "AI_DISCOVER_PROVIDER_UNAVAILABLE"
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
    monkeypatch, status_code, expected_code, expected_list_supported
):
    monkeypatch.setattr(get_settings(), "ai_domestic_only", True)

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


def test_discover_blocks_dns_rebinding_to_metadata_and_allows_loopback():
    """域名解析到云元数据 IP 时拒发；回环与私有 LAN 仍允许自托管模型发现。"""
    called = False

    async def fail_if_called(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("network request must not be issued")

    async def fake_loopback_get(self, url, **_):
        assert url == "http://127.0.0.1:11434/v1/models"
        return httpx.Response(200, json={"data": [{"id": "qwen3:8b"}]})

    client = _make_client()
    try:
        token = _register_and_login(client, "dm-ssrf@test.com")
        with (
            patch(
                "src.services.ai.presets.socket.getaddrinfo",
                return_value=[(2, 1, 6, "", ("100.100.100.200", 443))],
            ),
            patch("httpx.AsyncClient.get", fail_if_called),
        ):
            r_blocked = client.post(
                "/api/v1/ai/discover-models",
                json={"baseUrl": "https://meta-alias.example.test/v1", "apiKey": "sk-x"},
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r_blocked.status_code == 200
        assert r_blocked.json()["success"] is False
        assert r_blocked.json()["error_code"] == "AI_DISCOVER_NETWORK"
        assert called is False

        with patch("httpx.AsyncClient.get", fake_loopback_get):
            r_local = client.post(
                "/api/v1/ai/discover-models",
                json={"baseUrl": "http://127.0.0.1:11434/v1", "apiKey": "sk-local"},
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r_local.status_code == 200
        assert r_local.json()["success"] is True
        assert [m["id"] for m in r_local.json()["models"]] == ["qwen3:8b"]
    finally:
        app.dependency_overrides.clear()


def test_discover_upstream_error_strips_html_and_truncates_json_message(monkeypatch):
    """上游 >=400 非 JSON/HTML 响应不透传原文；国内模式下 JSON error.message 脱敏并限制 <=160 字符。"""
    monkeypatch.setattr(get_settings(), "ai_domestic_only", True)
    html_body = "<html><head><title>502 Bad Gateway</title></head><body>internal-secret-token</body></html>"
    long_json_body = (
        '{"error":{"message":"OpenAI gpt-oss-120b invalid key: '
        + ("x" * 300)
        + '"}}'
    )

    async def fake_html(self, url, **_):
        return httpx.Response(502, text=html_body, headers={"content-type": "text/html"})

    async def fake_long_json(self, url, **_):
        return httpx.Response(401, text=long_json_body)

    client = _make_client()
    try:
        token = _register_and_login(client, "dm-html@test.com")
        with patch("httpx.AsyncClient.get", fake_html):
            r_html = client.post(
                "/api/v1/ai/discover-models",
                json={"baseUrl": "https://api.deepseek.com", "apiKey": "sk-x"},
                headers={"Authorization": f"Bearer {token}"},
            )
        body_html = r_html.json()
        assert body_html["success"] is False
        assert body_html["error_code"] == "AI_DISCOVER_UNKNOWN"
        assert body_html["error_message"] == "HTTP 502"
        assert "<html>" not in body_html["error_message"]
        assert "internal-secret-token" not in body_html["error_message"]

        with patch("httpx.AsyncClient.get", fake_long_json):
            r_json = client.post(
                "/api/v1/ai/discover-models",
                json={"baseUrl": "https://api.deepseek.com", "apiKey": "sk-x"},
                headers={"Authorization": f"Bearer {token}"},
            )
        body_json = r_json.json()
        assert body_json["success"] is False
        assert body_json["error_code"] == "AI_DISCOVER_AUTH"
        assert len(body_json["error_message"]) <= 160
        assert body_json["error_message"].startswith("HTTP 401: ")
        assert not _EXCLUDED_BRAND_RE.search(body_json["error_message"])
    finally:
        app.dependency_overrides.clear()

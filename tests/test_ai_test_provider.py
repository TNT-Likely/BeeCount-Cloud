"""POST /api/v1/ai/test-provider 单元测试。

mock httpx 上游响应,验证 endpoint 行为:
1. text/vision/speech happy path → 200 + success=true + preview/latency
2. 401 → success=false + AI_TEST_AUTH
3. 404 / "model not found" → AI_TEST_MODEL_NOT_FOUND
4. timeout → AI_TEST_TIMEOUT
5. 速率限制(60s 内 31 次)→ 429 AI_TEST_RATE_LIMITED
6. capability=vision 但 visionModel 空 → AI_TEST_MISSING_FIELDS
"""
from __future__ import annotations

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
def _embedding_key(monkeypatch):
    """跟其它 ai test 一样,跳过 embedding key 校验(不用)。"""
    from src.config import get_settings
    monkeypatch.setattr(get_settings(), "embedding_api_key", "fake")
    yield


@pytest.fixture(autouse=True)
def _reset_rate_limit():
    """每个 case 开始前清空速率限制 deque,避免上一个 case 残留影响。"""
    from src.routers.ai.test_provider import _RATE_WINDOWS
    _RATE_WINDOWS.clear()
    yield
    _RATE_WINDOWS.clear()


# ──────────────────── happy path ────────────────────


def test_text_capability_happy_path():
    async def fake_post(self, url, headers=None, json=None, **_):
        assert json is not None
        assert json["max_tokens"] >= 256
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "Hi! How can I help?"}}]},
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "tp1@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "name": "X",
                        "apiKey": "sk-xx",
                        "baseUrl": "https://example.com/v1",
                        "textModel": "gpt-test",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        assert "Hi" in body["preview"]
        assert body["latency_ms"] >= 0
    finally:
        app.dependency_overrides.clear()


def test_vision_capability_happy_path():
    async def fake_post(self, url, headers=None, json=None, **_):
        # 验证调用方传了 image_url，且 max_tokens 足以容纳默认思考模型的思考 token
        assert json is not None
        assert json["max_tokens"] >= 256
        msg = json["messages"][0]["content"]
        assert any(part.get("type") == "image_url" for part in msg)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "a red square"}}]},
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "tp2@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-xx",
                        "baseUrl": "https://example.com/v1",
                        "visionModel": "gpt-vision",
                    },
                    "capability": "vision",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        assert "red" in body["preview"]
    finally:
        app.dependency_overrides.clear()


def test_speech_capability_happy_path():
    async def fake_post(self, url, headers=None, files=None, data=None, **_):
        # 静音 WAV 上游可能返空 text → 仍算成功
        return httpx.Response(200, json={"text": ""})

    client = _make_client()
    try:
        token = _register_and_login(client, "tp3@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-xx",
                        "baseUrl": "https://example.com/v1",
                        "audioModel": "FunAudioLLM/SenseVoiceSmall",
                    },
                    "capability": "speech",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        assert body["preview"] == ""
    finally:
        app.dependency_overrides.clear()


# ──────────────────── 错误归类 ────────────────────


def test_401_returns_auth_error():
    async def fake_post(self, url, **_):
        return httpx.Response(401, text='{"error":"Invalid API key"}')

    client = _make_client()
    try:
        token = _register_and_login(client, "tp4@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-bad",
                        "baseUrl": "https://example.com/v1",
                        "textModel": "x",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == "AI_TEST_AUTH"
        assert "401" in body["error_message"]
    finally:
        app.dependency_overrides.clear()


def test_404_model_not_found():
    async def fake_post(self, url, **_):
        return httpx.Response(404, text='{"error":"model not found"}')

    client = _make_client()
    try:
        token = _register_and_login(client, "tp5@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-x",
                        "baseUrl": "https://example.com/v1",
                        "textModel": "missing-model",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == "AI_TEST_MODEL_NOT_FOUND"
    finally:
        app.dependency_overrides.clear()


def test_timeout_returns_timeout_code():
    async def fake_post(self, url, **_):
        raise httpx.TimeoutException("connect timeout")

    client = _make_client()
    try:
        token = _register_and_login(client, "tp6@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-x",
                        "baseUrl": "https://example.com/v1",
                        "textModel": "x",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == "AI_TEST_TIMEOUT"
    finally:
        app.dependency_overrides.clear()


# ──────────────────── 速率限制 ────────────────────


def test_rate_limit_after_30_requests():
    async def fake_post(self, url, **_):
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "ok"}}]},
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "tp7@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            payload = {
                "provider": {
                    "apiKey": "sk-x",
                    "baseUrl": "https://example.com/v1",
                    "textModel": "x",
                },
                "capability": "text",
            }
            # 前 30 次都 200
            for i in range(30):
                r = client.post(
                    "/api/v1/ai/test-provider",
                    json=payload,
                    headers={"Authorization": f"Bearer {token}"},
                )
                assert r.status_code == 200, f"call {i} failed: {r.text}"
            # 第 31 次 429
            r = client.post(
                "/api/v1/ai/test-provider",
                json=payload,
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r.status_code == 429, r.text
            # 全局 ApiError 处理器把 HTTPException(detail={...}) 摊平成 root.error_code
            assert r.json()["error_code"] == "AI_TEST_RATE_LIMITED"
    finally:
        app.dependency_overrides.clear()


# ──────────────────── 字段校验 ────────────────────


# ──────────────────── 参数自适应(issue #312) ────────────────────


def test_temperature_rejected_retries_without_it():
    """复现 Moonshot kimi-k2.5:带温度 → 400「only 1 is allowed」→ 摘掉温度重发 → 成功。

    推理模型把 temperature 锁死成 1,我们发的低温被拒。无需真实 Kimi key,
    伪造上游响应即可:带 temperature → 400;不带 → 200。
    """
    calls: list[dict | None] = []

    async def fake_post(self, url, headers=None, json=None, **_):
        calls.append(json)
        if json is not None and "temperature" in json:
            return httpx.Response(
                400,
                text='{"error":{"message":"invalid temperature: only 1 is allowed for this model","type":"invalid_request_error"}}',
            )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "hi"}}]},
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "temp1@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-x",
                        "baseUrl": "https://api.moonshot.cn/v1",
                        "textModel": "kimi-k2.5",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        body = r.json()
        assert body["success"] is True, body          # 最终成功
        assert len(calls) == 2                          # 带温度→被拒,不带温度→成功
        assert "temperature" in calls[0]                # 第一次带了温度
        assert "temperature" not in calls[1]            # 重试摘掉了温度
    finally:
        app.dependency_overrides.clear()


def test_vision_capability_with_empty_model_returns_missing_fields():
    client = _make_client()
    try:
        token = _register_and_login(client, "tp8@test.com")
        r = client.post(
            "/api/v1/ai/test-provider",
            json={
                "provider": {
                    "apiKey": "sk-x",
                    "baseUrl": "https://example.com/v1",
                    "visionModel": "",  # 空
                },
                "capability": "vision",
            },
            headers={"Authorization": f"Bearer {token}"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == "AI_TEST_MISSING_FIELDS"
    finally:
        app.dependency_overrides.clear()


# ──────────────────── 统一 AI Hub 扩展测试 ────────────────────


def test_explicit_model_override_and_chat_capability():
    """指定 req.model 与 capability=chat 时精确测试该模型，且可切换思考模型默认带关思考参数。"""
    sent_payloads: list[dict] = []

    async def fake_post(self, url, headers=None, json=None, **_):
        sent_payloads.append(dict(json or {}))
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "pong"}}]},
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "tp-chat-override@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "id": "aliyun_bailian",
                        "templateId": "aliyun_bailian",
                        "apiKey": "sk-x",
                        "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                        "textModel": "qwen-turbo",
                    },
                    "capability": "chat",
                    "model": "qwen-plus",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        assert body["preview"] == "pong"
        assert len(sent_payloads) == 1
        assert sent_payloads[0]["model"] == "qwen-plus"
        assert sent_payloads[0]["enable_thinking"] is False
    finally:
        app.dependency_overrides.clear()


def test_reasoning_content_preview_fallback():
    """纯推理模型 content 为空但返回 reasoning_content 时，preview 兜底展示推理片段。"""
    async def fake_post(self, url, headers=None, json=None, **_):
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": "",
                            "reasoning_content": "先思考一下用户打招呼的意图",
                        }
                    }
                ]
            },
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "tp-reasoning@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "id": "deepseek",
                        "templateId": "deepseek",
                        "apiKey": "sk-x",
                        "baseUrl": "https://api.deepseek.com",
                        "textModel": "deepseek-reasoner",
                    },
                    "capability": "chat",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        assert "思考" in body["preview"]
    finally:
        app.dependency_overrides.clear()


def test_international_providers_allowed_and_reasoning_effort_adaptive():
    """默认 AI_DOMESTIC_ONLY=False 下放行国际服务商；reasoning_effort=none 被拒时自适应剥离重试。"""
    assert get_settings().ai_domestic_only is False
    sent_payloads: list[dict] = []

    async def fake_post(self, url, headers=None, json=None, **_):
        sent_payloads.append(dict(json or {}))
        if json and json.get("reasoning_effort") == "none":
            return httpx.Response(
                400,
                text='{"error":{"message":"Invalid value: none","param":"reasoning_effort"}}',
            )
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "hello from openai"}}]},
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "tp-intl-ok@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "id": "openai",
                        "templateId": "openai",
                        "apiKey": "sk-openai",
                        "baseUrl": "https://api.openai.com/v1",
                        "textModel": "o4-mini",
                    },
                    "capability": "chat",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is True
        assert body["preview"] == "hello from openai"
        assert len(sent_payloads) == 2
        assert sent_payloads[0]["reasoning_effort"] == "none"
        assert "reasoning_effort" not in sent_payloads[1]
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "payload",
    [
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://api.openai.com/v1",
                "textModel": "deepseek-chat",
            },
            "capability": "text",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://api.anthropic.com/v1",
                "textModel": "claude-sonnet-4-5",
            },
            "capability": "text",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://openrouter.ai/api/v1",
                "textModel": "qwen-plus",
            },
            "capability": "chat",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
                "textModel": "gemini-2.5-flash",
            },
            "capability": "text",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://api.x.ai/v1",
                "textModel": "grok-3-mini",
            },
            "capability": "chat",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://api.groq.com/openai/v1",
                "textModel": "llama-3.3-70b-versatile",
            },
            "capability": "chat",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://example.com/v1",
                "audioModel": "whisper-1",
            },
            "capability": "speech",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://example.com/v1",
                "textModel": "qwen-plus",
            },
            "capability": "chat",
            "model": "gpt-4o",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://example.com/v1",
                "textModel": "qwen-plus",
            },
            "capability": "chat",
            "model": "gpt-oss-120b",
        },
        {
            "provider": {
                "apiKey": "sk-x",
                "baseUrl": "https://example.com/v1",
                "textModel": "qwen-plus",
            },
            "capability": "chat",
            "model": "claude-sonnet-4-5",
        },
    ],
)
def test_domestic_compliance_blocks_without_network_call(monkeypatch, payload):
    """AI_DOMESTIC_ONLY=true 时前置拦截：不发起任何上游 HTTP 请求且返回 AI_TEST_PROVIDER_UNAVAILABLE。"""
    monkeypatch.setattr(get_settings(), "ai_domestic_only", True)
    called = False

    async def fail_if_called(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("network request must not be issued")

    client = _make_client()
    try:
        token = _register_and_login(client, "tp-blocked@test.com")
        with patch("httpx.AsyncClient.post", fail_if_called):
            r = client.post(
                "/api/v1/ai/test-provider",
                json=payload,
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == "AI_TEST_PROVIDER_UNAVAILABLE"
        assert body["error_message"] == "当前版本暂不支持该服务或模型"
        assert called is False
    finally:
        app.dependency_overrides.clear()


def test_upstream_error_message_sanitizes_disallowed_brands(monkeypatch):
    """AI_DOMESTIC_ONLY=true 时上游错误文本若回显受限品牌/域名，响应给前端前必须脱敏清洗。"""
    import re

    monkeypatch.setattr(get_settings(), "ai_domestic_only", True)
    excluded_re = re.compile(
        r"open[\s_.\-]*ai|chat[\s_\-]?gpt|\bgpt-\d|whisper-1|anthropic|claude|"
        r"openrouter|\bgemini\b|\bgrok\b|groq|generativelanguage\.googleapis\.com",
        re.IGNORECASE,
    )

    async def fake_post(self, url, **_):
        return httpx.Response(
            401,
            text='{"error":"Invalid OpenAI/Claude/Grok key for gpt-4o via openrouter and api.openai.com"}',
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "tp-sanitize@test.com")
        with patch("httpx.AsyncClient.post", fake_post):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-bad",
                        "baseUrl": "https://example.com/v1",
                        "textModel": "qwen-plus",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == "AI_TEST_AUTH"
        assert not excluded_re.search(body["error_message"] or ""), body["error_message"]
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "bad_url",
    [
        "ftp://example.com/v1",
        "https://example.com/v1?x=1",
        "https://example.com/v1?",
        "https://example.com/v1#frag",
        "https://user:pass@example.com/v1",
        "http://169.254.169.254/latest/meta-data",
        "http://100.100.100.200/latest/meta-data",
        "http://[fd00:ec2::254]/latest/meta-data",
        "http://[fe80::1]/v1",
        "http://0.0.0.0:8000/v1",
        "http://[::]:8000/v1",
    ],
)
def test_provider_blocks_url_injection_and_metadata_ssrf_without_network(bad_url):
    called = False

    async def fail_if_called(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("network request must not be issued")

    client = _make_client()
    try:
        token = _register_and_login(client, "tp-ssrf@test.com")
        with patch("httpx.AsyncClient.post", fail_if_called):
            r = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-x",
                        "baseUrl": bad_url,
                        "textModel": "qwen-plus",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["success"] is False
        assert body["error_code"] == "AI_TEST_NETWORK"
        assert called is False
    finally:
        app.dependency_overrides.clear()


def test_provider_blocks_dns_rebinding_to_metadata_and_allows_loopback():
    called = False

    async def fail_if_called(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("network request must not be issued")

    async def fake_local_post(self, url, **_):
        assert url == "http://127.0.0.1:11434/v1/chat/completions"
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": "hello local"}}]},
        )

    client = _make_client()
    try:
        token = _register_and_login(client, "tp-dns-ssrf@test.com")
        with (
            patch(
                "src.services.ai.presets.socket.getaddrinfo",
                return_value=[(2, 1, 6, "", ("169.254.169.254", 443))],
            ),
            patch("httpx.AsyncClient.post", fail_if_called),
        ):
            r_blocked = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-x",
                        "baseUrl": "https://rebind.example.test/v1",
                        "textModel": "qwen-plus",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r_blocked.status_code == 200
        assert r_blocked.json()["success"] is False
        assert r_blocked.json()["error_code"] == "AI_TEST_NETWORK"
        assert called is False

        with patch("httpx.AsyncClient.post", fake_local_post):
            r_local = client.post(
                "/api/v1/ai/test-provider",
                json={
                    "provider": {
                        "apiKey": "sk-local",
                        "baseUrl": "http://127.0.0.1:11434/v1",
                        "textModel": "qwen3:8b",
                    },
                    "capability": "text",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
        assert r_local.status_code == 200
        assert r_local.json()["success"] is True
        assert r_local.json()["preview"] == "hello local"
    finally:
        app.dependency_overrides.clear()

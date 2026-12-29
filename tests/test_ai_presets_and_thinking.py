"""国内 AI 预设目录、合规过滤、思考参数映射、4 场景解析及端到端路由测试。"""
from __future__ import annotations

import asyncio
import io
import json
import re
from types import SimpleNamespace
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app
from src.models import User, UserProfile
from src.services.ai.presets import (
    ALL_PROVIDER_TEMPLATES,
    CUSTOM_TEMPLATE,
    DOMESTIC_PRESET_TEMPLATES,
    build_thinking_params,
    infer_thinking_control,
    is_disallowed_endpoint,
    is_model_allowed,
    is_provider_unavailable,
    normalize_discovered_model,
    provider_has_model_for_kind,
    resolve_model_for_kind,
    resolve_template,
    sanitize_error_message,
    thinking_wire_style_for,
    validate_provider_base_url,
)
from src.services.ai.provider_client import (
    ChatProviderConfig,
    ChatProviderError,
    NoChatProviderError,
    NoVisionProviderError,
    _resolve_provider_by_kind,
    call_chat_json,
    resolve_chat_provider,
    resolve_text_provider,
    resolve_vision_provider,
    stream_chat_completion,
)

_EXCLUDED_RE = re.compile(
    r"open[\s_.\-]*ai|chat[\s_\-]?gpt|\bgpt-(?:\d|oss\b)|whisper-1|openrouter|\bgemini\b|generativelanguage\.googleapis\.com",
    re.IGNORECASE,
)


# ── 1. 9 个国内预设 + custom ─────────────────────────────────────────────


def test_domestic_presets_catalog_matches_app_contract():
    assert len(DOMESTIC_PRESET_TEMPLATES) == 9
    expected_ids = [
        "deepseek",
        "aliyun_bailian",
        "siliconflow",
        "zhipu_glm",
        "kimi",
        "volcengine_ark",
        "baidu_qianfan",
        "tencent_hunyuan",
        "xfyun_spark",
    ]
    assert [t.id for t in DOMESTIC_PRESET_TEMPLATES] == expected_ids
    assert CUSTOM_TEMPLATE.id == "custom"
    assert CUSTOM_TEMPLATE.is_custom is True
    assert set(ALL_PROVIDER_TEMPLATES.keys()) == set(expected_ids) | {"custom"}

    assert ALL_PROVIDER_TEMPLATES["deepseek"].base_url == "https://api.deepseek.com"
    assert ALL_PROVIDER_TEMPLATES["deepseek"].thinking_wire_style == "thinkingObject"
    assert ALL_PROVIDER_TEMPLATES["deepseek"].default_text_model == "deepseek-chat"

    assert ALL_PROVIDER_TEMPLATES["aliyun_bailian"].thinking_wire_style == "enableThinkingBool"
    assert ALL_PROVIDER_TEMPLATES["aliyun_bailian"].default_vision_model == "qwen-vl-plus"

    assert ALL_PROVIDER_TEMPLATES["siliconflow"].default_audio_model == "FunAudioLLM/SenseVoiceSmall"

    assert ALL_PROVIDER_TEMPLATES["zhipu_glm"].protocol == "zhipu"
    assert ALL_PROVIDER_TEMPLATES["zhipu_glm"].thinking_wire_style == "thinkingObject"

    assert ALL_PROVIDER_TEMPLATES["volcengine_ark"].discovery_style == "endpointIdOrModels"
    assert ALL_PROVIDER_TEMPLATES["xfyun_spark"].thinking_wire_style == "none"
    assert ALL_PROVIDER_TEMPLATES["xfyun_spark"].default_text_model == "4.0Ultra"

    # 任何预设中都不得出现受限品牌词
    for tpl in ALL_PROVIDER_TEMPLATES.values():
        combined = " ".join(
            [
                tpl.id,
                tpl.name,
                tpl.subtitle,
                tpl.base_url,
                tpl.default_text_model,
                tpl.default_vision_model,
                tpl.default_audio_model,
            ]
        )
        assert not _EXCLUDED_RE.search(combined), f"preset {tpl.id} leaked excluded token"


@pytest.mark.parametrize(
    "url,expected_id,expected_wire",
    [
        ("https://api.deepseek.com", "deepseek", "thinkingObject"),
        ("https://dashscope.aliyuncs.com/compatible-mode/v1", "aliyun_bailian", "enableThinkingBool"),
        ("https://api.siliconflow.cn/v1", "siliconflow", "enableThinkingBool"),
        ("https://open.bigmodel.cn/api/paas/v4", "zhipu_glm", "thinkingObject"),
        ("https://api.moonshot.cn/v1", "kimi", "thinkingObject"),
        ("https://ark.cn-beijing.volces.com/api/v3", "volcengine_ark", "thinkingObject"),
        ("https://qianfan.baidubce.com/v2", "baidu_qianfan", "enableThinkingBool"),
        ("https://api.hunyuan.cloud.tencent.com/v1", "tencent_hunyuan", "enableThinkingBool"),
        ("https://spark-api-open.xf-yun.com/v1", "xfyun_spark", "none"),
    ],
)
def test_resolve_template_and_wire_style_from_base_url(url, expected_id, expected_wire):
    tpl = resolve_template(base_url=url)
    assert tpl is not None
    assert tpl.id == expected_id
    assert thinking_wire_style_for({"baseUrl": url}) == expected_wire


# ── 2. 国内合规与错误信息脱敏 ────────────────────────────────────────────


def test_domestic_compliance_helpers():
    assert is_model_allowed("deepseek-chat") is True
    assert is_model_allowed("qwen-plus", "通义千问 Plus") is True
    assert is_model_allowed("gpt-4o") is False
    assert is_model_allowed("gpt-oss") is False
    assert is_model_allowed("gpt-oss-120b") is False
    assert is_model_allowed("custom/GPT-OSS-20B") is False
    assert is_model_allowed("whisper-1") is False
    assert is_model_allowed("gemini-2.5-flash") is False
    assert is_model_allowed("safe-id", "OpenAI Mirror") is False
    assert is_model_allowed("custom", "ChatGPT") is False

    assert is_disallowed_endpoint("https://api.openai.com/v1") is True
    assert is_disallowed_endpoint("https://sub.openai.com/v1") is True
    assert is_disallowed_endpoint("https://openrouter.ai/api/v1") is True
    assert is_disallowed_endpoint("https://generativelanguage.googleapis.com/v1beta") is True
    assert is_disallowed_endpoint("https://api.deepseek.com") is False

    assert is_provider_unavailable({"id": "beecount_on_device", "baseUrl": ""}) is False
    assert is_provider_unavailable({"id": "deepseek", "baseUrl": "https://api.deepseek.com"}) is False
    assert is_provider_unavailable({"id": "openai", "baseUrl": "https://proxy.example.cn/v1"}) is True
    assert is_provider_unavailable({"id": "p1", "name": "My OpenRouter", "baseUrl": "https://x.cn/v1"}) is True
    assert is_provider_unavailable(
        {
            "id": "p1",
            "baseUrl": "https://x.cn/v1",
            "savedModels": [{"id": "gpt-4.1-mini"}],
        }
    ) is True

    sanitized = sanitize_error_message(
        "Failed calling https://generativelanguage.googleapis.com and api.openai.com for gpt-4o / gpt-oss-120b / Gemini / OpenRouter"
    )
    assert not _EXCLUDED_RE.search(sanitized), sanitized


# ── 3. 思考控制推导与 build_thinking_params 矩阵 ──────────────────────────


def test_infer_thinking_control_heuristics_and_saved_override():
    assert infer_thinking_control(None, "deepseek-reasoner") == ("fixedOn", ())
    assert infer_thinking_control(None, "deepseek-r1-distill") == ("fixedOn", ())
    assert infer_thinking_control(None, "qwq-32b") == ("fixedOn", ())
    assert infer_thinking_control(None, "doubao-1.5-thinking") == ("fixedOn", ())

    for model in (
        "Qwen/Qwen3-8B",
        "qwen-plus",
        "qwen-flash",
        "qwen-max",
        "deepseek-chat",
        "deepseek-v3",
        "deepseek-v4",
        "glm-4.5-flash",
        "glm-4.6",
        "glm-4.7",
        "glm-z1-air",
        "kimi-k2.5",
        "doubao-seed-1.6",
        "hunyuan-t1",
        "ernie-x1-turbo",
    ):
        assert infer_thinking_control(None, model) == ("toggle", ()), model

    assert infer_thinking_control(None, "glm-4-flash") == ("unsupported", ())

    provider = {
        "id": "custom_p",
        "savedModels": [
            {
                "id": "my-effort-model",
                "thinkingControl": "effortLevels",
                "supportedEfforts": ["low", "high", "max"],
            },
            {
                "id": "qwen-plus",
                "thinkingControl": "unsupported",
            },
        ],
    }
    assert infer_thinking_control(provider, "my-effort-model") == (
        "effortLevels",
        ("low", "high", "max"),
    )
    assert infer_thinking_control(provider, "qwen-plus") == ("unsupported", ())
    assert infer_thinking_control({"id": "beecount_on_device"}, "deepseek-chat") == (
        "unsupported",
        (),
    )


def test_build_thinking_params_full_matrix():
    ds = {"id": "deepseek", "templateId": "deepseek", "baseUrl": "https://api.deepseek.com"}
    qwen = {
        "id": "aliyun_bailian",
        "templateId": "aliyun_bailian",
        "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    }
    spark = {
        "id": "xfyun_spark",
        "templateId": "xfyun_spark",
        "baseUrl": "https://spark-api-open.xf-yun.com/v1",
    }
    custom = {
        "id": "custom_1",
        "templateId": "custom",
        "baseUrl": "https://selfhosted.example.cn/v1",
    }

    # followModel → {}
    assert build_thinking_params(provider_dict=ds, model_id="deepseek-chat", mode="followModel") == {}
    # fixedOn → {}
    assert build_thinking_params(provider_dict=ds, model_id="deepseek-reasoner", mode="off") == {}
    assert build_thinking_params(provider_dict=ds, model_id="deepseek-reasoner", mode="on") == {}
    # 已知非 custom 预设且 unsupported → {}
    assert build_thinking_params(provider_dict=qwen, model_id="qwen-turbo", mode="off") == {}
    # custom 未显式 unsupported → 按 wireStyle 发送（靠自适应剥离兜底）
    assert build_thinking_params(provider_dict=custom, model_id="my-llm", mode="off") == {
        "enable_thinking": False
    }
    # custom 若 savedModels 显式标记 unsupported → {}
    custom_explicit_unsup = {
        **custom,
        "savedModels": [{"id": "my-llm", "thinkingControl": "unsupported"}],
    }
    assert (
        build_thinking_params(provider_dict=custom_explicit_unsup, model_id="my-llm", mode="off")
        == {}
    )

    # thinkingObject: toggle
    assert build_thinking_params(provider_dict=ds, model_id="deepseek-chat", mode="off") == {
        "thinking": {"type": "disabled"}
    }
    assert build_thinking_params(provider_dict=ds, model_id="deepseek-chat", mode="on") == {
        "thinking": {"type": "enabled"}
    }
    # thinkingObject: effortLevels
    assert build_thinking_params(
        provider_dict=ds,
        model_id="deepseek-chat",
        mode="on",
        effort="low",
        thinking_control="effortLevels",
        supported_efforts=("low", "high", "max"),
    ) == {"thinking": {"type": "enabled"}, "reasoning_effort": "low"}
    assert build_thinking_params(
        provider_dict=ds,
        model_id="deepseek-chat",
        mode="on",
        effort="max",
        thinking_control="effortLevels",
        supported_efforts=("low", "high", "max"),
    ) == {"thinking": {"type": "enabled"}, "reasoning_effort": "high"}
    assert build_thinking_params(
        provider_dict=ds,
        model_id="deepseek-chat",
        mode="off",
        effort="low",
        thinking_control="effortLevels",
    ) == {"thinking": {"type": "disabled"}}

    # enableThinkingBool: toggle & effortLevels
    assert build_thinking_params(provider_dict=qwen, model_id="qwen-plus", mode="off") == {
        "enable_thinking": False
    }
    assert build_thinking_params(provider_dict=qwen, model_id="qwen-plus", mode="on") == {
        "enable_thinking": True
    }
    assert build_thinking_params(
        provider_dict=qwen,
        model_id="qwen-plus",
        mode="on",
        effort="low",
        thinking_control="effortLevels",
    ) == {"enable_thinking": True, "reasoning_effort": "low"}
    assert build_thinking_params(
        provider_dict=qwen,
        model_id="qwen-plus",
        mode="on",
        effort="high",
        thinking_control="effortLevels",
    ) == {"enable_thinking": True, "reasoning_effort": "high"}

    # none wire style (讯飞星火) → {}
    assert build_thinking_params(
        provider_dict=spark,
        model_id="4.0Ultra",
        mode="on",
        thinking_control="toggle",
    ) == {}


def test_normalize_discovered_model_effort_and_caps():
    item = normalize_discovered_model(
        {
            "id": "qwen3-32b",
            "display_name": "Qwen3 32B",
            "capabilities": {"tools": True},
            "thinking_efforts": ["low", "high"],
        },
        template_id="aliyun_bailian",
        base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
    )
    assert item == {
        "id": "qwen3-32b",
        "displayName": "Qwen3 32B",
        "capabilities": ["text", "chatTools", "thinking"],
        "thinkingControl": "effortLevels",
        "supportedEfforts": ["low", "high"],
        "verified": False,
    }


# ── 4. 4 场景 Provider 解析 ───────────────────────────────────────────────


def _profile_with(cfg: dict) -> UserProfile:
    return UserProfile(user_id="u-1", ai_config_json=json.dumps(cfg))


def test_four_scene_resolution_independent_and_fallback():
    user = SimpleNamespace(id="u-1")
    cfg = {
        "providers": [
            {
                "id": "ds",
                "name": "DeepSeek",
                "templateId": "deepseek",
                "apiKey": "sk-ds",
                "baseUrl": "https://api.deepseek.com",
                "textModel": "deepseek-chat",
                "savedModels": [
                    {
                        "id": "deepseek-chat",
                        "displayName": "DeepSeek Chat",
                        "capabilities": ["text", "chatTools", "thinking"],
                        "thinkingControl": "effortLevels",
                        "supportedEfforts": ["low", "high"],
                    }
                ],
            },
            {
                "id": "sf",
                "name": "硅基流动",
                "templateId": "siliconflow",
                "apiKey": "sk-sf",
                "baseUrl": "https://api.siliconflow.cn/v1",
                "savedModels": [
                    {"id": "Qwen/Qwen3-8B", "capabilities": ["text", "chatTools", "thinking"]},
                    {"id": "Qwen/Qwen2.5-VL-7B-Instruct", "capabilities": ["vision"]},
                    {"id": "FunAudioLLM/SenseVoiceSmall", "capabilities": ["speech"]},
                ],
            },
        ],
        "binding": {
            "chatProviderId": "ds",
            "chatModelId": "deepseek-chat",
            "textProviderId": "sf",
            "textModelId": "Qwen/Qwen3-8B",
            "visionProviderId": "sf",
            "visionModelId": "Qwen/Qwen2.5-VL-7B-Instruct",
            "speechProviderId": "sf",
        },
        "thinking": {
            "thinkingMode": "on",
            "thinkingEffort": "low",
            "bookkeepingThinkingMode": "off",
        },
    }
    profile = _profile_with(cfg)

    chat_cfg = resolve_chat_provider(user, profile)
    assert chat_cfg.provider_id == "ds"
    assert chat_cfg.model == "deepseek-chat"
    assert chat_cfg.thinking_wire_style == "thinkingObject"
    assert chat_cfg.thinking_control == "effortLevels"
    assert chat_cfg.thinking_mode == "on"
    assert chat_cfg.thinking_effort == "low"

    text_cfg = resolve_text_provider(user, profile)
    assert text_cfg.provider_id == "sf"
    assert text_cfg.model == "Qwen/Qwen3-8B"
    assert text_cfg.thinking_wire_style == "enableThinkingBool"
    assert text_cfg.thinking_mode == "off"

    vision_cfg = resolve_vision_provider(user, profile)
    assert vision_cfg.provider_id == "sf"
    assert vision_cfg.model == "Qwen/Qwen2.5-VL-7B-Instruct"
    assert vision_cfg.thinking_mode == "off"

    speech_cfg = _resolve_provider_by_kind(profile, kind="speech")
    assert speech_cfg.provider_id == "sf"
    assert speech_cfg.model == "FunAudioLLM/SenseVoiceSmall"


def test_chat_falls_back_to_text_provider_and_defaults_thinking():
    user = SimpleNamespace(id="u-1")
    cfg = {
        "providers": [
            {
                "id": "sf",
                "apiKey": "sk-sf",
                "baseUrl": "https://api.siliconflow.cn/v1",
                "savedModels": [{"id": "Qwen/Qwen3-8B", "capabilities": ["text"]}],
            }
        ],
        "binding": {
            "textProviderId": "sf",
            "textModelId": "Qwen/Qwen3-8B",
        },
    }
    profile = _profile_with(cfg)

    chat_cfg = resolve_chat_provider(user, profile)
    assert chat_cfg.provider_id == "sf"
    assert chat_cfg.model == "Qwen/Qwen3-8B"
    assert chat_cfg.thinking_mode == "followModel"
    assert chat_cfg.thinking_effort == "high"

    text_cfg = resolve_text_provider(user, profile)
    assert text_cfg.thinking_mode == "off"


def test_on_device_and_unavailable_providers_rejected():
    user = SimpleNamespace(id="u-1")
    on_device_profile = _profile_with(
        {
            "providers": [
                {
                    "id": "beecount_on_device",
                    "protocol": "onDevice",
                    "apiKey": "",
                    "baseUrl": "",
                    "textModel": "local-qwen",
                }
            ],
            "binding": {"chatProviderId": "beecount_on_device", "visionProviderId": "beecount_on_device"},
        }
    )
    with pytest.raises(NoChatProviderError):
        resolve_chat_provider(user, on_device_profile)
    with pytest.raises(NoVisionProviderError):
        resolve_vision_provider(user, on_device_profile)

    unavailable_profile = _profile_with(
        {
            "providers": [
                {
                    "id": "legacy_ext",
                    "apiKey": "sk-x",
                    "baseUrl": "https://api.openai.com/v1",
                    "textModel": "gpt-4o",
                    "visionModel": "gpt-4o",
                }
            ],
            "binding": {"textProviderId": "legacy_ext", "visionProviderId": "legacy_ext"},
        }
    )
    with pytest.raises(NoChatProviderError) as exc1:
        resolve_text_provider(user, unavailable_profile)
    assert not _EXCLUDED_RE.search(str(exc1.value))
    with pytest.raises(NoVisionProviderError) as exc2:
        resolve_vision_provider(user, unavailable_profile)
    assert not _EXCLUDED_RE.search(str(exc2.value))


# ── 5. 端到端路由验证: ask / parse-tx-text / parse-tx-image ──────────────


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


def _register_and_token(client: TestClient, email: str) -> tuple[str, str]:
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
    token = r.json()["access_token"]
    db = next(app.dependency_overrides[get_db]())
    try:
        user = db.scalar(select(User).where(User.email == email))
        return token, user.id
    finally:
        db.close()


def test_ask_applies_default_and_per_request_thinking_override(monkeypatch):
    """POST /api/v1/ai/ask 默认透传 profile 的 thinking 配置，且支持请求级覆盖。"""
    sent_payloads: list[dict] = []

    class FakeIndex:
        is_empty = False

        def hybrid_search(self, *, query, query_vector, k):
            return []

    async def fake_embed(query):
        return [0.1] * 4

    class FakeStreamResp:
        status_code = 200

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def aiter_lines(self):
            yield 'data: {"choices":[{"delta":{"content":"回答"}}]}'
            yield "data: [DONE]"

    def fake_stream(self, method, url, headers=None, json=None, **_):
        sent_payloads.append(dict(json or {}))
        return FakeStreamResp()

    monkeypatch.setattr("src.routers.ai.ask.get_docs_index", lambda locale: FakeIndex())
    monkeypatch.setattr("src.routers.ai.ask.embed_query", fake_embed)

    client = _make_client()
    try:
        token, uid = _register_and_token(client, "ask-think@test.com")
        db = next(app.dependency_overrides[get_db]())
        db.add(
            UserProfile(
                user_id=uid,
                ai_config_json=json.dumps(
                    {
                        "providers": [
                            {
                                "id": "ds",
                                "templateId": "deepseek",
                                "apiKey": "sk-ds",
                                "baseUrl": "https://api.deepseek.com",
                                "textModel": "deepseek-chat",
                                "savedModels": [
                                    {
                                        "id": "deepseek-chat",
                                        "capabilities": ["text", "thinking"],
                                        "thinkingControl": "effortLevels",
                                        "supportedEfforts": ["low", "high"],
                                    }
                                ],
                            }
                        ],
                        "binding": {"chatProviderId": "ds", "chatModelId": "deepseek-chat"},
                        "thinking": {"thinkingMode": "off", "thinkingEffort": "high"},
                    }
                ),
            )
        )
        db.commit()
        db.close()

        with patch("httpx.AsyncClient.stream", fake_stream):
            # 1) 不带 override → 使用 profile 的 thinkingMode=off
            r1 = client.post(
                "/api/v1/ai/ask",
                json={"query": "什么是多币种", "locale": "zh"},
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r1.status_code == 200, r1.text
            # 2) 带请求级 override → thinking_mode=on, thinking_effort=low
            r2 = client.post(
                "/api/v1/ai/ask",
                json={
                    "query": "什么是多币种",
                    "locale": "zh",
                    "thinking_mode": "on",
                    "thinking_effort": "low",
                },
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r2.status_code == 200, r2.text

        assert sent_payloads[0]["thinking"] == {"type": "disabled"}
        assert "reasoning_effort" not in sent_payloads[0]
        assert sent_payloads[1]["thinking"] == {"type": "enabled"}
        assert sent_payloads[1]["reasoning_effort"] == "low"
    finally:
        app.dependency_overrides.clear()


def test_parse_tx_text_uses_text_provider_independently_of_chat_and_defaults_bookkeeping_off():
    """parse-tx-text 使用 textProviderId/textModelId（独立于 chatProviderId），且默认关思考。"""
    sent_payloads: list[tuple[str, dict]] = []

    async def fake_post(self, url, headers=None, json=None, **_):
        sent_payloads.append((url, dict(json or {})))
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": '{"tx_drafts":[{"type":"expense","amount":25,"note":"午饭"}]}'
                        }
                    }
                ]
            },
        )

    client = _make_client()
    try:
        token, uid = _register_and_token(client, "tx-split@test.com")
        db = next(app.dependency_overrides[get_db]())
        db.add(
            UserProfile(
                user_id=uid,
                ai_config_json=json.dumps(
                    {
                        "providers": [
                            {
                                "id": "ds",
                                "templateId": "deepseek",
                                "apiKey": "sk-ds",
                                "baseUrl": "https://api.deepseek.com",
                                "textModel": "deepseek-chat",
                            },
                            {
                                "id": "bailian",
                                "templateId": "aliyun_bailian",
                                "apiKey": "sk-bl",
                                "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                                "textModel": "qwen-plus",
                                "visionModel": "qwen-vl-plus",
                            },
                        ],
                        "binding": {
                            "chatProviderId": "ds",
                            "chatModelId": "deepseek-chat",
                            "textProviderId": "bailian",
                            "textModelId": "qwen-plus",
                            "visionProviderId": "bailian",
                            "visionModelId": "qwen-vl-plus",
                        },
                        # 未显式设置 thinking → bookkeepingThinkingMode 默认 "off"
                    }
                ),
            )
        )
        db.commit()
        db.close()

        with patch("httpx.AsyncClient.post", fake_post):
            r_text = client.post(
                "/api/v1/ai/parse-tx-text",
                json={"text": "午饭 25", "locale": "zh"},
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r_text.status_code == 200, r_text.text

            r_img = client.post(
                "/api/v1/ai/parse-tx-image",
                files={"image": ("bill.jpg", io.BytesIO(b"fakejpeg"), "image/jpeg")},
                data={"locale": "zh"},
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r_img.status_code == 200, r_img.text

        # 文字记账走了 bailian + qwen-plus，而非 chat 绑定的 ds + deepseek-chat
        assert sent_payloads[0][0] == "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
        assert sent_payloads[0][1]["model"] == "qwen-plus"
        assert sent_payloads[0][1]["enable_thinking"] is False

        # 图片记账走了 bailian + qwen-vl-plus（已知预设下 unsupported，不误发 enable_thinking）
        assert sent_payloads[1][1]["model"] == "qwen-vl-plus"
        assert "enable_thinking" not in sent_payloads[1][1]
    finally:
        app.dependency_overrides.clear()


def test_stream_chat_completion_strips_thinking_and_sanitizes_errors():
    """流式调用同样支持自适应剥离 thinking 参数，且失败错误文案脱敏。"""
    calls: list[dict] = []

    class FakeResp:
        def __init__(self, status_code: int, body: str = "", lines: list[str] | None = None):
            self.status_code = status_code
            self._body = body
            self._lines = lines or []

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def aread(self):
            return self._body.encode("utf-8")

        async def aiter_lines(self):
            for ln in self._lines:
                yield ln

    def fake_stream(self, method, url, headers=None, json=None, **_):
        calls.append(dict(json or {}))
        if json and "thinking" in json:
            return FakeResp(400, '{"error":{"message":"thinking parameter unsupported"}}')
        return FakeResp(
            200,
            lines=[
                'data: {"choices":[{"delta":{"content":"OK"}}]}',
                "data: [DONE]",
            ],
        )

    cfg = ChatProviderConfig(
        provider_id="ds",
        base_url="https://api.deepseek.com",
        api_key="sk-x",
        model="deepseek-chat",
        thinking_wire_style="thinkingObject",
        thinking_control="toggle",
        thinking_mode="on",
        is_known_preset=True,
    )

    async def collect() -> str:
        chunks = []
        async for part in stream_chat_completion(
            config=cfg, messages=[{"role": "user", "content": "hi"}]
        ):
            chunks.append(part)
        return "".join(chunks)

    with patch("httpx.AsyncClient.stream", fake_stream):
        assert asyncio.run(collect()) == "OK"
    assert len(calls) == 2
    assert "thinking" in calls[0]
    assert "thinking" not in calls[1]

    # 校验流式报错也会清洗受限品牌词
    def fake_stream_err(self, method, url, headers=None, json=None, **_):
        return FakeResp(401, '{"error":"OpenAI key invalid at api.openai.com"}')

    with patch("httpx.AsyncClient.stream", fake_stream_err):
        with pytest.raises(ChatProviderError) as exc_info:
            asyncio.run(collect())
    assert not _EXCLUDED_RE.search(str(exc_info.value)), str(exc_info.value)


def test_call_chat_json_sanitizes_upstream_error_message():
    async def fake_post(self, url, **_):
        return httpx.Response(500, text="OpenRouter failed forwarding gpt-4o to api.openai.com")

    cfg = ChatProviderConfig(
        provider_id="p1",
        base_url="https://example.cn/v1",
        api_key="sk-x",
        model="qwen-plus",
    )
    with patch("httpx.AsyncClient.post", fake_post):
        with pytest.raises(ChatProviderError) as exc_info:
            asyncio.run(call_chat_json(config=cfg, messages=[{"role": "user", "content": "hi"}]))
    assert not _EXCLUDED_RE.search(str(exc_info.value)), str(exc_info.value)


# ── 6. 失效绑定模型回退与 URL 校验 ───────────────────────────────────────


def test_stale_bound_model_falls_back_to_active_provider_models():
    """删除或替换 savedModels 中已绑定模型后，后端忽略失效 *ModelId 并回退，避免状态分裂。"""
    user = SimpleNamespace(id="u-1")
    provider_ds = {
        "id": "ds",
        "apiKey": "sk-ds",
        "baseUrl": "https://api.deepseek.com",
        "textModel": "deepseek-chat",
        "savedModels": [
            {"id": "deepseek-chat", "capabilities": ["text", "chatTools", "thinking"]},
            {"id": "qwen-vl-plus", "capabilities": ["vision"]},
        ],
    }

    assert provider_has_model_for_kind(provider_ds, "deepseek-chat", "chat") is True
    assert provider_has_model_for_kind(provider_ds, "deepseek-reasoner", "chat") is False
    assert provider_has_model_for_kind(provider_ds, "qwen-vl-plus", "text") is False
    assert provider_has_model_for_kind(provider_ds, "qwen-vl-plus", "vision") is True

    # 1) chatModelId 已被删除 → 回退至 textModel / savedModels 首个文本模型
    assert resolve_model_for_kind(provider_ds, "chat", "deepseek-reasoner") == "deepseek-chat"
    # 2) textModelId 指向仅支持 vision 的模型 → 回退至 deepseek-chat
    assert resolve_model_for_kind(provider_ds, "text", "qwen-vl-plus") == "deepseek-chat"
    # 3) visionModelId 已被删除 → 回退至 savedModels 首个 vision 模型
    assert resolve_model_for_kind(provider_ds, "vision", "deleted-vl") == "qwen-vl-plus"
    # 4) speechModelId 已被删除且无可用语音模型 → 返回空字符串
    assert resolve_model_for_kind(provider_ds, "speech", "deleted-asr") == ""

    profile = _profile_with(
        {
            "providers": [provider_ds],
            "binding": {
                "chatProviderId": "ds",
                "chatModelId": "deepseek-reasoner",
                "textProviderId": "ds",
                "textModelId": "qwen-vl-plus",
                "visionProviderId": "ds",
                "visionModelId": "deleted-vl",
                "speechProviderId": "ds",
                "speechModelId": "deleted-asr",
            },
        }
    )

    assert resolve_chat_provider(user, profile).model == "deepseek-chat"
    assert resolve_text_provider(user, profile).model == "deepseek-chat"
    assert resolve_vision_provider(user, profile).model == "qwen-vl-plus"
    with pytest.raises(NoChatProviderError):
        _resolve_provider_by_kind(profile, kind="speech")


def test_stale_bound_model_legacy_only_and_binding_only_compat():
    """仅旧字段时忽略失效绑定并回退；既无 savedModels 也无旧字段时兼容旧行为沿用 bound_model_id。"""
    user = SimpleNamespace(id="u-1")

    legacy_only_profile = _profile_with(
        {
            "providers": [
                {
                    "id": "zhipu_glm",
                    "apiKey": "sk-z",
                    "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
                    "textModel": "glm-4-flash",
                }
            ],
            "binding": {"chatProviderId": "zhipu_glm", "chatModelId": "deleted-glm"},
        }
    )
    assert resolve_chat_provider(user, legacy_only_profile).model == "glm-4-flash"

    binding_only_profile = _profile_with(
        {
            "providers": [
                {
                    "id": "custom_p",
                    "apiKey": "sk-c",
                    "baseUrl": "https://selfhosted.example.cn/v1",
                }
            ],
            "binding": {"chatProviderId": "custom_p", "chatModelId": "custom-model-v1"},
        }
    )
    assert resolve_chat_provider(user, binding_only_profile).model == "custom-model-v1"


def test_validate_provider_base_url_allows_loopback_and_lan_and_blocks_ssrf_and_injection():
    for good in (
        "https://api.deepseek.com",
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "http://127.0.0.1:11434/v1",
        "http://localhost:8080/v1",
        "http://[::1]:11434/v1",
        "http://192.168.1.50:8000/v1",
        "http://10.0.0.8:8000/v1",
        "http://172.16.0.9:8000/v1",
    ):
        ok, err = validate_provider_base_url(good)
        assert ok is True, f"{good} should be allowed, got: {err}"

    for bad in (
        "",
        "ftp://example.com/v1",
        "https://example.com/v1?x=1",
        "https://example.com/v1?",
        "https://example.com/v1#frag",
        "https://example.com/v1#",
        "https://example.com/v1;param=1",
        "https://user:pass@example.com/v1",
        "https://@example.com/v1",
        "http://169.254.169.254/latest/meta-data",
        "http://169.254.0.1/v1",
        "http://100.100.100.200/latest/meta-data",
        "http://[fd00:ec2::254]/latest/meta-data",
        "http://[fe80::1]/v1",
        "http://0.0.0.0:8000/v1",
        "http://[::]:8000/v1",
        "http://[::ffff:169.254.169.254]/v1",
        "http://metadata.google.internal/computeMetadata/v1",
    ):
        ok, _ = validate_provider_base_url(bad)
        assert ok is False, f"{bad} must be rejected"

    # 域名通过 DNS 解析出受禁元数据地址时同样拦截
    def fake_getaddrinfo(host, port, *args, **kwargs):
        return [(2, 1, 6, "", ("169.254.169.254", port))]

    with patch("src.services.ai.presets.socket.getaddrinfo", side_effect=fake_getaddrinfo):
        ok, _ = validate_provider_base_url("https://rebind.example.test/v1")
        assert ok is False

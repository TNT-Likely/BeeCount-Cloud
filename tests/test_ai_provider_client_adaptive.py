"""自适应参数剥离单元测试(issue #312)。

覆盖真实记账解析路径 `call_chat_json` 与 `_rejected_param` 的分类逻辑:
推理模型(kimi-k2.5 / o1 / o3 / R1)锁 temperature → 被拒时摘掉重发,无需真实 key。
"""
from __future__ import annotations

import asyncio
from unittest.mock import patch

import httpx

from src.services.ai.provider_client import (
    ChatProviderConfig,
    _rejected_param,
    call_chat_json,
)

_MOONSHOT_TEMP_ERR = (
    '{"error":{"message":"invalid temperature: only 1 is allowed for this model",'
    '"type":"invalid_request_error"}}'
)


# ──────────────── _rejected_param 分类 ────────────────


def test_rejected_param_structured_error_param():
    """OpenAI/o1/o3 错误体直接给 error.param。"""
    body = '{"error":{"param":"temperature","message":"unsupported value","code":"unsupported_value"}}'
    assert _rejected_param({"temperature": 0.2, "model": "o1"}, 400, body) == "temperature"


def test_rejected_param_text_fallback_moonshot():
    """Moonshot 不给 param,扫文案点名了哪个我们发出去的键。"""
    assert _rejected_param({"temperature": 0.2, "model": "kimi-k2.5"}, 400, _MOONSHOT_TEMP_ERR) == "temperature"


def test_rejected_param_never_strips_required_key():
    """'model not found' 含 'model',但 model 是必须键 → 不摘,返回 None。"""
    assert _rejected_param({"model": "missing", "messages": []}, 404, '{"error":"model not found"}') is None


def test_rejected_param_non_param_error_returns_none():
    """错误没点名我们发的任何可丢键 → None,交给上层照常报错。"""
    assert _rejected_param({"temperature": 0.2, "model": "x"}, 429, '{"error":"rate limited"}') is None


def test_rejected_param_success_status_returns_none():
    assert _rejected_param({"temperature": 0.2}, 200, "") is None


def test_rejected_param_response_format():
    """同一机制覆盖 response_format 不被支持的 provider。"""
    body = '{"error":{"message":"response_format is not supported by this model"}}'
    payload = {"model": "x", "messages": [], "response_format": {"type": "json_object"}}
    assert _rejected_param(payload, 400, body) == "response_format"


# ──────────────── call_chat_json 真实解析路径 ────────────────


def test_call_chat_json_strips_temperature_and_succeeds():
    """带温度 → 400 → 摘温度重发 → 返回解析好的 JSON。"""
    calls: list[dict | None] = []

    async def fake_post(self, url, headers=None, json=None, **_):
        calls.append(dict(json) if json else None)
        if json is not None and "temperature" in json:
            return httpx.Response(400, text=_MOONSHOT_TEMP_ERR)
        return httpx.Response(
            200, json={"choices": [{"message": {"content": '{"ok": true}'}}]}
        )

    cfg = ChatProviderConfig(
        provider_id="p1",
        base_url="https://api.moonshot.cn/v1",
        api_key="sk-x",
        model="kimi-k2.5",
    )
    with patch("httpx.AsyncClient.post", fake_post):
        result = asyncio.run(
            call_chat_json(config=cfg, messages=[{"role": "user", "content": "hi"}])
        )

    assert result == {"ok": True}
    assert len(calls) == 2                       # 带温度→被拒,不带温度→成功
    assert "temperature" in calls[0]
    assert "temperature" not in calls[1]


def test_rejected_param_prefers_longest_key_match():
    """enable_thinking 与 thinking 同时存在时优先精确命中更长键名，不误摘 thinking。"""
    payload = {
        "model": "qwen-plus",
        "messages": [],
        "thinking": {"type": "disabled"},
        "enable_thinking": False,
        "reasoning_effort": "low",
    }
    assert (
        _rejected_param(payload, 400, '{"error":{"message":"unknown field enable_thinking"}}')
        == "enable_thinking"
    )
    assert (
        _rejected_param(payload, 400, '{"error":{"message":"invalid reasoning_effort value"}}')
        == "reasoning_effort"
    )


def test_rejected_param_detects_human_phrased_thinking_rejections():
    """自然语言形式的 reasoning effort / enable thinking / thinking 拒收都能识别。"""
    assert (
        _rejected_param(
            {"model": "m", "messages": [], "reasoning_effort": "low"},
            400,
            '{"error":{"message":"Reasoning effort is not supported for this model"}}',
        )
        == "reasoning_effort"
    )
    assert (
        _rejected_param(
            {"model": "m", "messages": [], "enable_thinking": False},
            422,
            '{"error":{"message":"Enable thinking toggle is unsupported"}}',
        )
        == "enable_thinking"
    )
    assert (
        _rejected_param(
            {"model": "m", "messages": [], "thinking": {"type": "disabled"}},
            400,
            '{"error":{"message":"This model does not support reasoning mode"}}',
        )
        == "thinking"
    )


def test_call_chat_json_strips_rejected_thinking_params():
    """上游拒绝 reasoning_effort / enable_thinking 时自适应剥离并成功返回。"""
    calls: list[dict] = []

    async def fake_post(self, url, headers=None, json=None, **_):
        calls.append(dict(json or {}))
        if json and "reasoning_effort" in json:
            return httpx.Response(400, text='{"error":{"message":"reasoning_effort unsupported"}}')
        if json and "enable_thinking" in json:
            return httpx.Response(400, text='{"error":{"message":"enable_thinking unsupported"}}')
        return httpx.Response(
            200, json={"choices": [{"message": {"content": '{"tx_drafts": []}'}}]}
        )

    cfg = ChatProviderConfig(
        provider_id="custom_1",
        base_url="https://custom.example.cn/v1",
        api_key="sk-x",
        model="custom-model",
        thinking_wire_style="enableThinkingBool",
        thinking_control="effortLevels",
        supported_efforts=("low", "high"),
        thinking_mode="on",
        thinking_effort="low",
    )
    with patch("httpx.AsyncClient.post", fake_post):
        result = asyncio.run(
            call_chat_json(config=cfg, messages=[{"role": "user", "content": "hi"}])
        )

    assert result == {"tx_drafts": []}
    assert len(calls) == 3
    assert calls[0]["enable_thinking"] is True
    assert calls[0]["reasoning_effort"] == "low"
    assert "reasoning_effort" not in calls[1]
    assert "enable_thinking" in calls[1]
    assert "enable_thinking" not in calls[2]

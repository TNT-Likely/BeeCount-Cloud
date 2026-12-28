"""Provider client — 解析 user.ai_config_json 拿服务商/模型配置 + 调用标准聊天接口 API。

跟 mobile lib/ai/providers/ai_provider_config.dart 的 schema 对齐:

    ai_config = {
        "providers": [
            {
                "id": "zhipu_glm",
                "apiKey": "sk-xxx",
                "baseUrl": "https://open.bigmodel.cn/api/paas/v4",
                "textModel": "glm-4-flash",
                "visionModel": "glm-4v-flash",
                "templateId": "zhipu_glm",
                "protocol": "zhipu",
                "savedModels": [...],
                ...
            }
        ],
        "binding": {
            "chatProviderId": "deepseek",
            "chatModelId": "deepseek-chat",
            "textProviderId": "zhipu_glm",
            "textModelId": "glm-4-flash",
            "visionProviderId": "zhipu_glm",
            "visionModelId": "glm-4v-flash",
            ...
        },
        "thinking": {
            "thinkingMode": "followModel",
            "thinkingEffort": "high",
            "bookkeepingThinkingMode": "off",
        }
    }
"""
from __future__ import annotations

import json
import logging
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

import httpx

from ...config import get_settings
from ...models import User, UserProfile
from .presets import (
    ON_DEVICE_PROVIDER_ID,
    UNAVAILABLE_PROVIDER_MESSAGE,
    VALID_THINKING_EFFORTS,
    VALID_THINKING_MODES,
    build_thinking_params,
    find_saved_model,
    first_saved_model_for_kind,
    infer_thinking_control,
    is_model_allowed,
    is_provider_unavailable,
    resolve_protocol,
    resolve_template,
    sanitize_error_message,
    thinking_wire_style_for,
)

logger = logging.getLogger(__name__)


# Embedding(server-side,跟 build 时同步配置) ──────────────────────────────


class EmbeddingNotConfiguredError(RuntimeError):
    """Server 没配 EMBEDDING_API_KEY — A1 endpoint 直接 503,管理员必须配。"""


async def embed_query(query: str) -> list[float]:
    """server-side 把用户问题 embed 成向量。用 server 持有的 key,不消耗用户配额。

    配置走 src/config.py Settings(读 .env 文件)。部署者在 .env 里设
    `EMBEDDING_API_KEY=...`,无需启动时传 env var。
    """
    settings = get_settings()
    if not settings.embedding_api_key:
        raise EmbeddingNotConfiguredError(
            "EMBEDDING_API_KEY 未配置;请在 .env 文件或环境变量设置向量模型服务密钥"
        )
    async with httpx.AsyncClient(
        timeout=settings.embedding_timeout,
        verify=settings.ai_http_verify_ssl,
    ) as client:
        resp = await client.post(
            f"{settings.embedding_base_url.rstrip('/')}/embeddings",
            headers={"Authorization": f"Bearer {settings.embedding_api_key}"},
            json={"model": settings.embedding_model, "input": query},
        )
        resp.raise_for_status()
        data = resp.json()
    embedding = data["data"][0]["embedding"]
    if not isinstance(embedding, list):
        raise RuntimeError("embedding API 返回 shape 异常")
    return [float(x) for x in embedding]


# Chat / Text / Vision / Speech provider 解析 ────────────────────────────────


@dataclass(frozen=True)
class ChatProviderConfig:
    """从 user.ai_config_json 解析出的 provider 与思考参数配置。"""

    provider_id: str
    base_url: str
    api_key: str
    model: str
    name: str | None = None
    template_id: str | None = None
    protocol: str = "standardChat"
    thinking_wire_style: str = "enableThinkingBool"
    thinking_control: str = "unsupported"
    supported_efforts: tuple[str, ...] = ()
    thinking_mode: str = "followModel"
    thinking_effort: str = "high"
    is_known_preset: bool = False
    explicitly_unsupported_thinking: bool = False


class ChatProviderError(RuntimeError):
    """通用 provider 调用失败。"""


class NoChatProviderError(ChatProviderError):
    """用户没配 / binding 找不到 — 前端显示 fallback 提示。"""


def resolve_chat_provider(user: User, profile: UserProfile | None) -> ChatProviderConfig:
    """从 user profile 拿 chat provider 配置（优先 chatProviderId，未配回退 textProviderId）。"""
    return _resolve_provider_by_kind(profile, kind="chat")


def resolve_text_provider(user: User, profile: UserProfile | None) -> ChatProviderConfig:
    """从 user profile 拿 text 记账 provider 配置（独立使用 textProviderId + bookkeepingThinkingMode）。"""
    return _resolve_provider_by_kind(profile, kind="text")


class NoVisionProviderError(ChatProviderError):
    """用户没绑 vision 模型 — B2 截图记账专用 fallback。"""


def resolve_vision_provider(user: User, profile: UserProfile | None) -> ChatProviderConfig:
    """从 user profile 拿 vision provider 配置(用 visionProviderId + visionModelId/visionModel)。

    没配 → NoVisionProviderError(让前端跳官网 / 引导去配置)。
    """
    return _resolve_provider_by_kind(
        profile,
        kind="vision",
        not_found_exc=NoVisionProviderError,
    )


def _clean_str(val: Any) -> str:
    return val.strip() if isinstance(val, str) else ""


def _resolve_provider_by_kind(
    profile: UserProfile | None,
    *,
    kind: str,  # "chat" | "text" | "vision" | "speech"
    not_found_exc: type[ChatProviderError] = NoChatProviderError,
) -> ChatProviderConfig:
    """4 场景统一的 provider 解析：支持新旧 schema、savedModels、国内合规与思考配置。"""
    if kind not in ("chat", "text", "vision", "speech"):
        raise ValueError(f"unsupported provider kind: {kind!r}")

    if profile is None or not profile.ai_config_json:
        raise not_found_exc(f"user has no ai_config (kind={kind})")

    try:
        cfg = json.loads(profile.ai_config_json)
    except (ValueError, TypeError) as exc:
        raise not_found_exc(f"ai_config_json invalid JSON: {exc}") from exc

    if not isinstance(cfg, dict):
        raise not_found_exc("ai_config not a dict")

    raw_binding = cfg.get("binding")
    binding: dict[str, Any] = raw_binding if isinstance(raw_binding, dict) else {}
    raw_thinking = cfg.get("thinking")
    thinking: dict[str, Any] = raw_thinking if isinstance(raw_thinking, dict) else {}

    if kind == "chat":
        chat_pid = _clean_str(binding.get("chatProviderId"))
        if chat_pid:
            provider_id = chat_pid
            bound_model_id = _clean_str(binding.get("chatModelId"))
        else:
            provider_id = _clean_str(binding.get("textProviderId"))
            bound_model_id = _clean_str(binding.get("textModelId"))
        legacy_model_key = "textModel"
        binding_desc = "chatProviderId/textProviderId"
    elif kind == "text":
        provider_id = _clean_str(binding.get("textProviderId"))
        bound_model_id = _clean_str(binding.get("textModelId"))
        legacy_model_key = "textModel"
        binding_desc = "textProviderId"
    elif kind == "vision":
        provider_id = _clean_str(binding.get("visionProviderId"))
        bound_model_id = _clean_str(binding.get("visionModelId"))
        legacy_model_key = "visionModel"
        binding_desc = "visionProviderId"
    else:
        provider_id = _clean_str(binding.get("speechProviderId"))
        bound_model_id = _clean_str(binding.get("speechModelId"))
        legacy_model_key = "audioModel"
        binding_desc = "speechProviderId"

    if not provider_id:
        raise not_found_exc(f"{binding_desc} not bound")

    if provider_id == ON_DEVICE_PROVIDER_ID:
        raise not_found_exc("on-device provider is unavailable on cloud")

    raw_providers = cfg.get("providers")
    providers: list[Any] = raw_providers if isinstance(raw_providers, list) else []
    matched: dict[str, Any] | None = None
    for p in providers:
        if isinstance(p, dict) and p.get("id") == provider_id:
            matched = p
            break
    if matched is None:
        raise not_found_exc(f"provider {sanitize_error_message(provider_id)!r} not found")

    protocol = resolve_protocol(matched)
    if protocol == "onDevice":
        raise not_found_exc("on-device provider is unavailable on cloud")

    if is_provider_unavailable(matched):
        raise not_found_exc(UNAVAILABLE_PROVIDER_MESSAGE)

    api_key = _clean_str(matched.get("apiKey"))
    base_url = _clean_str(matched.get("baseUrl"))
    model = (
        bound_model_id
        or _clean_str(matched.get(legacy_model_key))
        or first_saved_model_for_kind(matched, kind)
    )

    if not api_key:
        raise not_found_exc(f"provider {provider_id!r} apiKey empty")
    if not base_url:
        raise not_found_exc(f"provider {provider_id!r} baseUrl empty")
    if not model:
        raise not_found_exc(f"provider {provider_id!r} {legacy_model_key} empty")
    if not is_model_allowed(model):
        raise not_found_exc(UNAVAILABLE_PROVIDER_MESSAGE)

    template = resolve_template(
        template_id=matched.get("templateId"),
        provider_id=provider_id,
        base_url=base_url,
    )
    is_known_preset = template is not None and not template.is_custom
    wire_style = thinking_wire_style_for(matched)
    thinking_control, supported_efforts = infer_thinking_control(matched, model)
    saved_entry = find_saved_model(matched, model)
    explicitly_unsupported = bool(
        saved_entry is not None and saved_entry.get("thinkingControl") == "unsupported"
    )

    if kind == "chat":
        raw_mode = thinking.get("thinkingMode")
        thinking_mode = raw_mode if raw_mode in VALID_THINKING_MODES else "followModel"
        raw_effort = thinking.get("thinkingEffort")
        thinking_effort = raw_effort if raw_effort in VALID_THINKING_EFFORTS else "high"
    elif kind in ("text", "vision"):
        raw_mode = thinking.get("bookkeepingThinkingMode")
        thinking_mode = raw_mode if raw_mode in VALID_THINKING_MODES else "off"
        thinking_effort = "high"
    else:
        thinking_mode = "followModel"
        thinking_effort = "high"

    return ChatProviderConfig(
        provider_id=provider_id,
        base_url=base_url.rstrip("/"),
        api_key=api_key,
        model=model,
        name=matched.get("name"),
        template_id=_clean_str(matched.get("templateId")) or (template.id if template else None),
        protocol=protocol,
        thinking_wire_style=wire_style,
        thinking_control=thinking_control,
        supported_efforts=supported_efforts,
        thinking_mode=thinking_mode,
        thinking_effort=thinking_effort,
        is_known_preset=is_known_preset,
        explicitly_unsupported_thinking=explicitly_unsupported,
    )


def _thinking_params_for_config(
    config: ChatProviderConfig,
    *,
    thinking_mode: str | None = None,
    thinking_effort: str | None = None,
) -> dict[str, Any]:
    effective_mode = thinking_mode if thinking_mode is not None else config.thinking_mode
    effective_effort = thinking_effort if thinking_effort is not None else config.thinking_effort
    return build_thinking_params(
        provider_dict=None,
        model_id=config.model,
        mode=effective_mode,
        effort=effective_effort,
        thinking_control=config.thinking_control,
        supported_efforts=config.supported_efforts,
        thinking_wire_style=config.thinking_wire_style,
        is_known_preset=config.is_known_preset,
        explicitly_unsupported=config.explicitly_unsupported_thinking,
        protocol=config.protocol,
    )


def get_user_custom_prompt(profile: UserProfile | None, key: str) -> str | None:
    """从 user.ai_config_json 读自定义 prompt template。

    key 是 ai_config_json 里的字段名:
    - `parseTxImagePrompt` — B2 截图
    - `parseTxTextPrompt` — B3 文本
    没有就返 None,server 用 default。**第一期 web UI 不暴露编辑入口**,留给 mobile
    端同步过来的 hook(避免两端配冲突)。
    """
    if profile is None or not profile.ai_config_json:
        return None
    try:
        cfg = json.loads(profile.ai_config_json)
    except (ValueError, TypeError):
        return None
    if not isinstance(cfg, dict):
        return None
    val = cfg.get(key)
    if isinstance(val, str) and val.strip():
        return val
    return None


# JSON-mode chat call(非 streaming,B2/B3 用) ─────────────────────────────


_JSON_BLOCK_RE = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL)
_FIRST_OBJECT_RE = re.compile(r"\{.*\}", re.DOTALL)


def _try_parse_json(raw: str) -> dict | list | None:
    """从 LLM 原始输出抽 JSON 值。

    抽取本身允许 dict / list / 用 ```json``` 代码块包裹 — 这是「LLM 输出文本
    格式」的鲁棒,跟 schema 验证是两件事。schema 严格性由 caller 的
    `_normalize_drafts` 强制(必须 `{"tx_drafts": [...]}`),不在 parser 兼容。
    """
    if not raw:
        return None
    # 1. 直接 try
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, (dict, list)):
            return parsed
    except (ValueError, TypeError):
        pass
    # 2. ```json ... ``` 代码块
    m = _JSON_BLOCK_RE.search(raw)
    if m:
        try:
            parsed = json.loads(m.group(1).strip())
            if isinstance(parsed, (dict, list)):
                return parsed
        except (ValueError, TypeError):
            pass
    # 3. 第一个 { ... } 块兜底(主要给「LLM 输出含前后缀解释文字」)
    m = _FIRST_OBJECT_RE.search(raw)
    if m:
        try:
            return json.loads(m.group(0))
        except (ValueError, TypeError):
            pass
    return None


class JsonParseFailedError(ChatProviderError):
    """LLM 输出无法解析为 JSON,重试后仍失败。带上 raw_content 给排查。"""

    def __init__(self, message: str, *, raw_content: str = ""):
        super().__init__(message)
        self.raw_content = raw_content


# 自适应参数剥离 ────────────────────────────────────────────────────────────
#
# 不同模型对标准聊天接口参数有不同约束:推理模型(kimi-k2.5 / DeepSeek-R1 等)
# 可能锁定 temperature 或不接受部分思考开关 / response_format。
# 与其按模型写死兼容分支,不如「听上游报错动态适配」:上游因某个可选参数报错时
# 会点名该参数,我们照它说的摘掉后重发。

# 结构上必须保留的键;其余键(temperature / top_p / response_format / thinking /
# enable_thinking / reasoning_effort / max_tokens …)被上游拒绝时摘掉重发。
_REQUIRED_KEYS = frozenset({"model", "messages", "stream"})
# 防止异常网关让我们无限摘参数空转
_MAX_PARAM_STRIPS = 4


def _rejected_param(payload: dict, status_code: int, body: str) -> str | None:
    """上游因「参数不合法」报错时,返回它点名的那个参数(且必须是我们发出去的可丢键)。

    优先结构化 error.param(部分网关错误体直接给 ``"param": "temperature"``);
    没有该字段(Moonshot 那种 ``invalid temperature: only 1 is allowed for this model``)
    就按候选键长度降序扫错误文案（避免 `thinking` 抢先匹配 `enable_thinking`），
    再对思考/推理相关自然语言报错做兜底匹配。

    返回 None = 不是参数问题 / 点名的是必须键 / 没的可摘了 → 交给上层照常报错。
    """
    if status_code < 400:
        return None
    # 1) 结构化:{"error": {"param": "temperature", ...}}
    try:
        err = json.loads(body).get("error")
        if isinstance(err, dict):
            param = err.get("param")
            if isinstance(param, str) and param in payload and param not in _REQUIRED_KEYS:
                return param
    except (ValueError, TypeError, AttributeError):
        pass
    # 2) 文案兜底:按候选可选键长度降序匹配
    low = body.lower()
    candidate_keys = sorted(
        (key for key in payload if key not in _REQUIRED_KEYS),
        key=len,
        reverse=True,
    )
    for key in candidate_keys:
        if key.lower() in low:
            return key
    # 3) 思考/推理参数的自然语言报错兜底
    if status_code in (400, 422):
        if "reasoning_effort" in payload and (
            "reasoning effort" in low or "reasoning_effort" in low
        ):
            return "reasoning_effort"
        if "enable_thinking" in payload and (
            "enable thinking" in low or "thinking" in low
        ):
            return "enable_thinking"
        if "thinking" in payload and ("thinking" in low or "reasoning" in low):
            return "thinking"
    return None


async def _post_chat_adaptive(
    client: httpx.AsyncClient, url: str, headers: dict, payload: dict,
) -> httpx.Response:
    """POST /chat/completions;若上游因某个可选参数报 4xx,摘掉它重发,最多 _MAX_PARAM_STRIPS 次。

    普通模型:参数都合法 → 一次成功,行为完全不变。
    推理模型:温度或思考参数被拒 → 摘掉 → 用模型默认值,通过。

    只在「拿到响应且是参数类错误」时重试;超时 / 网络异常照常向上抛(由调用方处理)。
    """
    payload = dict(payload)  # 不改调用方的 dict
    resp = await client.post(url, headers=headers, json=payload)
    for _ in range(_MAX_PARAM_STRIPS):
        if resp.status_code < 400:
            return resp
        param = _rejected_param(payload, resp.status_code, resp.text)
        if param is None:
            return resp  # 不是参数问题 / 没的可摘 → 原样返回,交给上层报错
        logger.info(
            "ai.param_stripped param=%s model=%s status=%d",
            param, payload.get("model"), resp.status_code,
        )
        # 重建(而非 in-place pop):每次 POST 用独立 dict,不改已发出去的引用
        payload = {k: v for k, v in payload.items() if k != param}
        resp = await client.post(url, headers=headers, json=payload)
    return resp  # 摘到上限仍失败,返回最后一次让上层报错


async def call_chat_json(
    *,
    config: ChatProviderConfig,
    messages: list[dict[str, object]],
    timeout: float = 30.0,
    max_retries: int = 1,
    thinking_mode: str | None = None,
    thinking_effort: str | None = None,
) -> dict | list:
    """调标准聊天接口 /chat/completions(非 stream),返 JSON。

    重试策略:
    - attempt 0:带 `response_format={"type": "json_object"}`(部分 provider 支持,提高准确率)
    - attempt 1+:去掉 `response_format`(兼容不支持该参数的 provider,有些网关传了会卡死)
    - 都依赖 `_try_parse_json` 鲁棒抽 JSON(允许 markdown code block 包裹 / 前后缀文字)
    """
    import time

    last_exc: Exception | None = None
    url = f"{config.base_url}/chat/completions"
    headers = {
        "Authorization": f"Bearer {config.api_key}",
        "Content-Type": "application/json",
    }
    thinking_params = _thinking_params_for_config(
        config,
        thinking_mode=thinking_mode,
        thinking_effort=thinking_effort,
    )

    for attempt in range(max_retries + 1):
        # attempt 0 带 response_format;重试(解析失败 / 超时)降 temperature 并去掉
        # response_format。参数被模型拒绝(如推理模型锁 temperature、不支持 response_format
        # 或不支持思考参数)由 _post_chat_adaptive 在单次调用内自适应摘除。
        temperature = 0.2 if attempt == 0 else 0.05
        payload: dict[str, object] = {
            "model": config.model,
            "messages": messages,
            "temperature": temperature,
        }
        if attempt == 0:
            payload["response_format"] = {"type": "json_object"}
        if thinking_params:
            payload.update(thinking_params)

        t0 = time.monotonic()
        logger.info(
            "ai.call_chat_json provider=%s model=%s attempt=%d msgs=%d response_format=%s",
            config.provider_id, config.model, attempt + 1, len(messages),
            attempt == 0,
        )
        try:
            async with httpx.AsyncClient(
                timeout=timeout,
                verify=get_settings().ai_http_verify_ssl,
            ) as client:
                resp = await _post_chat_adaptive(client, url, headers, payload)
            elapsed = time.monotonic() - t0
            logger.info(
                "ai.call_chat_json done attempt=%d status=%d elapsed=%.2fs body_len=%d",
                attempt + 1, resp.status_code, elapsed, len(resp.text),
            )
            if resp.status_code >= 400:
                # 参数类 4xx 已由 _post_chat_adaptive 摘参数重试过;到这说明不是参数问题
                raise ChatProviderError(
                    sanitize_error_message(
                        f"provider {config.provider_id} returned {resp.status_code}: {resp.text[:200]}"
                    )
                )
            data = resp.json()
            content = (
                data.get("choices", [{}])[0]
                .get("message", {})
                .get("content", "")
            )
            parsed = _try_parse_json(content or "")
            if parsed is not None:
                return parsed
            last_exc = JsonParseFailedError(
                f"LLM did not return parseable JSON (attempt {attempt + 1}); "
                f"raw[:120]={content[:120]!r}",
                raw_content=content or "",
            )
            logger.warning(
                "ai.call_chat_json json parse failed attempt=%d raw=%s",
                attempt + 1, (content or "")[:300],
            )
        except httpx.TimeoutException as exc:
            elapsed = time.monotonic() - t0
            logger.warning(
                "ai.call_chat_json timeout attempt=%d elapsed=%.2fs err=%s",
                attempt + 1, elapsed, exc,
            )
            last_exc = ChatProviderError(
                sanitize_error_message(
                    f"provider {config.provider_id} timed out after {elapsed:.1f}s"
                )
            )
            # timeout 也允许 retry(下一轮去掉 response_format,某些网关吞 json_object 卡死)
            if attempt < max_retries:
                continue
            raise last_exc from exc
        except httpx.HTTPError as exc:
            elapsed = time.monotonic() - t0
            logger.warning(
                "ai.call_chat_json http error attempt=%d elapsed=%.2fs err=%s",
                attempt + 1, elapsed, exc,
            )
            raise ChatProviderError(sanitize_error_message(f"network error: {exc}")) from exc
    # 所有重试都解析失败
    raise last_exc or JsonParseFailedError("unknown JSON parse failure")


# Streaming chat ────────────────────────────────────────────────────────────


async def stream_chat_completion(
    *,
    config: ChatProviderConfig,
    messages: list[dict[str, str]],
    timeout: float = 30.0,
    thinking_mode: str | None = None,
    thinking_effort: str | None = None,
) -> AsyncIterator[str]:
    """调 provider /chat/completions stream=true,yield 增量 content。

    标准聊天接口 API:GLM / DeepSeek / 通义千问 / SiliconFlow / Kimi 等国内服务商都走同一套。
    SSE 解析:每行 `data: {...}`,看 choices[0].delta.content。`data: [DONE]` 结束。

    出错抛 ChatProviderError(不细分:对前端来说就是「AI 服务出错,请重试 / 检查 key」)。
    """
    payload: dict[str, Any] = {
        "model": config.model,
        "messages": messages,
        "stream": True,
        "temperature": 0.3,  # 低 temperature → 答案更稳,文档 QA 不需要创造性
    }
    thinking_params = _thinking_params_for_config(
        config,
        thinking_mode=thinking_mode,
        thinking_effort=thinking_effort,
    )
    if thinking_params:
        payload.update(thinking_params)

    headers = {
        "Authorization": f"Bearer {config.api_key}",
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
    }
    url = f"{config.base_url}/chat/completions"

    try:
        async with httpx.AsyncClient(
            timeout=timeout,
            verify=get_settings().ai_http_verify_ssl,
        ) as client:
            # 参数被模型拒绝(如推理模型锁 temperature 或不接受思考参数)→ 摘掉重开一次流。
            attempt_payload = dict(payload)
            for _ in range(_MAX_PARAM_STRIPS + 1):
                async with client.stream("POST", url, headers=headers, json=attempt_payload) as resp:
                    if resp.status_code >= 400:
                        body = (await resp.aread()).decode("utf-8", errors="replace")
                        param = _rejected_param(attempt_payload, resp.status_code, body)
                        if param is None:
                            raise ChatProviderError(
                                sanitize_error_message(
                                    f"provider {config.provider_id} returned {resp.status_code}: {body[:200]}"
                                )
                            )
                        logger.info(
                            "ai.stream_param_stripped param=%s model=%s status=%d",
                            param, attempt_payload.get("model"), resp.status_code,
                        )
                        attempt_payload = {
                            k: v for k, v in attempt_payload.items() if k != param
                        }
                        continue  # 摘掉该参数,重开流
                    async for line in resp.aiter_lines():
                        if not line:
                            continue
                        line = line.strip()
                        if not line.startswith("data:"):
                            continue
                        payload_str = line[len("data:"):].strip()
                        if payload_str == "[DONE]":
                            break
                        try:
                            chunk = json.loads(payload_str)
                        except (ValueError, TypeError):
                            logger.warning("ai.chat malformed SSE chunk: %s", payload_str[:80])
                            continue
                        choices = chunk.get("choices") or []
                        if not choices:
                            continue
                        delta = choices[0].get("delta") or {}
                        content = delta.get("content")
                        if content:
                            yield content
                    return  # 流正常结束
            raise ChatProviderError(
                sanitize_error_message(
                    f"provider {config.provider_id} stream failed after stripping params"
                )
            )
    except httpx.HTTPError as exc:
        raise ChatProviderError(sanitize_error_message(f"network error: {exc}")) from exc

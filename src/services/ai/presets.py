"""主流 AI 服务商预设目录（6 国内 + 5 国际）、可选国内合规过滤与思考参数协议映射。

与 BeeCount App (`lib/ai/providers/ai_provider_templates.dart` /
`ai_domestic_compliance.dart` / `ai_provider_factory.dart` /
`ai_model_discovery_service.dart`) 保持跨端对齐。
"""
from __future__ import annotations

import ipaddress
import re
import socket
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import urlparse

ProviderProtocol = Literal["standardChat", "zhipu", "onDevice"]
ProviderRegion = Literal["domestic", "international"]
ThinkingWireStyle = Literal["thinkingObject", "enableThinkingBool", "reasoningEffort", "none"]
DiscoveryStyle = Literal["standardModelsEndpoint", "endpointIdOrModels"]
ThinkingControl = Literal["unknown", "unsupported", "toggle", "effortLevels", "fixedOn"]
ThinkingEffort = Literal["low", "high", "max"]
ThinkingMode = Literal["off", "followModel", "on"]

ON_DEVICE_PROVIDER_ID = "beecount_on_device"

VALID_PROTOCOLS: frozenset[str] = frozenset({"standardChat", "zhipu", "onDevice"})
VALID_THINKING_CONTROLS: frozenset[str] = frozenset(
    {"unknown", "unsupported", "toggle", "effortLevels", "fixedOn"}
)
VALID_THINKING_MODES: frozenset[str] = frozenset({"off", "followModel", "on"})
VALID_THINKING_EFFORTS: tuple[str, ...] = ("low", "high", "max")
_VALID_EFFORT_SET: frozenset[str] = frozenset(VALID_THINKING_EFFORTS)
_CAPABILITY_ORDER: tuple[str, ...] = ("text", "chatTools", "vision", "speech", "thinking")

UNAVAILABLE_PROVIDER_MESSAGE = "当前版本暂不支持该服务或模型"


@dataclass(frozen=True)
class AIProviderTemplate:
    """单个 AI 服务商预设模板定义（仅含连接元信息，不含任何密钥或额度）。"""

    id: str
    name: str
    subtitle: str
    base_url: str
    protocol: ProviderProtocol
    thinking_wire_style: ThinkingWireStyle
    region: ProviderRegion = "domestic"
    discovery_style: DiscoveryStyle = "standardModelsEndpoint"
    default_text_model: str = ""
    default_vision_model: str = ""
    default_audio_model: str = ""
    is_custom: bool = False


# ── 11 个一线主流预设服务商（6 国内 + 5 国际）+ custom ─────────────────────

DEEPSEEK_TEMPLATE = AIProviderTemplate(
    id="deepseek",
    name="DeepSeek",
    subtitle="深度求索",
    base_url="https://api.deepseek.com",
    protocol="standardChat",
    thinking_wire_style="thinkingObject",
    region="domestic",
    default_text_model="deepseek-chat",
)

ALIYUN_BAILIAN_TEMPLATE = AIProviderTemplate(
    id="aliyun_bailian",
    name="阿里云百炼",
    subtitle="通义千问 · Qwen",
    base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
    protocol="standardChat",
    thinking_wire_style="enableThinkingBool",
    region="domestic",
    default_text_model="qwen-plus",
    default_vision_model="qwen-vl-plus",
)

SILICONFLOW_TEMPLATE = AIProviderTemplate(
    id="siliconflow",
    name="硅基流动",
    subtitle="SiliconFlow",
    base_url="https://api.siliconflow.cn/v1",
    protocol="standardChat",
    thinking_wire_style="enableThinkingBool",
    region="domestic",
    default_text_model="Qwen/Qwen3-8B",
    default_vision_model="Qwen/Qwen2.5-VL-7B-Instruct",
    default_audio_model="FunAudioLLM/SenseVoiceSmall",
)

ZHIPU_GLM_TEMPLATE = AIProviderTemplate(
    id="zhipu_glm",
    name="智谱GLM",
    subtitle="智谱开放平台 · Zhipu",
    base_url="https://open.bigmodel.cn/api/paas/v4",
    protocol="zhipu",
    thinking_wire_style="thinkingObject",
    region="domestic",
    default_text_model="glm-4-flash",
    default_vision_model="glm-4v-flash",
    default_audio_model="glm-4-voice",
)

KIMI_TEMPLATE = AIProviderTemplate(
    id="kimi",
    name="Kimi",
    subtitle="月之暗面 · Moonshot",
    base_url="https://api.moonshot.cn/v1",
    protocol="standardChat",
    thinking_wire_style="thinkingObject",
    region="domestic",
    default_text_model="kimi-k2.5",
)

VOLCENGINE_ARK_TEMPLATE = AIProviderTemplate(
    id="volcengine_ark",
    name="火山方舟",
    subtitle="豆包 · 支持接入点 ID",
    base_url="https://ark.cn-beijing.volces.com/api/v3",
    protocol="standardChat",
    thinking_wire_style="thinkingObject",
    region="domestic",
    discovery_style="endpointIdOrModels",
)

OPENAI_TEMPLATE = AIProviderTemplate(
    id="openai",
    name="OpenAI",
    subtitle="GPT · o3 / o4-mini",
    base_url="https://api.openai.com/v1",
    protocol="standardChat",
    thinking_wire_style="reasoningEffort",
    region="international",
    default_text_model="gpt-4o-mini",
    default_vision_model="gpt-4o-mini",
    default_audio_model="whisper-1",
)

GEMINI_TEMPLATE = AIProviderTemplate(
    id="gemini",
    name="Gemini",
    subtitle="Google AI",
    base_url="https://generativelanguage.googleapis.com/v1beta/openai",
    protocol="standardChat",
    thinking_wire_style="reasoningEffort",
    region="international",
    default_text_model="gemini-2.5-flash",
    default_vision_model="gemini-2.5-flash",
)

OPENROUTER_TEMPLATE = AIProviderTemplate(
    id="openrouter",
    name="OpenRouter",
    subtitle="聚合路由 · 多模型",
    base_url="https://openrouter.ai/api/v1",
    protocol="standardChat",
    thinking_wire_style="reasoningEffort",
    region="international",
    default_text_model="openai/gpt-4o-mini",
)

XAI_TEMPLATE = AIProviderTemplate(
    id="xai",
    name="xAI",
    subtitle="Grok",
    base_url="https://api.x.ai/v1",
    protocol="standardChat",
    thinking_wire_style="reasoningEffort",
    region="international",
    default_text_model="grok-3-mini",
    default_vision_model="grok-2-vision-1212",
)

GROQ_TEMPLATE = AIProviderTemplate(
    id="groq",
    name="Groq",
    subtitle="高速推理 · Llama / Whisper",
    base_url="https://api.groq.com/openai/v1",
    protocol="standardChat",
    thinking_wire_style="reasoningEffort",
    region="international",
    default_text_model="llama-3.3-70b-versatile",
    default_audio_model="whisper-large-v3-turbo",
)

CUSTOM_TEMPLATE = AIProviderTemplate(
    id="custom",
    name="自定义服务商",
    subtitle="标准聊天接口 · 自建服务",
    base_url="",
    protocol="standardChat",
    thinking_wire_style="enableThinkingBool",
    region="domestic",
    discovery_style="standardModelsEndpoint",
    is_custom=True,
)

DOMESTIC_PRESET_TEMPLATES: tuple[AIProviderTemplate, ...] = (
    DEEPSEEK_TEMPLATE,
    ALIYUN_BAILIAN_TEMPLATE,
    SILICONFLOW_TEMPLATE,
    ZHIPU_GLM_TEMPLATE,
    KIMI_TEMPLATE,
    VOLCENGINE_ARK_TEMPLATE,
)

INTERNATIONAL_PRESET_TEMPLATES: tuple[AIProviderTemplate, ...] = (
    OPENAI_TEMPLATE,
    GEMINI_TEMPLATE,
    OPENROUTER_TEMPLATE,
    XAI_TEMPLATE,
    GROQ_TEMPLATE,
)

ALL_PRESET_TEMPLATES: tuple[AIProviderTemplate, ...] = (
    *DOMESTIC_PRESET_TEMPLATES,
    *INTERNATIONAL_PRESET_TEMPLATES,
)

_PRESETS_BY_ID: dict[str, AIProviderTemplate] = {t.id: t for t in ALL_PRESET_TEMPLATES}
ALL_PROVIDER_TEMPLATES: dict[str, AIProviderTemplate] = {
    **_PRESETS_BY_ID,
    CUSTOM_TEMPLATE.id: CUSTOM_TEMPLATE,
}

_URL_TEMPLATE_HINTS: tuple[tuple[str, AIProviderTemplate], ...] = (
    ("deepseek.com", DEEPSEEK_TEMPLATE),
    ("dashscope.aliyuncs.com", ALIYUN_BAILIAN_TEMPLATE),
    ("siliconflow.cn", SILICONFLOW_TEMPLATE),
    ("bigmodel.cn", ZHIPU_GLM_TEMPLATE),
    ("moonshot.cn", KIMI_TEMPLATE),
    ("volces.com", VOLCENGINE_ARK_TEMPLATE),
    ("generativelanguage.googleapis.com", GEMINI_TEMPLATE),
    ("openai.com", OPENAI_TEMPLATE),
    ("openrouter.ai", OPENROUTER_TEMPLATE),
    ("api.x.ai", XAI_TEMPLATE),
    ("://x.ai", XAI_TEMPLATE),
    (".x.ai", XAI_TEMPLATE),
    ("groq.com", GROQ_TEMPLATE),
)


# ── 可选国内合规校验与错误信息脱敏（受 AI_DOMESTIC_ONLY 控制）───────────────

_EXCLUDED_BRAND_RE = re.compile(
    r"open[\s_.\-]*ai|chat[\s_\-]?gpt|\bgpt-(?:\d|oss\b)|whisper-1|"
    r"anthropic|claude|\bgemini\b|openrouter|\bgrok(?:[-_.\s/\d]|\b)|"
    r"(?<![a-z0-9])x[\s_.\-]*ai(?![a-z0-9])|groq",
    re.IGNORECASE,
)

_EXCLUDED_HOSTS: frozenset[str] = frozenset(
    {
        "api.openai.com",
        "openai.com",
        "api.anthropic.com",
        "anthropic.com",
        "generativelanguage.googleapis.com",
        "openrouter.ai",
        "api.openrouter.ai",
        "api.x.ai",
        "x.ai",
        "api.groq.com",
        "groq.com",
    }
)

_EXCLUDED_HOSTS_RE = re.compile(
    "|".join(re.escape(h) for h in sorted(_EXCLUDED_HOSTS, key=len, reverse=True)),
    re.IGNORECASE,
)


def _effective_domestic_only(domestic_only: bool | None = None) -> bool:
    if domestic_only is not None:
        return domestic_only
    from ...config import get_settings

    return get_settings().ai_domestic_only


def get_visible_preset_templates(
    domestic_only: bool | None = None,
) -> tuple[AIProviderTemplate, ...]:
    """按区域开关返回当前可见预设服务商目录。"""
    if _effective_domestic_only(domestic_only):
        return DOMESTIC_PRESET_TEMPLATES
    return ALL_PRESET_TEMPLATES


def contains_disallowed_brand(
    text: str | None,
    domestic_only: bool | None = None,
) -> bool:
    """判断字符串在启用国内合规模式时是否命中受限国际品牌或模型标识。"""
    if not _effective_domestic_only(domestic_only):
        return False
    if not text or not text.strip():
        return False
    return bool(_EXCLUDED_BRAND_RE.search(text))


def is_disallowed_endpoint(
    base_url: str | None,
    domestic_only: bool | None = None,
) -> bool:
    """判断服务地址在启用国内合规模式时是否指向受限国际上游域名。"""
    if not _effective_domestic_only(domestic_only):
        return False
    if not base_url or not base_url.strip():
        return False
    trimmed = base_url.strip()
    if _EXCLUDED_BRAND_RE.search(trimmed):
        return True
    parsed = urlparse(trimmed if "://" in trimmed else f"https://{trimmed}")
    host = (parsed.hostname or "").lower()
    if not host:
        return False
    for blocked in _EXCLUDED_HOSTS:
        if host == blocked or host.endswith(f".{blocked}"):
            return True
    return False


def is_model_allowed(
    model_id: str | None,
    display_name: str = "",
    domestic_only: bool | None = None,
) -> bool:
    """判断模型 ID / 显示名是否允许出现在当前目录与选择列表中。"""
    if not _effective_domestic_only(domestic_only):
        return True
    if contains_disallowed_brand(model_id, domestic_only=True):
        return False
    if display_name and contains_disallowed_brand(display_name, domestic_only=True):
        return False
    return True


def is_provider_unavailable(
    provider_dict: dict[str, Any] | None,
    domestic_only: bool | None = None,
) -> bool:
    """判断服务商配置是否属于当前模式下不可用的受限配置。"""
    if not isinstance(provider_dict, dict):
        return False
    if not _effective_domestic_only(domestic_only):
        return False
    provider_id = str(provider_dict.get("id") or "").strip()
    protocol = str(provider_dict.get("protocol") or "").strip()
    if provider_id == ON_DEVICE_PROVIDER_ID or protocol == "onDevice":
        return False

    if contains_disallowed_brand(provider_id, domestic_only=True):
        return True
    if contains_disallowed_brand(str(provider_dict.get("name") or ""), domestic_only=True):
        return True
    if contains_disallowed_brand(str(provider_dict.get("templateId") or ""), domestic_only=True):
        return True
    if is_disallowed_endpoint(str(provider_dict.get("baseUrl") or ""), domestic_only=True):
        return True

    for key in ("textModel", "visionModel", "audioModel"):
        val = str(provider_dict.get(key) or "").strip()
        if val and not is_model_allowed(val, domestic_only=True):
            return True

    saved = provider_dict.get("savedModels")
    if isinstance(saved, list):
        for entry in saved:
            if not isinstance(entry, dict):
                continue
            mid = str(entry.get("id") or "").strip()
            dname = str(entry.get("displayName") or "").strip()
            if (mid or dname) and not is_model_allowed(mid, dname, domestic_only=True):
                return True

    return False


def sanitize_error_message(
    text: str | None,
    domestic_only: bool | None = None,
) -> str:
    """清洗上游返回或异常文案；国内合规模式下替换受限品牌词与域名。"""
    if not text:
        return ""
    if not _effective_domestic_only(domestic_only):
        return text
    cleaned = _EXCLUDED_HOSTS_RE.sub("[upstream]", text)
    cleaned = _EXCLUDED_BRAND_RE.sub("[upstream]", cleaned)
    return cleaned


# ── baseUrl 注入与云元数据 SSRF 校验 ──────────────────────────────────────

_BLOCKED_METADATA_HOSTS: frozenset[str] = frozenset(
    {
        "metadata.google.internal",
        "metadata.goog",
    }
)

_BLOCKED_IP_NETWORKS: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...] = (
    ipaddress.ip_network("169.254.0.0/16"),     # AWS/GCP/Azure link-local & metadata
    ipaddress.ip_network("100.100.100.200/32"),  # 阿里云 ECS 元数据
    ipaddress.ip_network("0.0.0.0/32"),         # IPv4 未指定地址
    ipaddress.ip_network("fe80::/10"),          # IPv6 link-local
    ipaddress.ip_network("fd00:ec2::254/128"),  # AWS IPv6 metadata
    ipaddress.ip_network("::/128"),             # IPv6 未指定地址
)


def _is_blocked_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    candidates: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = [ip_obj]
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        candidates.append(ip_obj.ipv4_mapped)
    for addr in candidates:
        if any(addr in net for net in _BLOCKED_IP_NETWORKS):
            return True
    return False


def validate_provider_base_url(base_url: str | None) -> tuple[bool, str]:
    """严格校验上游服务商 baseUrl，拒绝 query/fragment/凭证注入与云元数据 SSRF。

    保留 127.0.0.1 / localhost / ::1 与常规私有 LAN 地址可用，避免影响自托管
    Ollama/vLLM 与本机隔离 QA 回环桩。
    """
    trimmed = (base_url or "").strip()
    if not trimmed:
        return (False, "baseUrl is empty")
    if any(ch.isspace() or ord(ch) < 0x20 for ch in trimmed):
        return (False, "baseUrl contains invalid characters")
    if "?" in trimmed or "#" in trimmed:
        return (False, "baseUrl must not include query or fragment")

    try:
        parsed = urlparse(trimmed)
    except ValueError:
        return (False, "invalid baseUrl")

    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return (False, "invalid baseUrl scheme")
    if parsed.params:
        return (False, "baseUrl must not include path parameters")
    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        return (False, "baseUrl must not include credentials")
    if parsed.query or parsed.fragment:
        return (False, "baseUrl must not include query or fragment")

    try:
        port = parsed.port
    except ValueError:
        return (False, "invalid baseUrl port")

    hostname = (parsed.hostname or "").strip().lower()
    if not hostname:
        return (False, "invalid baseUrl host")

    host_no_zone = hostname.split("%", 1)[0]
    try:
        ip_obj = ipaddress.ip_address(host_no_zone)
    except ValueError:
        ip_obj = None

    if ip_obj is not None:
        if _is_blocked_ip(ip_obj):
            return (False, "baseUrl host is not allowed")
        return (True, "")

    canonical_host = host_no_zone.rstrip(".")
    if not canonical_host:
        return (False, "invalid baseUrl host")
    if canonical_host in _BLOCKED_METADATA_HOSTS:
        return (False, "baseUrl host is not allowed")

    resolve_port = port or (443 if parsed.scheme == "https" else 80)
    try:
        addr_infos = socket.getaddrinfo(canonical_host, resolve_port, type=socket.SOCK_STREAM)
    except OSError:
        return (True, "")

    for info in addr_infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        raw_ip = str(sockaddr[0]).split("%", 1)[0]
        try:
            resolved_ip = ipaddress.ip_address(raw_ip)
        except ValueError:
            continue
        if _is_blocked_ip(resolved_ip):
            return (False, "baseUrl host is not allowed")

    return (True, "")


# ── 模板 / 协议 / 思考参数辅助 ────────────────────────────────────────────


def get_template(template_id: str | None) -> AIProviderTemplate | None:
    if not template_id:
        return None
    return ALL_PROVIDER_TEMPLATES.get(template_id.strip())


def resolve_template(
    template_id: str | None = None,
    provider_id: str | None = None,
    base_url: str | None = None,
) -> AIProviderTemplate | None:
    """按显式 templateId -> 预设 provider_id -> baseUrl 域名推导模板。"""
    explicit = get_template(template_id)
    if explicit is not None:
        return explicit
    pid = (provider_id or "").strip()
    if pid in _PRESETS_BY_ID:
        return _PRESETS_BY_ID[pid]
    lower_url = (base_url or "").strip().lower()
    if lower_url:
        for fragment, tpl in _URL_TEMPLATE_HINTS:
            if fragment in lower_url:
                return tpl
    return None


def resolve_protocol(provider_dict: dict[str, Any] | None) -> ProviderProtocol:
    """推导服务商协议（与 isBuiltIn 解耦，向后兼容老配置）。"""
    if not isinstance(provider_dict, dict):
        return "standardChat"
    raw = str(provider_dict.get("protocol") or "").strip()
    if raw == "standardChat":
        return "standardChat"
    if raw == "zhipu":
        return "zhipu"
    if raw == "onDevice":
        return "onDevice"
    pid = str(provider_dict.get("id") or "").strip()
    if pid == ON_DEVICE_PROVIDER_ID:
        return "onDevice"
    base_url = str(provider_dict.get("baseUrl") or "").lower()
    if pid == "zhipu_glm" or (bool(provider_dict.get("isBuiltIn")) and "bigmodel.cn" in base_url):
        return "zhipu"
    return "standardChat"


def thinking_wire_style_for(provider_dict: dict[str, Any] | None) -> ThinkingWireStyle:
    """推导服务商的思考参数传输风格。"""
    if not isinstance(provider_dict, dict):
        return "enableThinkingBool"
    tpl = resolve_template(
        template_id=provider_dict.get("templateId"),
        provider_id=provider_dict.get("id"),
        base_url=provider_dict.get("baseUrl"),
    )
    if tpl is not None:
        return tpl.thinking_wire_style
    if resolve_protocol(provider_dict) == "zhipu":
        return "thinkingObject"
    return "enableThinkingBool"


def find_saved_model(
    provider_dict: dict[str, Any] | None,
    model_id: str,
) -> dict[str, Any] | None:
    """在 provider_dict['savedModels'] 中按 id 精确查找模型条目。"""
    if not isinstance(provider_dict, dict):
        return None
    target = (model_id or "").strip()
    if not target:
        return None
    saved = provider_dict.get("savedModels")
    if not isinstance(saved, list):
        return None
    for entry in saved:
        if isinstance(entry, dict) and str(entry.get("id") or "").strip() == target:
            return entry
    return None


def _legacy_model_key_for_kind(kind: str) -> str:
    if kind in ("chat", "text"):
        return "textModel"
    if kind == "vision":
        return "visionModel"
    if kind == "speech":
        return "audioModel"
    raise ValueError(f"unsupported provider kind: {kind!r}")


def _saved_model_supports_kind(entry: dict[str, Any], kind: str) -> bool:
    raw_caps = entry.get("capabilities")
    caps: set[str] = set()
    if isinstance(raw_caps, list):
        caps = {str(c).strip() for c in raw_caps if isinstance(c, str) and c.strip()}
    if not caps:
        caps = {"text"}
    if kind in ("chat", "text"):
        return "text" in caps or "chatTools" in caps
    if kind == "vision":
        return "vision" in caps
    if kind == "speech":
        return "speech" in caps
    return False


def _has_saved_models(provider_dict: dict[str, Any] | None) -> bool:
    if not isinstance(provider_dict, dict):
        return False
    saved = provider_dict.get("savedModels")
    if not isinstance(saved, list):
        return False
    return any(isinstance(entry, dict) and str(entry.get("id") or "").strip() for entry in saved)


def provider_has_model_for_kind(
    provider_dict: dict[str, Any] | None,
    model_id: str,
    kind: str,
) -> bool:
    """判断 provider 是否仍包含指定模型且支持当前场景(chat/text/vision/speech)。"""
    if not isinstance(provider_dict, dict):
        return False
    target = (model_id or "").strip()
    if not target:
        return False
    saved_entry = find_saved_model(provider_dict, target)
    if saved_entry is not None:
        dname = str(saved_entry.get("displayName") or "").strip()
        return is_model_allowed(target, dname) and _saved_model_supports_kind(saved_entry, kind)
    legacy_key = _legacy_model_key_for_kind(kind)
    legacy_model = str(provider_dict.get(legacy_key) or "").strip()
    return legacy_model == target and is_model_allowed(target)


def first_saved_model_for_kind(
    provider_dict: dict[str, Any] | None,
    kind: str,
) -> str:
    """从 savedModels 选出第一个支持指定场景(chat/text/vision/speech)的合规模型 ID。"""
    if not isinstance(provider_dict, dict):
        return ""
    saved = provider_dict.get("savedModels")
    if not isinstance(saved, list):
        return ""
    for entry in saved:
        if not isinstance(entry, dict):
            continue
        mid = str(entry.get("id") or "").strip()
        if not mid:
            continue
        dname = str(entry.get("displayName") or "").strip()
        if not is_model_allowed(mid, dname):
            continue
        if _saved_model_supports_kind(entry, kind):
            return mid
    return ""


def resolve_model_for_kind(
    provider_dict: dict[str, Any] | None,
    kind: str,
    preferred_model_id: str = "",
) -> str:
    """为指定场景解析实际生效模型，对齐 App (`modelIdForScene`) 与 Web (`resolveActiveSceneSelection`)。

    - 若 preferred_model_id 非空且仍存在于 provider 的 savedModels（支持该 kind）或对应旧主字段，则采用；
    - 若 provider 存在非空 savedModels 或对应旧主字段，但 preferred_model_id 已失效/不支持该场景，
      则忽略失效绑定并回退至对应旧主字段或 savedModels 中首个支持该场景的合规模型；
    - 若 provider 既无非空 savedModels 也无对应旧主字段，仍兼容旧行为沿用 preferred_model_id。
    """
    if not isinstance(provider_dict, dict):
        return ""
    legacy_key = _legacy_model_key_for_kind(kind)
    legacy_model = str(provider_dict.get(legacy_key) or "").strip()
    preferred = (preferred_model_id or "").strip()

    if preferred:
        if provider_has_model_for_kind(provider_dict, preferred, kind):
            return preferred
        if not _has_saved_models(provider_dict) and not legacy_model:
            return preferred

    if legacy_model:
        saved_legacy = find_saved_model(provider_dict, legacy_model)
        if saved_legacy is None or _saved_model_supports_kind(saved_legacy, kind):
            return legacy_model

    return first_saved_model_for_kind(provider_dict, kind)


def _normalize_efforts(raw: Any) -> tuple[str, ...]:
    if not isinstance(raw, (list, tuple, set)):
        return ()
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        val = item.strip().lower()
        if val in _VALID_EFFORT_SET and val not in seen:
            seen.add(val)
            out.append(val)
    return tuple(out)


_FIXED_ON_THINKING_KEYWORDS: tuple[str, ...] = (
    "reasoner",
    "deepseek-r1",
    "qwq",
    "-thinking",
)

_EFFORT_LEVELS_THINKING_RE = re.compile(
    r"(?:^|[/:\-_])(o1|o3|o4-mini)(?:$|[/:\-_])",
    re.IGNORECASE,
)

_EFFORT_LEVELS_THINKING_KEYWORDS: tuple[str, ...] = (
    "gpt-5",
    "grok-3-mini",
)

_TOGGLE_THINKING_KEYWORDS: tuple[str, ...] = (
    "qwen3",
    "qwen-plus",
    "qwen-flash",
    "qwen-max",
    "deepseek-chat",
    "deepseek-v3",
    "deepseek-v4",
    "glm-4.5",
    "glm-4.6",
    "glm-4.7",
    "glm-z1",
    "kimi-k2",
    "doubao-seed",
    "hunyuan-t1",
    "ernie-x1",
    "gemini-2.5",
    "claude-3-7",
    "claude-3.7",
    "claude-sonnet-4",
    "claude-opus-4",
)


def infer_thinking_control(
    provider_dict: dict[str, Any] | None,
    model_id: str,
) -> tuple[str, tuple[str, ...]]:
    """根据 savedModels 或模型 ID 启发式推导思考控制能力及档位列表。"""
    if isinstance(provider_dict, dict):
        pid = str(provider_dict.get("id") or "").strip()
        if pid == ON_DEVICE_PROVIDER_ID or resolve_protocol(provider_dict) == "onDevice":
            return ("unsupported", ())
        saved = find_saved_model(provider_dict, model_id)
        if saved is not None:
            saved_ctrl = str(saved.get("thinkingControl") or "").strip()
            if saved_ctrl in VALID_THINKING_CONTROLS and saved_ctrl != "unknown":
                efforts = _normalize_efforts(saved.get("supportedEfforts"))
                return (saved_ctrl, efforts)

    lower = (model_id or "").strip().lower()
    if not lower:
        return ("unsupported", ())

    if any(token in lower for token in _FIXED_ON_THINKING_KEYWORDS):
        return ("fixedOn", ())
    if _EFFORT_LEVELS_THINKING_RE.search(lower) or any(
        token in lower for token in _EFFORT_LEVELS_THINKING_KEYWORDS
    ):
        return ("effortLevels", ("low", "high"))
    if any(token in lower for token in _TOGGLE_THINKING_KEYWORDS):
        return ("toggle", ())
    return ("unsupported", ())


def build_thinking_params(
    *,
    provider_dict: dict[str, Any] | None = None,
    model_id: str,
    mode: str,
    effort: str = "high",
    thinking_control: str | None = None,
    supported_efforts: Iterable[str] = (),
    thinking_wire_style: str | None = None,
    is_known_preset: bool | None = None,
    explicitly_unsupported: bool | None = None,
    protocol: str | None = None,
) -> dict[str, Any]:
    """构造上游 `/chat/completions` 的思考控制请求参数。

    语义与 App `AIProviderFactory.buildThinkingParams` 完全对齐：
    - `mode == "followModel"` 或非 `off`/`on` -> `{}`
    - `onDevice` 或 `control == "fixedOn"` -> `{}`
    - `control == "unsupported"` 且（属于已知非 custom 预设 或 savedModels 显式标记 `unsupported`）-> `{}`
    - `thinkingObject`: `{"thinking": {"type": "enabled"|"disabled"}}`，
      当 `mode == "on"` 且 `control == "effortLevels"` 时附 `reasoning_effort` (`"low"` 或 `"high"`)
    - `enableThinkingBool`: `{"enable_thinking": True|False}`，
      当 `mode == "on"` 且 `control == "effortLevels"` 时附 `reasoning_effort` (`"low"` 或 `"high"`)
    - `none` -> `{}`
    """
    _ = supported_efforts  # 保留参数签名与跨端约定一致
    if mode not in ("off", "on"):
        return {}

    eff_protocol = protocol or (resolve_protocol(provider_dict) if provider_dict else "standardChat")
    if eff_protocol == "onDevice" or (
        isinstance(provider_dict, dict)
        and str(provider_dict.get("id") or "").strip() == ON_DEVICE_PROVIDER_ID
    ):
        return {}

    if thinking_control is not None and thinking_control != "unknown":
        control = thinking_control
    else:
        control, _ = infer_thinking_control(provider_dict, model_id)

    if control == "fixedOn":
        return {}

    if is_known_preset is not None:
        known_preset = is_known_preset
    elif isinstance(provider_dict, dict):
        tpl = resolve_template(
            template_id=provider_dict.get("templateId"),
            provider_id=provider_dict.get("id"),
            base_url=provider_dict.get("baseUrl"),
        )
        known_preset = tpl is not None and not tpl.is_custom
    else:
        known_preset = False

    if explicitly_unsupported is not None:
        explicit_unsup = explicitly_unsupported
    elif isinstance(provider_dict, dict):
        saved = find_saved_model(provider_dict, model_id)
        explicit_unsup = bool(saved and saved.get("thinkingControl") == "unsupported")
    else:
        explicit_unsup = False

    if control == "unsupported" and (known_preset or explicit_unsup):
        return {}

    wire_style = (
        thinking_wire_style
        if thinking_wire_style is not None
        else thinking_wire_style_for(provider_dict)
    )
    if wire_style == "none":
        return {}

    effort_wire = "low" if effort == "low" else "high"
    if wire_style == "thinkingObject":
        params: dict[str, Any] = {
            "thinking": {"type": "enabled" if mode == "on" else "disabled"},
        }
        if mode == "on" and control == "effortLevels":
            params["reasoning_effort"] = effort_wire
        return params

    if wire_style == "enableThinkingBool":
        params = {"enable_thinking": mode == "on"}
        if mode == "on" and control == "effortLevels":
            params["reasoning_effort"] = effort_wire
        return params

    if wire_style == "reasoningEffort":
        if mode == "on":
            return {"reasoning_effort": effort_wire}
        return {"reasoning_effort": "none"}

    return {}


# ── 模型发现标准化 ────────────────────────────────────────────────────────

_UNAVAILABLE_MODEL_STATUSES: frozenset[str] = frozenset(
    {
        "offline",
        "deprecated",
        "disabled",
        "inactive",
        "unavailable",
        "deleted",
        "retired",
        "sunset",
    }
)

_NON_CHAT_MODEL_TYPES: frozenset[str] = frozenset(
    {
        "embedding",
        "embeddings",
        "rerank",
        "reranker",
        "moderation",
        "image_generation",
        "text-to-image",
        "tts",
        "text-to-speech",
        "video",
        "video_generation",
    }
)

_NON_CHAT_MODEL_RE = re.compile(
    r"(^|[-_/.:])(embedding|embed|bge|rerank|reranker|moderation|cogview|wanx|flux|sdxl|stable[-_]?diffusion|tts|text-to-speech|kolors|cogvideo|video-gen)([-_/.:]|$)|embedding|bge-|rerank|moderation|cogview|wanx|stable-diffusion",
    re.IGNORECASE,
)

_VISION_MODEL_RE = re.compile(
    r"(^|[-_/.])(vl|vision|4v|4\.5v|4\.6v|ocr|omni)([-_/.]|$)|-vl|vl-|vision",
    re.IGNORECASE,
)

_SPEECH_MODEL_RE = re.compile(
    r"(^|[-_/.])(asr|stt|sensevoice|paraformer|cosyvoice|voice|whisper)([-_/.]|$)|sensevoice|paraformer|whisper",
    re.IGNORECASE,
)


def _first_non_empty_str(candidates: Iterable[Any]) -> str:
    for value in candidates:
        if isinstance(value, str):
            trimmed = value.strip()
            if trimmed:
                return trimmed
    return ""


def _is_marked_unavailable(meta: dict[str, Any]) -> bool:
    status_val = str(meta.get("status") or meta.get("state") or "").strip().lower()
    if status_val and status_val in _UNAVAILABLE_MODEL_STATUSES:
        return True
    if (
        meta.get("deprecated") is True
        or meta.get("is_deprecated") is True
        or meta.get("available") is False
        or meta.get("enabled") is False
    ):
        return True
    return False


def _parse_thinking_control_token(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    token = raw.strip().lower()
    if token in ("fixed", "always", "required", "fixedon", "fixed_on"):
        return "fixedOn"
    if token in ("effortlevels", "effort_levels", "efforts"):
        return "effortLevels"
    if token in ("toggle", "optional", "enabled", "supported", "true"):
        return "toggle"
    if token in ("unsupported", "disabled", "false", "none"):
        return "unsupported"
    if token == "unknown":
        return "unknown"
    return None


def normalize_discovered_model(
    raw_item: Any,
    template_id: str | None = None,
    base_url: str = "",
    domestic_only: bool | None = None,
) -> dict[str, Any] | None:
    """将上游 `/models` 单条记录过滤并标准化为跨端 `savedModels` 条目。"""
    if isinstance(raw_item, str):
        model_id = raw_item.strip()
        if not model_id:
            return None
        display_name = model_id
        meta: dict[str, Any] = {}
    elif isinstance(raw_item, dict):
        meta = raw_item
        model_id = _first_non_empty_str(
            (meta.get("id"), meta.get("model"), meta.get("model_id"), meta.get("name"))
        )
        if not model_id:
            return None
        if _is_marked_unavailable(meta):
            return None
        display_name = (
            _first_non_empty_str(
                (meta.get("display_name"), meta.get("displayName"), meta.get("name"), meta.get("title"))
            )
            or model_id
        )
    else:
        return None

    # 1. 合规过滤（受 AI_DOMESTIC_ONLY 控制）
    if not is_model_allowed(model_id, display_name, domestic_only=domestic_only):
        return None

    # 2. 过滤非对话/记账类模型（embedding / rerank / moderation / 生图 / TTS）
    raw_type = str(meta.get("type") or meta.get("sub_type") or "").strip().lower()
    if raw_type in _NON_CHAT_MODEL_TYPES:
        return None
    lower_id = model_id.lower()
    lower_name = display_name.lower()
    if _NON_CHAT_MODEL_RE.search(lower_id) or _NON_CHAT_MODEL_RE.search(lower_name):
        return None

    # 3. 能力推断（元数据提示 + 保守正则启发式）
    explicit_text = False
    explicit_vision = False
    explicit_speech = False
    explicit_tools = False
    explicit_thinking: bool | None = None
    explicit_thinking_control: str | None = None

    def _inspect_token(token: str) -> None:
        nonlocal explicit_text, explicit_vision, explicit_speech, explicit_tools, explicit_thinking
        t = token.strip().lower()
        if not t:
            return
        if t in ("text", "chat", "completion"):
            explicit_text = True
        elif "vision" in t or t in ("image", "image_input", "multimodal"):
            explicit_vision = True
        elif "speech" in t or "audio" in t or t in ("asr", "stt", "transcription"):
            explicit_speech = True
        elif "tool" in t or "function" in t or t == "chattools":
            explicit_tools = True
        elif "think" in t or "reason" in t:
            explicit_thinking = True

    raw_caps = meta.get("capabilities")
    if isinstance(raw_caps, list):
        for cap in raw_caps:
            if isinstance(cap, str):
                _inspect_token(cap)
    elif isinstance(raw_caps, dict):
        for key, val in raw_caps.items():
            k = str(key).lower()
            if val is True:
                _inspect_token(k)
            elif val is False and ("think" in k or "reason" in k):
                explicit_thinking = False

    raw_modalities = meta.get("modalities") or meta.get("input_modalities")
    if isinstance(raw_modalities, list):
        for mod in raw_modalities:
            if isinstance(mod, str):
                _inspect_token(mod)

    if raw_type:
        _inspect_token(raw_type)

    if meta.get("supports_vision") is True:
        explicit_vision = True
    if meta.get("supports_function_calling") is True or meta.get("supports_tools") is True:
        explicit_tools = True
    if meta.get("supports_audio") is True:
        explicit_speech = True

    # 4. 思考控制与档位元数据解析
    parsed_efforts: tuple[str, ...] = ()
    for effort_key in (
        "supported_reasoning_efforts",
        "reasoning_efforts",
        "thinking_efforts",
        "supportedEfforts",
    ):
        candidate_efforts = _normalize_efforts(meta.get(effort_key))
        if candidate_efforts:
            parsed_efforts = candidate_efforts
            break

    raw_ctrl_field = meta.get("thinking_control") or meta.get("thinkingControl")
    parsed_ctrl = _parse_thinking_control_token(raw_ctrl_field)
    if parsed_ctrl is not None and parsed_ctrl != "unknown":
        explicit_thinking_control = parsed_ctrl

    for raw_thinking_key in ("thinking", "supports_thinking", "support_thinking", "reasoning"):
        if raw_thinking_key not in meta:
            continue
        raw_thinking = meta[raw_thinking_key]
        if isinstance(raw_thinking, bool):
            explicit_thinking = raw_thinking
        elif isinstance(raw_thinking, str):
            token_ctrl = _parse_thinking_control_token(raw_thinking)
            if token_ctrl == "fixedOn":
                explicit_thinking = True
                explicit_thinking_control = explicit_thinking_control or "fixedOn"
            elif token_ctrl in ("toggle", "effortLevels"):
                explicit_thinking = True
                if token_ctrl == "effortLevels":
                    explicit_thinking_control = explicit_thinking_control or "effortLevels"
            elif token_ctrl == "unsupported":
                explicit_thinking = False
        elif isinstance(raw_thinking, dict):
            if not parsed_efforts:
                for nested_key in ("efforts", "supported_efforts", "reasoning_efforts"):
                    nested_efforts = _normalize_efforts(raw_thinking.get(nested_key))
                    if nested_efforts:
                        parsed_efforts = nested_efforts
                        break
            supported_flag = raw_thinking.get("supported")
            mode_ctrl = _parse_thinking_control_token(
                raw_thinking.get("mode") or raw_thinking.get("type")
            )
            if mode_ctrl == "fixedOn":
                explicit_thinking = True
                explicit_thinking_control = explicit_thinking_control or "fixedOn"
            elif supported_flag is True or mode_ctrl in ("toggle", "effortLevels"):
                explicit_thinking = True
                if mode_ctrl == "effortLevels":
                    explicit_thinking_control = explicit_thinking_control or "effortLevels"
            elif supported_flag is False or mode_ctrl == "unsupported":
                explicit_thinking = False

    is_vision = (
        explicit_vision
        or bool(_VISION_MODEL_RE.search(lower_id))
        or bool(_VISION_MODEL_RE.search(lower_name))
    )
    is_speech = (
        explicit_speech
        or bool(_SPEECH_MODEL_RE.search(lower_id))
        or bool(_SPEECH_MODEL_RE.search(lower_name))
    )

    caps: set[str] = set()
    if is_vision:
        caps.add("vision")
    if is_speech:
        caps.add("speech")
    if explicit_tools:
        caps.add("chatTools")
        caps.add("text")
    if explicit_text or (not is_vision and not is_speech):
        caps.add("text")

    provider_stub = {"templateId": template_id, "baseUrl": base_url}
    thinking_control, inferred_efforts = infer_thinking_control(provider_stub, model_id)
    supported_efforts = inferred_efforts

    if parsed_efforts:
        thinking_control = "effortLevels"
        supported_efforts = parsed_efforts
    elif explicit_thinking_control is not None:
        thinking_control = explicit_thinking_control
    elif explicit_thinking is True and thinking_control == "unsupported":
        thinking_control = "toggle"
    elif explicit_thinking is False:
        thinking_control = "unsupported"

    if thinking_control in ("toggle", "effortLevels", "fixedOn"):
        caps.add("thinking")

    ordered_caps = [c for c in _CAPABILITY_ORDER if c in caps]
    return {
        "id": model_id,
        "displayName": display_name,
        "capabilities": ordered_caps,
        "thinkingControl": thinking_control,
        "supportedEfforts": list(supported_efforts),
        "verified": False,
    }

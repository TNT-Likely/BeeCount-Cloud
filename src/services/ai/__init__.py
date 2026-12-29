"""AI services — RAG 文档检索 + LLM provider 抽象 + 国内预设目录与合规工具。

子模块:
- docs_index: 启动时 load sqlite 索引到内存,提供 cosine 检索
- presets: 国内主流 AI 服务商预设、合规过滤、思考参数映射与模型发现标准化
- provider_client: 从 user.ai_config_json 取各场景 provider 配置 + 调标准聊天接口 API
- prompts: 拼 RAG prompt(system + chunks + question)

设计文档:.docs/web-cmdk-ai-doc-search.md
"""
from .docs_index import DocsIndex, get_docs_index, reset_docs_index_cache
from .presets import (
    ALL_PRESET_TEMPLATES,
    ALL_PROVIDER_TEMPLATES,
    CUSTOM_TEMPLATE,
    DOMESTIC_PRESET_TEMPLATES,
    INTERNATIONAL_PRESET_TEMPLATES,
    AIProviderTemplate,
    build_thinking_params,
    get_visible_preset_templates,
    infer_thinking_control,
    is_disallowed_endpoint,
    is_model_allowed,
    is_provider_unavailable,
    normalize_discovered_model,
    resolve_template,
    sanitize_error_message,
    thinking_wire_style_for,
)
from .prompts import (
    build_ask_messages,
    build_parse_tx_image_messages,
    build_parse_tx_text_messages,
)
from .provider_client import (
    ChatProviderConfig,
    ChatProviderError,
    JsonParseFailedError,
    NoChatProviderError,
    NoVisionProviderError,
    call_chat_json,
    embed_query,
    get_user_custom_prompt,
    resolve_chat_provider,
    resolve_text_provider,
    resolve_vision_provider,
    stream_chat_completion,
)

__all__ = [
    "DocsIndex",
    "get_docs_index",
    "reset_docs_index_cache",
    "AIProviderTemplate",
    "DOMESTIC_PRESET_TEMPLATES",
    "INTERNATIONAL_PRESET_TEMPLATES",
    "ALL_PRESET_TEMPLATES",
    "CUSTOM_TEMPLATE",
    "ALL_PROVIDER_TEMPLATES",
    "build_thinking_params",
    "get_visible_preset_templates",
    "infer_thinking_control",
    "is_disallowed_endpoint",
    "is_model_allowed",
    "is_provider_unavailable",
    "normalize_discovered_model",
    "resolve_template",
    "sanitize_error_message",
    "thinking_wire_style_for",
    "ChatProviderConfig",
    "ChatProviderError",
    "JsonParseFailedError",
    "NoChatProviderError",
    "NoVisionProviderError",
    "call_chat_json",
    "embed_query",
    "get_user_custom_prompt",
    "resolve_chat_provider",
    "resolve_text_provider",
    "resolve_vision_provider",
    "stream_chat_completion",
    "build_ask_messages",
    "build_parse_tx_image_messages",
    "build_parse_tx_text_messages",
]

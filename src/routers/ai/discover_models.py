"""POST /api/v1/ai/discover-models — 代理拉取上游 `/models` 并做国内合规过滤与能力标准化。

通过后端代理拉取服务商可用模型目录，避免浏览器 CORS 限制，同时在返回前
统一做国内合规过滤、去重、能力推断与思考档位元数据提取。

失败统一返回 200 + `success=False` + `error_code`（除用户级限流返回 429）。
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import defaultdict, deque
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field

from ...config import get_settings
from ...deps import get_current_user, require_any_scopes
from ...models import User
from ...security import SCOPE_APP_WRITE, SCOPE_WEB_READ, SCOPE_WEB_WRITE
from ...services.ai.presets import (
    ON_DEVICE_PROVIDER_ID,
    UNAVAILABLE_PROVIDER_MESSAGE,
    contains_disallowed_brand,
    is_disallowed_endpoint,
    normalize_discovered_model,
    sanitize_error_message,
    validate_provider_base_url,
)

logger = logging.getLogger(__name__)
router = APIRouter()

_DISCOVER_SCOPE_DEP = require_any_scopes(SCOPE_APP_WRITE, SCOPE_WEB_READ, SCOPE_WEB_WRITE)

_RATE_WINDOWS: dict[str, deque[float]] = defaultdict(deque)
_RATE_LIMIT_WINDOW_S = 60.0
_RATE_LIMIT_MAX = 30
_MAX_DISCOVERY_PAGES = 5
_DISCOVERY_TIMEOUT_S = 15.0
_MAX_UPSTREAM_ERROR_LEN = 160


class DiscoverModelsRequest(BaseModel):
    baseUrl: str = ""
    apiKey: str = ""
    templateId: str | None = None
    protocol: str | None = None
    providerId: str | None = None


class DiscoverModelsResponse(BaseModel):
    success: bool
    models: list[dict[str, Any]] = Field(default_factory=list)
    error_code: str | None = None
    error_message: str | None = None
    latency_ms: int = 0
    list_supported: bool = True


def _check_rate_limit(user_id: str) -> bool:
    """单用户 60 秒内最多 30 次模型发现请求。"""
    now = time.monotonic()
    window = _RATE_WINDOWS[user_id]
    while window and now - window[0] > _RATE_LIMIT_WINDOW_S:
        window.popleft()
    if len(window) >= _RATE_LIMIT_MAX:
        return False
    window.append(now)
    return True


def _map_status_error(status_code: int) -> tuple[str, bool]:
    if status_code in (401, 403):
        return ("AI_DISCOVER_AUTH", True)
    if status_code in (402, 429):
        return ("AI_DISCOVER_QUOTA", True)
    if status_code in (404, 405, 501):
        return ("AI_DISCOVER_UNSUPPORTED", False)
    return ("AI_DISCOVER_UNKNOWN", True)


def _format_upstream_error(status_code: int, body: str) -> str:
    """仅回传脱敏状态码或解析出的 JSON error.message 摘要（<=160 字符），不透传非 JSON/HTML 原文。"""
    detail = ""
    if body:
        try:
            parsed = json.loads(body)
        except (ValueError, TypeError):
            parsed = None
        if isinstance(parsed, dict):
            err = parsed.get("error")
            raw_detail: Any = None
            if isinstance(err, dict):
                raw_detail = _first_non_empty(
                    [err.get("message"), err.get("msg"), err.get("detail")]
                )
            elif isinstance(err, str) and err.strip():
                raw_detail = err.strip()
            else:
                raw_detail = _first_non_empty(
                    [parsed.get("message"), parsed.get("msg"), parsed.get("detail")]
                )
            if isinstance(raw_detail, str):
                detail = " ".join(raw_detail.split())

    if detail:
        sanitized = sanitize_error_message(detail)
        summary = f"HTTP {status_code}: {sanitized}" if sanitized else f"HTTP {status_code}"
    else:
        summary = f"HTTP {status_code}"
    return summary[:_MAX_UPSTREAM_ERROR_LEN]


def _first_non_empty(values: list[Any]) -> Any:
    for val in values:
        if isinstance(val, str):
            trimmed = val.strip()
            if trimmed:
                return trimmed
        elif isinstance(val, int) and not isinstance(val, bool):
            return val
    return None


def _extract_raw_list_and_root(payload: Any) -> tuple[list[Any] | None, dict[str, Any] | None]:
    if isinstance(payload, list):
        return (payload, None)
    if isinstance(payload, dict):
        if isinstance(payload.get("data"), list):
            return (payload["data"], payload)
        if isinstance(payload.get("models"), list):
            return (payload["models"], payload)
        output = payload.get("output")
        if isinstance(output, dict) and isinstance(output.get("models"), list):
            return (output["models"], payload)
        if isinstance(payload.get("result"), list):
            return (payload["result"], payload)
    return (None, None)


def _extract_next_page_query(
    root: dict[str, Any] | None,
    last_raw_id: str | None,
) -> dict[str, str] | None:
    if not isinstance(root, dict):
        return None
    raw_output = root.get("output")
    output: dict[str, Any] = raw_output if isinstance(raw_output, dict) else {}

    next_page_token = _first_non_empty(
        [
            root.get("next_page_token"),
            root.get("nextPageToken"),
            output.get("next_page_token"),
            output.get("nextPageToken"),
        ]
    )
    if next_page_token is not None:
        return {"page_token": str(next_page_token)}

    next_page = _first_non_empty(
        [
            root.get("next_page"),
            root.get("nextPage"),
            output.get("next_page"),
            output.get("nextPage"),
        ]
    )
    if next_page is not None:
        token = str(next_page)
        if token.isdigit():
            return {"page": token}
        return {"cursor": token}

    next_cursor = _first_non_empty(
        [
            root.get("next_cursor"),
            root.get("nextCursor"),
            output.get("next_cursor"),
            output.get("nextCursor"),
        ]
    )
    if next_cursor is not None:
        return {"cursor": str(next_cursor)}

    has_more = (
        root.get("has_more") is True
        or root.get("hasMore") is True
        or output.get("has_more") is True
        or output.get("hasMore") is True
    )
    if not has_more:
        return None

    cursor = _first_non_empty([root.get("cursor"), output.get("cursor")])
    if cursor is not None:
        return {"cursor": str(cursor)}

    last_id = _first_non_empty([root.get("last_id"), root.get("lastId"), last_raw_id])
    if last_id is not None:
        return {"after": str(last_id)}

    return None


@router.post("/discover-models", response_model=DiscoverModelsResponse)
async def discover_models(
    req: DiscoverModelsRequest,
    _scopes: set[str] = Depends(_DISCOVER_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
) -> DiscoverModelsResponse:
    if not _check_rate_limit(current_user.id):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={"error_code": "AI_DISCOVER_RATE_LIMITED"},
        )

    base_url = (req.baseUrl or "").strip()
    api_key = (req.apiKey or "").strip()
    provider_id = (req.providerId or "").strip()
    template_id = (req.templateId or "").strip() or None
    protocol = (req.protocol or "").strip() or None

    if provider_id == ON_DEVICE_PROVIDER_ID or protocol == "onDevice":
        return DiscoverModelsResponse(
            success=False,
            error_code="AI_DISCOVER_UNSUPPORTED",
            error_message="on-device provider does not support remote model discovery",
            list_supported=False,
        )

    if not base_url or not api_key:
        return DiscoverModelsResponse(
            success=False,
            error_code="AI_DISCOVER_MISSING_FIELDS",
            error_message="baseUrl or apiKey empty",
        )

    # 国内合规拦截：命中受限服务商或域名时直接拒发，不产生任何外部请求
    if (
        is_disallowed_endpoint(base_url)
        or contains_disallowed_brand(provider_id)
        or contains_disallowed_brand(template_id)
    ):
        return DiscoverModelsResponse(
            success=False,
            error_code="AI_DISCOVER_PROVIDER_UNAVAILABLE",
            error_message=UNAVAILABLE_PROVIDER_MESSAGE,
        )

    url_ok, url_err = await asyncio.to_thread(validate_provider_base_url, base_url)
    if not url_ok:
        return DiscoverModelsResponse(
            success=False,
            error_code="AI_DISCOVER_NETWORK",
            error_message=url_err,
        )

    normalized_base = base_url.rstrip("/")
    endpoint = f"{normalized_base}/models"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
    }

    started = time.monotonic()
    discovered_by_id: dict[str, dict[str, Any]] = {}
    seen_cursors: set[str] = set()
    query_params: dict[str, str] | None = None

    try:
        async with httpx.AsyncClient(
            timeout=_DISCOVERY_TIMEOUT_S,
            verify=get_settings().ai_http_verify_ssl,
            follow_redirects=False,
        ) as client:
            for _ in range(_MAX_DISCOVERY_PAGES):
                if query_params:
                    resp = await client.get(endpoint, headers=headers, params=query_params)
                else:
                    resp = await client.get(endpoint, headers=headers)

                if resp.status_code >= 400:
                    latency = int((time.monotonic() - started) * 1000)
                    err_code, list_supported = _map_status_error(resp.status_code)
                    logger.warning(
                        "ai.discover_models upstream error user=%s status=%d code=%s",
                        current_user.id,
                        resp.status_code,
                        err_code,
                    )
                    return DiscoverModelsResponse(
                        success=False,
                        error_code=err_code,
                        error_message=_format_upstream_error(resp.status_code, resp.text),
                        latency_ms=latency,
                        list_supported=list_supported,
                    )

                try:
                    payload = resp.json()
                except (ValueError, TypeError):
                    latency = int((time.monotonic() - started) * 1000)
                    return DiscoverModelsResponse(
                        success=False,
                        error_code="AI_DISCOVER_UNSUPPORTED",
                        error_message="invalid JSON response from /models",
                        latency_ms=latency,
                        list_supported=False,
                    )

                raw_list, root_map = _extract_raw_list_and_root(payload)
                if raw_list is None:
                    latency = int((time.monotonic() - started) * 1000)
                    return DiscoverModelsResponse(
                        success=False,
                        error_code="AI_DISCOVER_UNSUPPORTED",
                        error_message="unsupported /models response shape",
                        latency_ms=latency,
                        list_supported=False,
                    )

                last_raw_id: str | None = None
                for item in raw_list:
                    if isinstance(item, str) and item.strip():
                        last_raw_id = item.strip()
                    elif isinstance(item, dict):
                        raw_id = _first_non_empty(
                            [item.get("id"), item.get("model"), item.get("model_id"), item.get("name")]
                        )
                        if raw_id is not None:
                            last_raw_id = str(raw_id)

                    normalized = normalize_discovered_model(
                        item,
                        template_id=template_id,
                        base_url=normalized_base,
                    )
                    if normalized is not None:
                        discovered_by_id.setdefault(normalized["id"], normalized)

                next_query = _extract_next_page_query(root_map, last_raw_id)
                if not next_query:
                    break
                cursor_sig = json.dumps(next_query, sort_keys=True)
                if cursor_sig in seen_cursors:
                    break
                seen_cursors.add(cursor_sig)
                query_params = next_query

        latency = int((time.monotonic() - started) * 1000)
        models = sorted(discovered_by_id.values(), key=lambda m: str(m["id"]).lower())
        logger.info(
            "ai.discover_models success user=%s count=%d latency=%dms",
            current_user.id,
            len(models),
            latency,
        )
        return DiscoverModelsResponse(
            success=True,
            models=models,
            latency_ms=latency,
            list_supported=True,
        )
    except httpx.TimeoutException as exc:
        latency = int((time.monotonic() - started) * 1000)
        logger.warning(
            "ai.discover_models timeout user=%s elapsed=%dms err=%s",
            current_user.id,
            latency,
            exc,
        )
        return DiscoverModelsResponse(
            success=False,
            error_code="AI_DISCOVER_TIMEOUT",
            error_message=sanitize_error_message(str(exc)),
            latency_ms=latency,
        )
    except httpx.HTTPError as exc:
        latency = int((time.monotonic() - started) * 1000)
        logger.warning(
            "ai.discover_models network user=%s elapsed=%dms err=%s",
            current_user.id,
            latency,
            exc,
        )
        return DiscoverModelsResponse(
            success=False,
            error_code="AI_DISCOVER_NETWORK",
            error_message=sanitize_error_message(str(exc)),
            latency_ms=latency,
        )
    except Exception as exc:  # noqa: BLE001 — diagnostic last-resort
        latency = int((time.monotonic() - started) * 1000)
        logger.exception("ai.discover_models unknown user=%s err=%s", current_user.id, exc)
        return DiscoverModelsResponse(
            success=False,
            error_code="AI_DISCOVER_UNKNOWN",
            error_message=sanitize_error_message(str(exc)),
            latency_ms=latency,
        )

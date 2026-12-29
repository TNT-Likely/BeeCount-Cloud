"""POST /api/v1/ai/parse-tx-image — B2 截图记账。

流程(详见 .docs/web-cmdk-ai-paste-screenshot.md):
1. multipart upload image
2. 解析 user.ai_config_json 找 vision provider
3. 取 ledger categories / accounts 作 prompt hint
4. 调 vision LLM → 鲁棒 JSON parse → tx_drafts array
5. **同时缓存 image bytes**(关联 image_id)→ batch save 时取出来转 attachment

错误码(前端按 error_code 显示对应 fallback):
- AI_NO_VISION_PROVIDER (400):用户 mobile 没绑 vision 模型
- AI_IMAGE_TOO_LARGE (413):图 > 5MB
- AI_IMAGE_TYPE_INVALID (400):非 image/*
- AI_PROVIDER_ERROR (502):vision API 调用失败
- AI_PARSE_FAILED (422):LLM 输出无法 parse 为 JSON,重试仍失败
"""
from __future__ import annotations

import base64
import logging
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ...database import get_db
from ...deps import get_current_user, require_any_scopes
from ...models import (
    Ledger,
    User,
    UserAccountProjection,
    UserCategoryProjection,
    UserProfile,
)
from ...security import SCOPE_APP_WRITE, SCOPE_WEB_WRITE
from ...services.ai import (
    ChatProviderError,
    JsonParseFailedError,
    NoVisionProviderError,
    build_parse_tx_image_messages,
    call_chat_json,
    get_user_custom_prompt,
    resolve_vision_provider,
    sanitize_error_message,
)
from ...services.ai.image_cache import store_image

logger = logging.getLogger(__name__)
router = APIRouter()


class SchemaInvalidError(ValueError):
    """LLM 输出 JSON 但不符合 tx_drafts schema(典型:返了顶层 array)。"""

_PARSE_SCOPE_DEP = require_any_scopes(SCOPE_APP_WRITE, SCOPE_WEB_WRITE)

_MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5MB
_ALLOWED_MIMES = {"image/jpeg", "image/png", "image/webp", "image/gif"}


@router.post("/parse-tx-image")
async def parse_tx_image(
    image: UploadFile = File(...),
    ledger_id: str | None = Form(default=None),
    locale: str = Form(default="zh"),
    _scopes: set[str] = Depends(_PARSE_SCOPE_DEP),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """同步返回 `{tx_drafts: [...], image_id: "..."}`,前端渲染 confirm UI。"""

    # 1. 校验 mime + size
    mime = (image.content_type or "").lower()
    if mime not in _ALLOWED_MIMES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "error_code": "AI_IMAGE_TYPE_INVALID",
                "message": f"unsupported image type: {mime!r}; allowed: {sorted(_ALLOWED_MIMES)}",
            },
        )

    image_bytes = await image.read()
    if len(image_bytes) > _MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail={
                "error_code": "AI_IMAGE_TOO_LARGE",
                "message": f"image size {len(image_bytes)} exceeds 5MB",
            },
        )

    # 2. 解析 vision provider
    profile = db.scalar(select(UserProfile).where(UserProfile.user_id == current_user.id))
    try:
        vision_cfg = resolve_vision_provider(current_user, profile)
    except NoVisionProviderError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"error_code": "AI_NO_VISION_PROVIDER", "message": str(exc)},
        )

    # 3. 取 ledger 上下文(categories + hierarchy + accounts 给 LLM 选)
    # 开放有二级子分类的一级父分类记账：所有一级父分类和二级子分类均作为候选提供给 LLM
    cats, cat_hierarchy, accts, ledger_currency = _load_ledger_context_with_hierarchy(
        db, ledger_id, current_user.id
    )
    logger.debug(
        "ai.parse_tx_image ledger_context cats=%d accts=%d base=%s sample_cats=%s",
        len(cats), len(accts), ledger_currency, cats[:10],
    )

    # 4. 拼 prompt + 调 vision LLM
    custom = get_user_custom_prompt(profile, key="parseTxImagePrompt")
    image_data_url = f"data:{mime};base64,{base64.b64encode(image_bytes).decode()}"
    messages = build_parse_tx_image_messages(
        categories=cats,
        category_hierarchy=cat_hierarchy,
        accounts=accts,
        ledger_currency=ledger_currency,
        now=datetime.now(timezone.utc),
        locale=locale,
        image_data_url=image_data_url,
        custom_prompt_template=custom,
    )

    logger.info(
        "ai.parse_tx_image user=%s lang=%s image_size=%d provider=%s",
        current_user.id, locale, len(image_bytes), vision_cfg.provider_id,
    )

    try:
        result = await call_chat_json(config=vision_cfg, messages=messages)
    except JsonParseFailedError as exc:
        # 把 LLM 原始 raw 输出回给前端,user 能看到 LLM 实际吐了什么 —
        # 调试 prompt / 切换 provider 时关键。raw 限长 1000 char 防 payload 过大。
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "error_code": "AI_PARSE_FAILED",
                "message": str(exc)[:200],
                "raw": exc.raw_content[:1000],
            },
        )
    except ChatProviderError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "error_code": "AI_PROVIDER_ERROR",
                "message": sanitize_error_message(str(exc))[:200],
            },
        )

    try:
        drafts = _normalize_drafts(result)
    except SchemaInvalidError as exc:
        # LLM JSON parsing 成功但 schema 不对(比如返了 list 顶层、或缺 tx_drafts key)
        import json as _json
        raw_dump = _json.dumps(result, ensure_ascii=False)[:1000]
        logger.warning(
            "ai.parse_tx_image schema invalid: %s; raw=%s",
            exc, raw_dump,
        )
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "error_code": "AI_SCHEMA_INVALID",
                "message": str(exc),
                "raw": raw_dump,
            },
        )

    # 5. 缓存 image bytes(就算识别空也缓存,user 可能想保留作附件)
    image_id = store_image(
        image_bytes=image_bytes, mime_type=mime, user_id=current_user.id,
    )

    return {"tx_drafts": drafts, "image_id": image_id}


# ──────────────────────────────────────────────────────────────────────


def _build_category_hierarchy_hint(
    cat_rows: list[UserCategoryProjection],
) -> dict[str, list[tuple[str, list[str]]]]:
    """按 kind(expense/income/...) 构建稳定的 (一级分类, [二级子分类...]) 结构。"""
    from ..read._category_hierarchy import build_owner_hierarchy

    hierarchy = build_owner_hierarchy(cat_rows)
    grouped: dict[str, list[tuple[str, list[str]]]] = {}
    attached_child_sync_ids: set[str] = set()

    def _sort_key(row: UserCategoryProjection) -> tuple[int, str]:
        return (row.sort_order if row.sort_order is not None else 0, (row.name or "").lower())

    roots = [
        r for r in cat_rows
        if (r.name or "").strip() and r.sync_id not in hierarchy.parent_by_sync_id
    ]
    roots.sort(key=_sort_key)

    for root in roots:
        kind = (root.kind or "expense").strip() or "expense"
        children = sorted(
            [c for c in hierarchy.children_of(root.sync_id) if (c.name or "").strip()],
            key=_sort_key,
        )
        for child in children:
            attached_child_sync_ids.add(child.sync_id)
        child_names = [c.name.strip() for c in children]
        grouped.setdefault(kind, []).append((root.name.strip(), child_names))

    # 兜底未挂在已知根上的历史孤立行
    for row in sorted(cat_rows, key=_sort_key):
        if not (row.name or "").strip():
            continue
        if row.sync_id in attached_child_sync_ids:
            continue
        if row in roots:
            continue
        kind = (row.kind or "expense").strip() or "expense"
        grouped.setdefault(kind, []).append((row.name.strip(), []))

    return grouped


def _load_ledger_context_with_hierarchy(
    db: Session, ledger_id: str | None, user_id: str,
) -> tuple[
    list[str],
    dict[str, list[tuple[str, list[str]]]],
    list[tuple[str, str | None]],
    str,
]:
    """取当前账本的 category / 层级结构 / account / 本位币(给 LLM hint)。"""
    fallback_currency = "CNY"
    role = "owner"
    if ledger_id:
        from ...ledger_access import get_accessible_ledger_by_external_id
        accessible = get_accessible_ledger_by_external_id(db, user_id=user_id, ledger_external_id=ledger_id)
        if accessible is None:
            return [], {}, [], fallback_currency
        ledger, role = accessible
        user_id = ledger.user_id
        ledger_int_ids = [ledger.id]
        ledger_currency = (ledger.currency or fallback_currency).strip().upper()
    else:
        all_ledgers = db.scalars(select(Ledger).where(Ledger.user_id == user_id)).all()
        ledger_int_ids = [l.id for l in all_ledgers]
        ledger_currency = (
            (all_ledgers[0].currency or fallback_currency).strip().upper()
            if len(all_ledgers) == 1
            else fallback_currency
        )

    if not ledger_int_ids:
        return [], {}, [], ledger_currency

    # category 是 user-global,按 owner user_id 拉(跨 ledger 统一)。
    # 开放有二级子分类的一级父分类记账：所有一级父分类和二级子分类均可作为候选。
    cat_rows = list(
        db.scalars(
            select(UserCategoryProjection).where(
                UserCategoryProjection.user_id == user_id
            )
        ).all()
    )
    selectable_cats = sorted({c.name.strip() for c in cat_rows if c.name and c.name.strip()})
    cat_hierarchy = _build_category_hierarchy_hint(cat_rows)

    # 账户隐藏(#240):隐藏账户不再作为新交易的记账目标 —— 不喂给 LLM 作候选,
    # 与 mobile 的 AiExtractionContext / 手动选择器口径一致。
    acct_rows = db.scalars(
        select(UserAccountProjection).where(
            UserAccountProjection.user_id == user_id
        )
    ).all()
    accts = sorted(
        {
            (a.name, (a.currency or "").strip().upper() or None)
            for a in acct_rows
            if a.name and not a.hidden and (role == "owner" or not a.exclude_from_total)
        },
        key=lambda pair: pair[0],
    )
    return selectable_cats, cat_hierarchy, accts, ledger_currency


def _load_ledger_context(
    db: Session, ledger_id: str | None, user_id: str,
) -> tuple[list[str], list[tuple[str, str | None]], str]:
    """向后兼容的 3 元组上下文加载器:返回 `(categories, accounts, ledger_currency)`。"""
    cats, _hierarchy, accts, ledger_currency = _load_ledger_context_with_hierarchy(
        db, ledger_id, user_id
    )
    return cats, accts, ledger_currency


_ISO_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")


def _norm_currency(raw: object) -> str:
    """LLM 给的币种 → ISO 4217 大写码;不合法返 ""(= 跟账本主币种)。

    **server 端基本不做别名映射**(「美元」→USD 之类):server 既没有 App 的 151
    币种表,也没有账本上下文做 `¥` 消歧,统一让 prompt 直出 ISO 更可控。
    App 侧面对本地/口语输入才做宽松解析(.docs/multi-currency-ai §3.2)。

    唯一例外是裸 `$` → USD:实测 LLM 明明识别出「45 美元」却常把字段回成
    `"$"`,而这条映射既不需要币种表也不需要上下文(要区分 AUD/CAD/SGD/HKD 时
    书写惯例都是 `A$`/`C$`/`S$`/`HK$`)。`¥` 仍**不映射** —— CNY 与 JPY 都写裸
    `¥`,猜错是 ~20 倍金额差,宁可退回账本主币种。
    """
    if not isinstance(raw, str):
        return ""
    code = raw.strip().upper()
    if code == "$":
        return "USD"
    return code if _ISO_CURRENCY_RE.match(code) else ""


def _normalize_drafts(result: object) -> list[dict]:
    """**严格** 校验 LLM 输出 schema:必须是 `{"tx_drafts": [...]}`。

    其它结构(顶层 array、单笔 dict、用 `items` / `transactions` 等其它 key)
    →  raise SchemaInvalidError,endpoint 把 raw 错误回给前端,user 能看到根因。
    不在 server 静默兼容 — 兼容会让 prompt 漂移,LLM 永远不会自我修正。
    """
    if not isinstance(result, dict):
        raise SchemaInvalidError(
            f"expected JSON object with `tx_drafts` key, got {type(result).__name__}"
        )
    drafts = result.get("tx_drafts")
    if not isinstance(drafts, list):
        present_keys = list(result.keys())[:5]
        raise SchemaInvalidError(
            f"`tx_drafts` missing or not array; top-level keys present: {present_keys}"
        )
    out: list[dict] = []
    for d in drafts:
        if not isinstance(d, dict):
            continue
        amt = d.get("amount")
        if not isinstance(amt, (int, float)):
            continue
        tx_type = d.get("type", "expense")
        if tx_type not in {"expense", "income", "transfer"}:
            tx_type = "expense"
        out.append({
            "type": tx_type,
            "amount": float(abs(amt)),  # 强制正数
            # 交易级多币种(.docs/multi-currency-ai A4):"" = 跟账本主币种。
            # 非法值降级成 "" 而不是丢弃整笔 —— AI 幻觉出的假币种不该让记账失败。
            "currency": _norm_currency(d.get("currency")),
            "happened_at": d.get("happened_at") or "",
            "category_name": (d.get("category_name") or "").strip(),
            "account_name": (d.get("account_name") or "").strip(),
            "from_account_name": (d.get("from_account_name") or "").strip() or None,
            "to_account_name": (d.get("to_account_name") or "").strip() or None,
            "note": (d.get("note") or "").strip(),
            "tags": [t for t in (d.get("tags") or []) if isinstance(t, str) and t.strip()],
            "confidence": d.get("confidence") if d.get("confidence") in {"high", "medium", "low"} else "medium",
        })
    return out

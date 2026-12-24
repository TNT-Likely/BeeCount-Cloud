"""GET /sync/full —— 按需构建并返回账本的完整 snapshot。

方案 B 之后不再持续写 ledger_snapshot,只有这条路径按需从 projection 懒
构建(snapshot_builder)+ 短缓存。mobile 首次同步或重装时一次性吃下来。
"""
from __future__ import annotations

from ... import snapshot_builder
from ._shared import *  # noqa: F401,F403 — 拉取所有 imports / helpers / router / constants

@router.get("/full", response_model=SyncFullResponse)
def full_snapshot(
    request: Request,
    ledger_id: str,
    _scopes: set[str] = Depends(require_any_scopes(SCOPE_APP_WRITE, SCOPE_WEB_READ)),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SyncFullResponse:
    """给 mobile 的首次/全量同步。从 projection 懒构建,跟踪账本与全局版本。

    mobile 协议兼容:返回 payload_json 还是 `{content: json_str, metadata: {...}}`,
    content 是序列化 snapshot —— mobile 零改动。
    """
    sync_client_version_check(request, None, db)
    accessible = list_accessible_ledgers(db, user_id=current_user.id)
    ledger_ids = [lg.id for lg in accessible]
    # The next incremental pull also includes the caller's user-scoped changes.
    # A shared owner's private dictionary stream does not belong to this cursor.
    user_cursor = snapshot_builder.latest_user_change_id(db, current_user.id)
    latest_cursor = max(_max_cursor_for_ledgers(db, ledger_ids), user_cursor)

    row = get_accessible_ledger_by_external_id(
        db,
        user_id=current_user.id,
        ledger_external_id=ledger_id,
    )
    if row is None:
        return SyncFullResponse(ledger_id=ledger_id, snapshot=None, latest_cursor=latest_cursor)
    ledger, role = row

    # Tombstone 检查:若最后一次 ledger_snapshot 是 delete(account 被软删),返回 None
    last_tombstone = db.scalar(
        select(SyncChange.action)
        .where(
            SyncChange.ledger_id == ledger.id,
            SyncChange.entity_type == "ledger_snapshot",
            SyncChange.action == "delete",
        )
        .order_by(SyncChange.change_id.desc())
        .limit(1)
    )
    if last_tombstone == "delete":
        return SyncFullResponse(ledger_id=ledger_id, snapshot=None, latest_cursor=latest_cursor)

    # Ledger 没任何 change → 空账本,返回 None
    ledger_change_id = snapshot_builder.latest_change_id(db, ledger.id)
    if ledger_change_id == 0:
        return SyncFullResponse(ledger_id=ledger_id, snapshot=None, latest_cursor=latest_cursor)

    # 分类等 user-global 更新不会推进 ledger change_id。缓存必须同时跟踪
    # owner 的全局版本;change_id 在全表单调递增,取 max 可覆盖任一侧的变更。
    owner_cursor = user_cursor
    if ledger.user_id != current_user.id:
        owner_cursor = snapshot_builder.latest_user_change_id(db, ledger.user_id)
    cache_change_id = max(ledger_change_id, owner_cursor)
    cached = snapshot_cache.get(ledger.id, cache_change_id)
    if cached is None:
        cached = snapshot_builder.build(db, ledger)
        snapshot_cache.put(ledger.id, cache_change_id, cached)

    snapshot_out = cached
    if role != "owner":
        # 非 Owner 成员不得窥探 Owner 账户真实期初余额;浅拷贝外层与 accounts
        # 列表项,严禁原地修改 snapshot_cache 中的缓存对象。
        snapshot_out = {
            **cached,
            "accounts": [
                {**acc, "initialBalance": 0.0} if isinstance(acc, dict) else acc
                for acc in (cached.get("accounts") or [])
            ],
        }

    payload_json = {
        "content": json.dumps(snapshot_out, ensure_ascii=False),
        "metadata": {"source": "lazy_rebuild"},
    }
    return SyncFullResponse(
        ledger_id=ledger_id,
        latest_cursor=latest_cursor,
        snapshot=SyncChangeOut(
            change_id=ledger_change_id,
            ledger_id=ledger_id,
            entity_type="ledger_snapshot",
            entity_sync_id=ledger.external_id,
            action=cast("Any", "upsert"),
            payload=payload_json,
            updated_at=datetime.now(timezone.utc),
            updated_by_device_id=None,
        ),
    )

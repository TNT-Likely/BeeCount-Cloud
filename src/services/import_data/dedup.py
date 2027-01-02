"""Web 导入预览和执行共用的逐行判重。"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal

from .schema import ImportTransaction


@dataclass(frozen=True, slots=True)
class _Key:
    kind: str
    amount: Decimal
    when: datetime
    currency: str
    accounts: tuple[str, ...]
    category: str
    note: str
    tags: frozenset[str]


def _key(tx: ImportTransaction, base: str, extra_tags: list[str]) -> _Key:
    transfer = tx.tx_type == "transfer"
    accounts = (tx.from_account_name, tx.to_account_name) if transfer else (tx.account_name,)
    # datetime 比较同一时刻，Decimal 比较数值，不依赖时区写法和小数位数。
    # 同类型下分类名全局唯一，使用实际写入的末级名称。
    return _Key(
        tx.tx_type,
        tx.amount,
        tx.happened_at,
        (tx.currency_code or base).upper(),
        tuple((name or "").strip() for name in accounts),
        "" if transfer else (tx.category_name or "").strip(),
        (tx.note or "").strip(),
        frozenset(tag.strip() for tag in (*tx.tag_names, *extra_tags) if tag.strip()),
    )


def duplicate_indices(
    snapshot: dict, txs: list[ImportTransaction], strategy: str, extra_tags: list[str],
) -> set[int]:
    """返回需要跳过的输入下标。执行时用锁内的最新快照重新核对。"""
    if strategy == "insert_all" or not txs:
        return set()
    base = snapshot.get("currency") or "CNY"
    seen: set[_Key] = set()
    for item in snapshot.get("items") or []:
        if not item.get("happenedAt") or item.get("amount") is None:
            continue
        when = datetime.fromisoformat(item["happenedAt"])
        tx = ImportTransaction(
            tx_type=item["type"],
            amount=Decimal(str(item["amount"])),
            happened_at=when if when.tzinfo else when.replace(tzinfo=timezone.utc),
            currency_code=item.get("currencyCode"),
            account_name=item.get("accountName"),
            from_account_name=item.get("fromAccountName"),
            to_account_name=item.get("toAccountName"),
            category_name=item.get("categoryName"),
            note=item.get("note"),
            tag_names=(item.get("tags") or "").split(","),
        )
        seen.add(_key(tx, base, []))

    duplicates: set[int] = set()
    for index, tx in enumerate(txs):
        key = _key(tx, base, extra_tags)
        if key in seen:
            duplicates.add(index)
        else:
            seen.add(key)
    return duplicates

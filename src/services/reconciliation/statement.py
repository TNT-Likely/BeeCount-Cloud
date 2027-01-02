"""Bounded CSV ingestion. Keep only normalized private evidence, never the source file."""

import csv
import hashlib
import hmac
import io
import json
import re
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, NoReturn
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException

from ...config import get_settings

MAX_FILE = 5 * 1024 * 1024
MAX_ROWS = 2000
LIMIT = 999_999_999_999_99
FIELDS = {
    "date": (
        "posted_at",
        "occurred_at",
        "入账时间",
        "入账日期",
        "交易时间",
        "交易日期",
        "记账日期",
        "交易日期时间",
        "时间",
        "date",
    ),
    "amount": ("amount", "收支金额", "交易金额", "发生额", "金额", "金额(元)", "金额（元）"),
    "income": ("income", "收入金额", "收入", "贷方发生额"),
    "expense": ("expense", "支出金额", "支出", "借方发生额"),
    "direction": ("direction", "收支", "收/支", "收支类型", "借贷标志", "类型"),
    "merchant": ("merchant", "交易摘要", "摘要", "商户名称", "交易对方", "商品", "备注", "note"),
    "status": ("status", "交易状态", "记账状态", "状态", "当前状态"),
    "currency": ("currency", "币种", "货币", "currency_code"),
    "account": ("account", "账号", "卡号", "账户", "银行卡号", "银行卡尾号"),
    "id": (
        "event_id",
        "流水号",
        "银行流水号",
        "交易流水号",
        "交易单号",
        "交易号",
        "交易订单号",
        "source_id",
    ),
    "bank_id": ("bank_event_id", "对应银行流水号"),
}
POSTED = {
    "posted",
    "paid",
    "completed",
    "success",
    "交易成功",
    "支付成功",
    "已入账",
    "已完成",
    "成功",
    "已支付",
    "退款成功",
    "已退款",
    "冲正",
}
UNPOSTED = {
    "pending",
    "cancelled",
    "canceled",
    "failed",
    "处理中",
    "未入账",
    "待入账",
    "已取消",
    "交易关闭",
    "失败",
    "交易失败",
}


def fail(code: str, status: int = 422, **context: Any) -> NoReturn:
    if context.get("line"):
        context["raw"] = str(context["line"])
    raise HTTPException(status, detail={"error_code": code, **context})


def digest(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()


def private_key(value: Any) -> str:
    return hmac.new(
        get_settings().jwt_secret.encode(), ("recon:v1:" + digest(value)).encode(), "sha256"
    ).hexdigest()


def cents(value: str, line: int = 0) -> int:
    raw = value.strip().replace("−", "-")
    if not re.fullmatch(r"[+-]?(?:[0-9]{1,12}|[0-9]{1,3}(?:,[0-9]{3}){1,3})(?:\.[0-9]{1,2})?", raw):
        fail("MONEY", line=line)
    amount = int(Decimal(raw.replace(",", "")) * 100)
    if abs(amount) > LIMIT:
        fail("MONEY", line=line)
    return amount


def legacy_cents(value: float) -> int:
    d = Decimal(str(value))
    if not d.is_finite() or abs(d) * 100 > LIMIT:
        fail("PRECISION")
    rounded = (d * 100).to_integral_value(rounding=ROUND_HALF_UP)
    if abs(d * 100 - rounded) > Decimal("0.000001"):
        fail("PRECISION")
    return int(rounded)


def local_time(value: str, tz: ZoneInfo, line: int = 0) -> datetime:
    try:
        raw = value.replace("/", "-").replace("年", "-").replace("月", "-").replace("日", "")
        raw = re.sub(
            r"^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[ T])",
            lambda m: f"{m[1]}-{int(m[2]):02}-{int(m[3]):02}",
            raw,
        )
        moment = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if moment.tzinfo:
            return moment.astimezone(timezone.utc)
        variants = {moment.replace(tzinfo=tz, fold=i).astimezone(timezone.utc) for i in (0, 1)}
        valid = [m for m in variants if m.astimezone(tz).replace(tzinfo=None) == moment]
        if len(valid) == 1:
            return valid[0]
    except (ValueError, OverflowError):
        pass
    fail("DATE", line=line)


def period(month: str, zone: str) -> tuple[datetime, datetime, ZoneInfo]:
    try:
        if not re.fullmatch(r"(?:19|20|21)\d{2}-(?:0[1-9]|1[0-2])", month):
            fail("DATE")
        tz = ZoneInfo(zone)
        y, m = map(int, month.split("-"))
        return (
            local_time(month + "-01", tz),
            local_time(f"{y + (m == 12)}-{m % 12 + 1:02}-01", tz),
            tz,
        )
    except (ValueError, ZoneInfoNotFoundError):
        fail("DATE")


def table(content: bytes) -> tuple[list[str], list[list[str]]]:
    if len(content) > MAX_FILE:
        fail("FILE_SIZE", 413)
    if not content or b"\x00" in content:
        fail("CSV")
    try:
        try:
            raw = content.decode("utf-8-sig")
        except UnicodeDecodeError:
            raw = content.decode("gb18030")
        first = raw.splitlines()[0]
        stream = csv.reader(
            io.StringIO(raw, newline=""), delimiter="\t" if "\t" in first else ",", strict=True
        )
        headers = [v.strip() for v in next(stream)]
        if (
            not 1 < len(headers) <= 100
            or len({h.casefold() for h in headers}) != len(headers)
            or any(not v or len(v) > 120 for v in headers)
        ):
            fail("HEADERS")
        rows: list[list[str]] = []
        for row in stream:
            if not row or (len(row) == 1 and not row[0].strip()):
                continue
            if len(row) != len(headers) or any(len(v) > 2048 for v in row):
                fail("CSV", line=stream.line_num)
            if len(rows) >= MAX_ROWS:
                fail("ROW_LIMIT", 413)
            rows.append([v.strip() for v in row])
        return headers, rows
    except (csv.Error, UnicodeError, IndexError, StopIteration):
        fail("CSV")


def mapping(headers: list[str]) -> dict[str, str]:
    actual = {h.casefold(): h for h in headers}
    return {k: next((actual[n] for n in names if n in actual), "") for k, names in FIELDS.items()}


def amount(row: dict[str, str], line: int) -> int:
    a, b, c = row["amount"], row["income"], row["expense"]
    if a:
        if b or c:
            fail("MONEY", line=line)
        result = cents(a, line)
    else:
        pos, neg = cents(b or "0", line), cents(c or "0", line)
        if not (bool(pos) ^ bool(neg)) or min(pos, neg) < 0:
            fail("MONEY", line=line)
        result = pos - neg
    direction = row["direction"].casefold()
    if direction in {"收入", "贷", "贷方", "入", "income", "credit", "入账"}:
        if result < 0:
            fail("DIRECTION", line=line)
    elif direction in {"支出", "借", "借方", "出", "expense", "debit", "扣款"}:
        if (a and a.startswith("+")) or (not a and result > 0):
            fail("DIRECTION", line=line)
        result = -abs(result)
    elif direction:
        fail("DIRECTION", line=line)
    if not result:
        fail("MONEY", line=line)
    return result


def parse(
    content: bytes,
    fields: dict[str, str],
    *,
    namespace: list[str],
    month: str,
    zone: str,
    posted_only: bool,
    suffix: str | None,
    auxiliary: bool = False,
    account_name: str | None = None,
) -> dict:
    headers, rows = table(content)
    names = fields or mapping(headers)
    columns = {k: headers.index(v) for k, v in names.items() if v in headers}
    if (
        not set(names) <= FIELDS.keys()
        or any(v and v not in headers for v in names.values())
        or len(set(columns.values())) != len(columns)
        or "date" not in columns
        or ("amount" in columns) == ({"income", "expense"} <= columns.keys())
        or "amount" in columns
        and ("income" in columns or "expense" in columns)
        or not posted_only
        and "status" not in columns
    ):
        fail("MAPPING")
    # A known currency, identity or status column cannot be silently dropped.
    guessed = mapping(headers)
    if any(
        guessed[k] and guessed[k] != names.get(k)
        for k in ("status", "currency", "account", "direction", "id", "bank_id")
    ):
        fail("MAPPING")
    start, end, tz = period(month, zone)
    fingerprint = hashlib.sha256(content).hexdigest()
    seen: dict[str, str] = {}
    accounts: set[str] = set()
    accepted = []
    skipped = []
    for line, cells in enumerate(rows, 2):
        r = {k: cells[columns[k]] if k in columns else "" for k in FIELDS}
        if "currency" in columns and r["currency"].upper() not in {
            "CNY",
            "RMB",
            "人民币",
            "人民币元",
            "元",
            "¥",
        }:
            fail("CURRENCY", line=line)
        if "account" in columns:
            accounts.add(r["account"])
            named = names["account"] == "账户" and r["account"] == account_name
            if (
                not r["account"]
                or len(accounts) > 1
                or (not named and suffix and not r["account"].replace(" ", "").endswith(suffix))
            ):
                fail("ACCOUNT", line=line)
        when = local_time(r["date"], tz, line)
        if not start <= when < end:
            fail("PERIOD", line=line)
        status = r["status"].casefold()
        if status in UNPOSTED:
            skipped.append({"line": line, "reason": "unposted"})
            continue
        if "status" in columns and status not in POSTED:
            fail("STATUS", line=line)
        value = amount(r, line)
        key = private_key([*namespace, r["id"]] if r["id"] else [*namespace, fingerprint, line])
        identity = digest([when.isoformat(), value, r["merchant"], status])
        if key in seen:
            if seen[key] != identity:
                fail("SOURCE_CHANGED", line=line)
            skipped.append({"line": line, "reason": "duplicate"})
            continue
        seen[key] = identity
        record = {
            "source": key,
            "line": line,
            "at": when.isoformat(),
            "amount": value,
            "label": re.sub(r"\d{7,}", "••••", r["merchant"])[:100],
            "restricted": bool(
                re.search(
                    "退款|转账|冲正|提现|还款|转入|转出|refund|transfer|reversal",
                    r["merchant"] + status,
                    re.I,
                )
            ),
            "exact": bool(r["id"]),
        }
        if auxiliary and r["bank_id"]:
            record["bank_source"] = private_key([*namespace[:2], "bank", r["bank_id"]])
        accepted.append(record)
    return {"rows": accepted, "skipped": skipped, "fingerprint": fingerprint, "count": len(rows)}

"""Calendar-accurate read-only aggregation. No raw ledger records leave this process."""

from __future__ import annotations

import calendar
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo


class Problem(Exception):
    """Safe message without input records, third-party responses or credentials."""


class EmptyYear(Problem):
    """This period has no eligible transactions."""


def bounds(year, start_day, zone, now):
    if not 1 <= start_day <= 28 or not 1900 < year < 9998:
        raise Problem("年度或统计起始日无效。")
    start = datetime(year, 1, start_day, tzinfo=zone)
    stop = start.replace(year=year + 1)
    cutoff = min(stop, now.astimezone(zone))
    if cutoff <= start:
        raise EmptyYear("这个统计年还没开始。")
    prior_start = start.replace(year=year - 1)
    last = calendar.monthrange(cutoff.year - 1, cutoff.month)[1]
    prior_cutoff = cutoff.replace(year=cutoff.year - 1, day=min(cutoff.day, last))
    return prior_start, prior_cutoff, start, cutoff, stop


def money(value, scale):
    number = Decimal(str(value))
    if not number.is_finite() or number < 0 or number > Decimal(10**15):
        raise Problem("检测到异常金额，请在原账本核对。")
    return int((number * scale).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def expense_breakdown(groups):
    # Only top-level category labels. Do not include notes, transaction IDs, or account names.
    def safe_label(text):
        clean = "".join(c for c in str(text) if c.isprintable()).strip()
        return clean[:16] or "未分类"

    ordered = sorted(groups.items(), key=lambda item: (-item[1][0], item[0]))
    if len(ordered) > 5:
        combined = [sum(v[i] for _, v in ordered[4:]) for i in (0, 1)]
        ordered = ordered[:4] + [("其余分类", combined)]
    return [dict(name=safe_label(k), minor=str(v[0]), count=v[1]) for k, v in ordered]


def rollup(rows, ledger, categories, year, zone_name, now, source):
    zone = ZoneInfo(zone_name)
    first_day = int(ledger.get("month_start_day") or 1)
    currency = ledger["currency"].upper()
    if not re.fullmatch("[A-Z]{3}", currency):
        raise Problem("无法识别账本币种。")
    digits = (
        0
        if currency
        in "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF".split()
        else 3
        if currency in "BHD IQD JOD KWD LYD OMR TND".split()
        else 4
        if currency in ("CLF", "UYW")
        else 2
    )
    scale = 10**digits
    prev, prev_end, start, cutoff, stop = bounds(year, first_day, zone, now)
    months = [datetime(year, i, first_day, tzinfo=zone) for i in range(1, 13)] + [stop]
    totals = [[0, 0] for _ in range(12)]
    prior = [0, 0]
    prior_count = 0
    monthly_days = [0] * 12
    daily = [0] * (stop.date() - start.date()).days
    clock = [0] * 24
    groups: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    stats: Counter[str] = Counter()
    for row in rows:
        stats["fetched"] += 1
        kind = row["tx_type"]
        if kind not in ("income", "expense") or row.get("exclude_from_stats"):
            stats["excluded"] += 1
            continue
        at = row["happened_at"]
        if not isinstance(at, datetime):
            at = datetime.fromisoformat(at.replace("Z", "+00:00"))
        if at.tzinfo is None:
            at = at.replace(tzinfo=timezone.utc)
        at = at.astimezone(zone)
        earlier = prev <= at < prev_end
        if not earlier and not start <= at < cutoff:
            stats["out_of_range"] += 1
            continue
        value = row.get("native_amount")
        if value is None:
            if (row.get("currency_code") or currency).upper() != currency:
                stats["missing_prior" if earlier else "missing"] += 1
                value = 0
            else:
                value = row["amount"]
        minor = money(value, scale)
        k = 1 if kind == "expense" else 0
        if earlier:
            prior[k] += minor
            prior_count += 1
            continue
        m = (at.year - year) * 12 + at.month - 1 - int(at.day < first_day)
        index = (at.date() - start.date()).days
        if not daily[index]:
            monthly_days[m] += 1
        daily[index] += 1
        totals[m][k] += minor
        stats[kind] += 1
        if k:
            clock[at.hour] += 1
            label = (
                categories.get(row.get("category_id"))
                or row.get("category_name")
                or "未分类"
            )
            groups[str(label)][0] += minor
            groups[str(label)][1] += 1
    sums = [sum(a[i] for a in totals) for i in (0, 1)]
    if (
        sum(daily) != stats["income"] + stats["expense"]
        or sum(monthly_days) != sum(1 for d in daily if d)
        or sum(clock) != stats["expense"]
        or sum(g[0] for g in groups.values()) != sums[1]
    ):
        raise Problem("本地汇总交叉核对失败。")
    if not sum(daily):
        raise EmptyYear("所选账本本年度没有可计入统计的收支。")
    if max(*sums, *prior) > (1 << 52):
        raise Problem("合计超出浏览器的安全精度范围。")

    def amounts(values):
        return [str(v) for v in values]

    missing = stats["missing"]
    payload = dict(
        schema=1,
        source=source,
        year=year,
        currency=currency,
        digits=digits,
        zone=zone_name,
        start=start.date().isoformat(),
        firstDay=first_day,
        through=(cutoff - timedelta(microseconds=1)).date().isoformat(),
        fullYear=cutoff == stop,
        missing=missing,
        days=daily,
        hours=clock,
        entries=sum(daily),
        active=sum(monthly_days),
        incomeCount=stats["income"],
        expenseCount=stats["expense"],
        monthlyDays=monthly_days,
        monthCount=sum(1 for m in months[:12] if m < cutoff),
        months=None if missing else [amounts(x) for x in totals],
        categories=[] if missing else expense_breakdown(groups),
        totals=None if missing else amounts(sums),
        previous=amounts(prior)
        if prior_count and not missing and not stats["missing_prior"]
        else None,
    )
    return payload, stats

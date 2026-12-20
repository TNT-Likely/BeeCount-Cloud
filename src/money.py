"""金额舍入的共享工具(issue #165)。

SQLite REAL 金额在分组 SUM 与 Python float 合并后可能带分以下尾差
(如 ``368.03000000000003``、``-7.275957614183426e-12``),读端点返回前
统一按两位小数舍入,避免科学计数法 / ``-0.00`` 直出到客户端。

为什么用 ``Decimal(str(value))`` + ``ROUND_HALF_UP`` 而不是内置 ``round()``:

- ``round()`` 是银行家舍入(tie 向偶数舍),且直接作用于二进制浮点 ——
  ``round(2.675, 2) == 2.67``,与十进制记账直觉不符;
- ``Decimal(str(v))`` 先取 double 的最短十进制表示,再按十进制半进位舍入:
  聚合尾差(最短表示如 ``368.03000000000003``)会精确落回 ``368.03``,而
  真值恰在 .xx5 边界上的三位小数金额(如 ``1.005``)按惯例进位为 ``1.01``;
- ``ROUND_HALF_UP``(tie 远离零)与前端展示层舍入方向一致
  (``Intl.NumberFormat`` 默认 halfExpand),保证 server 返回值与 Web 端
  ``toLocaleString`` 显示不互相打架。

所有币种统一按两位小数舍入,不做 ISO 4217 零小数位币种(JPY / KRW 等)的
特殊映射:App(``format_money``)与 Web(``toFixed(2)`` / ``toLocaleString``)
的现行展示对所有币种都是两位小数,Cloud 读端点与它们保持同一口径 ——
零小数位币种的小数金额(如 100.50 日元)原值保留,不被改成整数。
"""

from __future__ import annotations

import math
from decimal import ROUND_HALF_UP, Decimal

# 全仓金额统一的小数位,与 App / Web 现行展示一致。
_AMOUNT_DECIMALS = 2


def currency_decimals(currency: str | None) -> int:
    """金额小数位:所有币种统一返回 2。

    ``currency`` 形参保留(调用点不变),当前不参与判断;如日后需要按币种
    区分小数位,只改这一处。
    """
    return _AMOUNT_DECIMALS


def round_currency_amount(value: float, currency: str | None) -> float:
    """按两位小数舍入金额,舍入为零时归一为 +0.0(去负零)。

    非有限值(NaN/inf)原样返回,交由上层 schema 校验兜底,不在本函数
    静默改写。
    """
    if not math.isfinite(value):
        return value
    exponent = Decimal(1).scaleb(-currency_decimals(currency))
    result = float(Decimal(str(value)).quantize(exponent, rounding=ROUND_HALF_UP))
    # -0.0 == 0.0 为 True,借此统一归一成 +0.0,JSON 序列化不再出 "-0.0"。
    return 0.0 if result == 0 else result

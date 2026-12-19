"""Issue #165 —— 读端点金额浮点尾差统一按两位小数修整。

list_workspace_accounts 对 SQLite REAL 金额做 4 路 SUM + Python float
合并((inc - exp) - tf_out + tf_in),两位小数金额不是二进制浮点的精确表示,
按分计余额为 0 的账户也会带出 ±1e-11 量级尾差,JSON 直出科学计数法,
Web「更新账户」弹窗原样显示(issue #165)。

修复:输出前按两位小数舍入(src/money.py:Decimal 最短表示 +
ROUND_HALF_UP),舍入为零的值归一为 +0.0。所有币种统一两位小数,与 App /
Web 现行展示一致。本文件覆盖:
- 负尾差与正尾差两种形态的 balance → 精确 0.0 且不是负零;
- 分组小计自身的 SUM 尾差(0.1 + 0.7 → 0.7999999999999999)→ 0.8;
- 零小数位币种(JPY / KRW)的小数金额不被改成整数,尾差仍按两位小数修整;
- 三位小数金额在 .xx5 边界按半进位(0.615 → 0.62,锁 ROUND_HALF_UP 选择);
- 同模式的账本卡片聚合 _projection_totals(/read/ledgers)同样修整。
"""
from __future__ import annotations

import math
from datetime import datetime, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.database import Base, get_db
from src.main import app


def _make_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TS = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    def override():
        db = TS()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override
    return TestClient(app), TS


def _iso(dt=None):
    return (dt or datetime.now(timezone.utc)).isoformat()


def _login(client, email, *, device_id="d1", client_type="app"):
    client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": "Pa$$word1!"},
    )
    r = client.post(
        "/api/v1/auth/login",
        json={
            "email": email,
            "password": "Pa$$word1!",
            "device_id": device_id,
            "client_type": client_type,
            "device_name": "pytest",
            "platform": "test",
        },
    )
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


def _push(client, hdr, ledger_id, entity_type, sync_id, payload, *, device_id="d-app"):
    body = {
        "ledger_id": ledger_id,
        "entity_type": entity_type,
        "entity_sync_id": sync_id,
        "action": "upsert",
        "updated_at": _iso(),
        "payload": payload,
    }
    r = client.post(
        "/api/v1/sync/push",
        headers=hdr,
        json={"device_id": device_id, "changes": [body]},
    )
    assert r.status_code == 200, r.text


def _seed(client, hdr_push, hdr_read, ledger_id, accounts, txs):
    """push 全部走 d-app 设备(与 hdr_push 的登录设备一致)。"""
    """建账本 + 账户(accounts: (sync_id, name, currency, initial_balance))
    + 交易(txs: list[sync_id, payload]),返回 workspace accounts 的
    (dict-by-name, 原始响应)。push 用 app token,读用 web token。"""
    _push(client, hdr_push, ledger_id, "ledger", ledger_id,
          {"syncId": ledger_id, "ledgerName": "尾差复现", "currency": "CNY"})
    for sync_id, name, currency, initial in accounts:
        _push(client, hdr_push, ledger_id, "account", sync_id,
              {"syncId": sync_id, "name": name, "type": "cash",
               "currency": currency, "initialBalance": initial})
    for tx_id, payload in txs:
        _push(client, hdr_push, ledger_id, "transaction", tx_id, payload)
    r = client.get("/api/v1/read/workspace/accounts", headers=hdr_read)
    assert r.status_code == 200, r.text
    return {a["name"]: a for a in r.json()}, r


def _income_tx(tx_id, amount, account_id, account_name):
    return (tx_id, {"syncId": tx_id, "type": "income", "amount": amount,
                    "happenedAt": _iso(), "accountId": account_id,
                    "accountName": account_name})


def _expense_tx(tx_id, amount, account_id, account_name):
    return (tx_id, {"syncId": tx_id, "type": "expense", "amount": amount,
                    "happenedAt": _iso(), "accountId": account_id,
                    "accountName": account_name})


def _transfer_tx(tx_id, amount, from_id, from_name, to_id, to_name):
    return (tx_id, {"syncId": tx_id, "type": "transfer", "amount": amount,
                    "happenedAt": _iso(),
                    "fromAccountId": from_id, "fromAccountName": from_name,
                    "toAccountId": to_id, "toAccountName": to_name})


def _two_token_client(email):
    client, TS = _make_client()
    app_tok = _login(client, email, device_id="d-app", client_type="app")
    web_tok = _login(client, email, device_id="d-web", client_type="web")
    hdr_push = {"Authorization": f"Bearer {app_tok}"}
    hdr_read = {"Authorization": f"Bearer {web_tok}"}
    return client, hdr_push, hdr_read


# --------------------------------------------------------------------------- #
# 负尾差:按分计余额 = 0,float 合并链出 -4.547473508864641e-12                 #
# --------------------------------------------------------------------------- #

def test_workspace_accounts_negative_tail_balance_is_positive_zero():
    client, hdr_push, hdr_read = _two_token_client("tail-neg@t.com")
    try:
        # repro-165 MAIN20 组合:income - expense - 转出 + 转入 按十进制分
        # 精确 = 0;float 合并链 (39509.28 - 35862.91) - 7640.78 + 3994.41
        # = -4.547473508864641e-12。
        accs, resp = _seed(
            client, hdr_push, hdr_read, "lg-neg",
            [("acc-neg", "NEG", "CNY", 0.0), ("acc-dst", "DST", "CNY", 0.0)],
            [
                _income_tx("tx-neg-i", 39509.28, "acc-neg", "NEG"),
                _expense_tx("tx-neg-e", 35862.91, "acc-neg", "NEG"),
                _transfer_tx("tx-neg-o", 7640.78, "acc-neg", "NEG", "acc-dst", "DST"),
                _transfer_tx("tx-neg-i2", 3994.41, "acc-dst", "DST", "acc-neg", "NEG"),
            ],
        )
        assert accs["NEG"]["balance"] == 0.0
        # 负尾差舍入到零后必须归一成 +0.0,不能是负零
        assert math.copysign(1.0, accs["NEG"]["balance"]) == 1.0, \
            "balance 舍入为零后不得是负零(-0.0)"
        assert '"balance": -0.0' not in resp.text, "JSON 层不得输出负零"
        assert accs["NEG"]["income_total"] == 39509.28
        assert accs["NEG"]["expense_total"] == 35862.91
        assert accs["NEG"]["tx_count"] == 4
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 正尾差:按分计余额 = 0,float 合并链出 +1.0913936421275139e-11                #
# --------------------------------------------------------------------------- #

def test_workspace_accounts_positive_tail_balance_is_zero():
    client, hdr_push, hdr_read = _two_token_client("tail-pos@t.com")
    try:
        # repro-165 MAIN23 组合(276 笔的聚合口径,此处单笔等价):
        # (70945.10 - 64654.77) - 22764.05 + 16473.72 = +1.0913936421275139e-11
        accs, _ = _seed(
            client, hdr_push, hdr_read, "lg-pos",
            [("acc-pos", "MAIN", "CNY", 0.0), ("acc-dst", "DST", "CNY", 0.0)],
            [
                _income_tx("tx-pos-i", 70945.10, "acc-pos", "MAIN"),
                _expense_tx("tx-pos-e", 64654.77, "acc-pos", "MAIN"),
                _transfer_tx("tx-pos-o", 22764.05, "acc-pos", "MAIN", "acc-dst", "DST"),
                _transfer_tx("tx-pos-i2", 16473.72, "acc-dst", "DST", "acc-pos", "MAIN"),
            ],
        )
        assert accs["MAIN"]["balance"] == 0.0
        assert math.copysign(1.0, accs["MAIN"]["balance"]) == 1.0
        assert accs["MAIN"]["income_total"] == 70945.10
        assert accs["MAIN"]["expense_total"] == 64654.77
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 分组小计自身的 SUM 尾差:0.1 + 0.7 → 0.7999999999999999                      #
# --------------------------------------------------------------------------- #

def test_workspace_accounts_group_sum_tail_subtotal_rounds():
    client, hdr_push, hdr_read = _two_token_client("tail-sum@t.com")
    try:
        accs, _ = _seed(
            client, hdr_push, hdr_read, "lg-sum",
            [("acc-sum", "SUMTAIL", "CNY", 0.0)],
            [
                _income_tx("tx-sum-i", 100.0, "acc-sum", "SUMTAIL"),
                _expense_tx("tx-sum-e1", 0.1, "acc-sum", "SUMTAIL"),
                _expense_tx("tx-sum-e2", 0.7, "acc-sum", "SUMTAIL"),
            ],
        )
        # 未修整时 SQLite SUM 直接返回 0.7999999999999999
        assert accs["SUMTAIL"]["expense_total"] == 0.8
        assert accs["SUMTAIL"]["balance"] == 99.2
        assert accs["SUMTAIL"]["income_total"] == 100.0
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# .xx5 边界半进位(所有币种统一两位小数)                                      #
# --------------------------------------------------------------------------- #

def test_workspace_accounts_half_up_at_two_decimals():
    client, hdr_push, hdr_read = _two_token_client("tail-half@t.com")
    try:
        accs, _ = _seed(
            client, hdr_push, hdr_read, "lg-half",
            [("acc-half", "HALF", "CNY", 0.0)],
            [_income_tx("tx-half-i", 0.615, "acc-half", "HALF")],
        )
        # .xx5 边界:0.615 按十进制半进位 → 0.62(内置 round() 会给 0.61)
        assert accs["HALF"]["balance"] == 0.62
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 零小数位币种(JPY / KRW):小数金额不被改成整数                               #
# --------------------------------------------------------------------------- #

def test_workspace_accounts_zero_decimal_currency_keeps_fractional_amount():
    """所有币种统一按两位小数舍入:JPY / KRW 等零小数位币种不做 0 位映射,
    小数金额原值保留(与 App format_money / Web 两位小数展示一致);分以下
    尾差仍按两位小数修整。"""
    client, hdr_push, hdr_read = _two_token_client("tail-zero-decimal@t.com")
    try:
        accs, _ = _seed(
            client, hdr_push, hdr_read, "lg-zero-decimal",
            [("acc-jpy", "JPYACC", "JPY", 0.0), ("acc-krw", "KRWACC", "KRW", 0.0)],
            [
                _income_tx("tx-jpy-i", 100.50, "acc-jpy", "JPYACC"),
                _income_tx("tx-krw-i1", 1000.4, "acc-krw", "KRWACC"),
                _income_tx("tx-krw-i2", 0.1, "acc-krw", "KRWACC"),
                _income_tx("tx-krw-i3", 0.2, "acc-krw", "KRWACC"),
            ],
        )
        # 100.50 日元不被改成 101 / 100
        assert accs["JPYACC"]["income_total"] == 100.5
        assert accs["JPYACC"]["balance"] == 100.5
        # KRW 小计:SQLite SUM 原值 1000.6999999999999,按两位小数落回 1000.7
        # (既不是 0 位映射的 1001,也不带分以下尾差)
        assert accs["KRWACC"]["income_total"] == 1000.7
        assert accs["KRWACC"]["balance"] == 1000.7
    finally:
        app.dependency_overrides.clear()


# --------------------------------------------------------------------------- #
# 同模式:_projection_totals(/read/ledgers 账本卡片)同样修整                  #
# --------------------------------------------------------------------------- #

def test_ledger_list_totals_round_subtail():
    client, hdr_push, hdr_read = _two_token_client("tail-ledger@t.com")
    try:
        _push(client, hdr_push, "lg-card", "ledger", "lg-card",
              {"syncId": "lg-card", "ledgerName": "账本卡片", "currency": "CNY"})
        _push(client, hdr_push, "lg-card", "account", "acc-card",
              {"syncId": "acc-card", "name": "卡", "type": "cash",
               "currency": "CNY", "initialBalance": 0.0})
        for tx_id, payload in [
            _income_tx("tx-card-i", 100.0, "acc-card", "卡"),
            _expense_tx("tx-card-e1", 0.1, "acc-card", "卡"),
            _expense_tx("tx-card-e2", 0.7, "acc-card", "卡"),
        ]:
            _push(client, hdr_push, "lg-card", "transaction", tx_id, payload)

        r = client.get("/api/v1/read/ledgers", headers=hdr_read)
        assert r.status_code == 200, r.text
        led = next(lg for lg in r.json() if lg["ledger_id"] == "lg-card")
        # expense SUM 尾差 0.7999999999999999 → 0.8;balance 99.2
        assert led["expense_total"] == 0.8
        assert led["income_total"] == 100.0
        assert led["balance"] == 99.2
    finally:
        app.dependency_overrides.clear()

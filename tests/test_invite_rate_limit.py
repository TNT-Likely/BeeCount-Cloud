"""共享账本邀请码 preview / accept 限流与失败锁定测试套。

覆盖三层验证：
1. `InviteRedeemRateLimiter` 单元测试（可注入单调时钟、并发竞争、内存有界裁剪）
2. FastAPI `TestClient` 端点测试（爆破锁定、preview/accept 共享配额、双账号防清零、
   跨 IP 追用户、跨账号封 IP、环境变量覆写、锁定期满恢复、Prometheus 指标）
3. 真实 `uvicorn` 子进程 + `httpx` 端到端测试（独立临时 SQLite，端到端真实 HTTP 流量）
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from src.config import get_settings
from src.database import Base, get_db
from src.main import app
from src.services.invite_rate_limit import (
    InviteRateLimitDecision,
    InviteRedeemRateLimiter,
    RateLimitScope,
    invite_rate_limiter,
    reset_invite_rate_limiter,
)

SOURCE_ROOT = Path(__file__).resolve().parents[1]


class FakeClock:
    """确定性单调时钟，用于测试滑动窗口、慢速爆破与锁定期满恢复。"""

    def __init__(self, start: float = 1000.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> float:
        self.now += seconds
        return self.now


class _AppEnv:
    """单测隔离的 SQLite DB 与按客户端 IP 构造的 TestClient 工厂。"""

    def __init__(self) -> None:
        self.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=self.engine)
        self._session_factory = sessionmaker(
            bind=self.engine,
            autocommit=False,
            autoflush=False,
        )
        self._clients: dict[tuple[str, int], TestClient] = {}

        def _override_get_db():
            db = self._session_factory()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = _override_get_db

    def client(self, ip: str = "198.51.100.1", port: int = 50000) -> TestClient:
        key = (ip, port)
        client = self._clients.get(key)
        if client is None:
            client = TestClient(app, client=key)
            self._clients[key] = client
        return client

    def register(
        self,
        email: str,
        device: str,
        *,
        ip: str = "198.51.100.1",
    ) -> tuple[str, str, dict[str, str]]:
        resp = self.client(ip).post(
            "/api/v1/auth/register",
            json={
                "email": email,
                "password": "Pa$$word1!",
                "device_id": device,
                "client_type": "web",
                "device_name": f"pytest-{device}",
                "platform": "test",
            },
        )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        token = data["access_token"]
        user_id = data["user"]["id"]
        headers = {"Authorization": f"Bearer {token}", "X-Device-ID": device}
        return token, user_id, headers

    def create_ledger_and_invite(
        self,
        owner_headers: dict[str, str],
        ledger_id: str,
        name: str = "Shared Ledger",
        *,
        ip: str = "198.51.100.1",
    ) -> str:
        c = self.client(ip)
        r_ledger = c.post(
            "/api/v1/write/ledgers",
            json={"ledger_id": ledger_id, "ledger_name": name, "currency": "CNY"},
            headers=owner_headers,
        )
        assert r_ledger.status_code == 200, r_ledger.text

        r_invite = c.post(
            f"/api/v1/ledgers/{ledger_id}/invites",
            json={"role": "editor", "expires_in_hours": 24},
            headers=owner_headers,
        )
        assert r_invite.status_code == 201, r_invite.text
        return r_invite.json()["code"]

    def user_ledger_ids(
        self,
        headers: dict[str, str],
        *,
        ip: str = "198.51.100.1",
    ) -> list[str]:
        resp = self.client(ip).get("/api/v1/sync/ledgers", headers=headers)
        assert resp.status_code == 200, resp.text
        return [item["ledger_id"] for item in resp.json()]

    def close(self) -> None:
        for client in self._clients.values():
            client.close()
        self._clients.clear()
        self.engine.dispose()


@pytest.fixture(autouse=True)
def _isolate_invite_rate_limit_state() -> Iterator[None]:
    """确保每个测试前后的限流器状态、依赖覆盖与配置缓存 100% 隔离。"""
    saved_overrides = app.dependency_overrides.copy()
    reset_invite_rate_limiter()
    get_settings.cache_clear()
    try:
        yield
    finally:
        reset_invite_rate_limiter()
        app.dependency_overrides.clear()
        app.dependency_overrides.update(saved_overrides)
        get_settings.cache_clear()


@pytest.fixture
def app_env() -> Iterator[_AppEnv]:
    env = _AppEnv()
    try:
        yield env
    finally:
        env.close()


def _bad_code(idx: int) -> str:
    """构造含 O/0/I/1（合法字符表已排除）的 6 位无效邀请码，绝不与真实邀请码碰撞。"""
    return f"O0I{idx:03d}"


def _parse_prometheus_metrics(text: str) -> dict[str, float]:
    samples: dict[str, float] = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        series, _, raw_value = line.rpartition(" ")
        if series:
            samples[series] = float(raw_value)
    return samples


def _assert_lockout_429(
    resp,
    *,
    min_retry_after: int = 61,
    max_retry_after: int = 900,
) -> int:
    assert resp.status_code == 429, resp.text
    assert "Retry-After" in resp.headers, f"missing Retry-After header: {resp.headers}"
    retry_after = int(resp.headers["Retry-After"])
    assert min_retry_after <= retry_after <= max_retry_after, (
        f"unexpected lockout Retry-After={retry_after}"
    )
    body = resp.json()
    assert body["error"]["code"] == "RATE_LIMITED"
    assert "failed" in body["detail"].lower()
    assert body["error"]["message"] == body["detail"]
    return retry_after


def _assert_window_rate_limit_429(resp, *, max_retry_after: int = 60) -> int:
    assert resp.status_code == 429, resp.text
    assert "Retry-After" in resp.headers, f"missing Retry-After header: {resp.headers}"
    retry_after = int(resp.headers["Retry-After"])
    assert 1 <= retry_after <= max_retry_after, (
        f"unexpected rate-limit Retry-After={retry_after}"
    )
    body = resp.json()
    assert body["error"]["code"] == "RATE_LIMITED"
    assert "invite requests" in body["detail"].lower()
    assert "failed" not in body["detail"].lower()
    assert body["error"]["message"] == body["detail"]
    return retry_after


# ---------------------------------------------------------------------------
# 1. InviteRedeemRateLimiter 单元测试
# ---------------------------------------------------------------------------


def test_unit_sliding_window_per_user_retry_after_and_recovery() -> None:
    clock = FakeClock(1000.0)
    limiter = InviteRedeemRateLimiter(clock=clock)

    # 在 t=1000.0, 1010.0, 1025.2 发出 3 次请求（占满每分钟 3 次上限）
    assert limiter.check_and_record_request(
        "user-1", "10.0.0.1", window_seconds=60, user_max_requests=3, ip_max_requests=10
    ) == InviteRateLimitDecision(allowed=True)

    clock.advance(10.0)  # t=1010.0
    assert limiter.check_and_record_request(
        "user-1", "10.0.0.1", window_seconds=60, user_max_requests=3, ip_max_requests=10
    ) == InviteRateLimitDecision(allowed=True)

    clock.advance(15.2)  # t=1025.2
    assert limiter.check_and_record_request(
        "user-1", "10.0.0.1", window_seconds=60, user_max_requests=3, ip_max_requests=10
    ) == InviteRateLimitDecision(allowed=True)

    # 第 4 次立即被拒：最早一次在 1000.0，剩余 60 - 25.2 = 34.8 -> ceil = 35s
    denied = limiter.check_and_record_request(
        "user-1", "10.0.0.1", window_seconds=60, user_max_requests=3, ip_max_requests=10
    )
    assert denied == InviteRateLimitDecision(
        allowed=False,
        reason="rate_limit",
        scope="user",
        retry_after_seconds=35,
    )

    # 窗口到期前 0.5 秒（t=1059.5）仍被拒，且 Retry-After 向上取整至少为 1
    clock.advance(34.3)  # t=1059.5
    almost = limiter.check_and_record_request(
        "user-1", "10.0.0.1", window_seconds=60, user_max_requests=3, ip_max_requests=10
    )
    assert almost == InviteRateLimitDecision(
        allowed=False,
        reason="rate_limit",
        scope="user",
        retry_after_seconds=1,
    )

    # 推进至 t=1060.0，最早请求滑出窗口 -> 放行
    clock.advance(0.5)  # t=1060.0
    assert limiter.check_and_record_request(
        "user-1", "10.0.0.1", window_seconds=60, user_max_requests=3, ip_max_requests=10
    ) == InviteRateLimitDecision(allowed=True)

    # 再次满额，此时最早请求为 t=1010.0，剩余 10s
    denied_again = limiter.check_and_record_request(
        "user-1", "10.0.0.1", window_seconds=60, user_max_requests=3, ip_max_requests=10
    )
    assert denied_again == InviteRateLimitDecision(
        allowed=False,
        reason="rate_limit",
        scope="user",
        retry_after_seconds=10,
    )


def test_unit_sliding_window_per_ip_atomic_and_recovery() -> None:
    clock = FakeClock(2000.0)
    limiter = InviteRedeemRateLimiter(clock=clock)

    # 3 个不同用户共享同一 IP，在 t=2000.0, 2005.0, 2020.4 占满 IP 配额
    assert limiter.check_and_record_request(
        "u1", "203.0.113.10", window_seconds=60, user_max_requests=10, ip_max_requests=3
    ).allowed
    clock.advance(5.0)  # 2005.0
    assert limiter.check_and_record_request(
        "u2", "203.0.113.10", window_seconds=60, user_max_requests=10, ip_max_requests=3
    ).allowed
    clock.advance(15.4)  # 2020.4
    assert limiter.check_and_record_request(
        "u3", "203.0.113.10", window_seconds=60, user_max_requests=10, ip_max_requests=3
    ).allowed

    # 第 4 个用户同 IP 被 IP 维度拒绝：剩余 60 - 20.4 = 39.6 -> ceil = 40s
    denied = limiter.check_and_record_request(
        "u4", "203.0.113.10", window_seconds=60, user_max_requests=10, ip_max_requests=3
    )
    assert denied == InviteRateLimitDecision(
        allowed=False,
        reason="rate_limit",
        scope="ip",
        retry_after_seconds=40,
    )

    # 原子性不变式：因 IP 拒绝时，绝不消耗 u4 自己的用户配额
    assert "u4" not in limiter._user_requests
    assert limiter.check_and_record_request(
        "u4", "203.0.113.11", window_seconds=60, user_max_requests=1, ip_max_requests=3
    ).allowed

    # 推进至 t=2060.0（最早 IP 请求过期），同 IP 恢复放行
    clock.advance(39.6)  # 2060.0
    assert limiter.check_and_record_request(
        "u5", "203.0.113.10", window_seconds=60, user_max_requests=10, ip_max_requests=3
    ).allowed


def test_unit_failure_lockout_per_user_ticks_down_and_clears_history() -> None:
    clock = FakeClock(5000.0)
    limiter = InviteRedeemRateLimiter(clock=clock)

    assert limiter.record_failure(
        "attacker",
        "198.51.100.1",
        lockout_window_seconds=900,
        user_max_failures=3,
        ip_max_failures=10,
        lockout_duration_seconds=900,
    ) == []
    clock.advance(5.0)
    assert limiter.record_failure(
        "attacker",
        "198.51.100.1",
        lockout_window_seconds=900,
        user_max_failures=3,
        ip_max_failures=10,
        lockout_duration_seconds=900,
    ) == []
    assert limiter.check_and_record_request(
        "attacker", "198.51.100.1", window_seconds=60, user_max_requests=10, ip_max_requests=30
    ).allowed

    # 第 3 次失败触发 user lockout（在 t=5010.0，锁定至 5910.0）
    clock.advance(5.0)  # t=5010.0
    triggered = limiter.record_failure(
        "attacker",
        "198.51.100.1",
        lockout_window_seconds=900,
        user_max_failures=3,
        ip_max_failures=10,
        lockout_duration_seconds=900,
    )
    assert triggered == ["user"]

    decision = limiter.check_and_record_request(
        "attacker", "198.51.100.1", window_seconds=60, user_max_requests=10, ip_max_requests=30
    )
    assert decision == InviteRateLimitDecision(
        allowed=False,
        reason="lockout",
        scope="user",
        retry_after_seconds=900,
    )

    # 倒计时正确递减：推进 250.3s -> 剩余 649.7s -> ceil = 650s
    clock.advance(250.3)
    ticking = limiter.check_and_record_request(
        "attacker", "198.51.100.1", window_seconds=60, user_max_requests=10, ip_max_requests=30
    )
    assert ticking == InviteRateLimitDecision(
        allowed=False,
        reason="lockout",
        scope="user",
        retry_after_seconds=650,
    )

    # 到期前 0.1s 仍锁定，Retry-After 为 1
    clock.advance(649.6)  # t=5909.9
    near_end = limiter.check_and_record_request(
        "attacker", "198.51.100.1", window_seconds=60, user_max_requests=10, ip_max_requests=30
    )
    assert near_end == InviteRateLimitDecision(
        allowed=False,
        reason="lockout",
        scope="user",
        retry_after_seconds=1,
    )

    # 期满恢复（t=5910.0）
    clock.advance(0.1)
    assert limiter.check_and_record_request(
        "attacker", "198.51.100.1", window_seconds=60, user_max_requests=10, ip_max_requests=30
    ).allowed

    # 触发锁定时旧失败记录已清空：解锁后偶尔手误 1 次不会立刻二次锁定
    post_expiry_typo = limiter.record_failure(
        "attacker",
        "198.51.100.1",
        lockout_window_seconds=900,
        user_max_failures=3,
        ip_max_failures=10,
        lockout_duration_seconds=900,
    )
    assert post_expiry_typo == []
    assert limiter.check_and_record_request(
        "attacker", "198.51.100.1", window_seconds=60, user_max_requests=10, ip_max_requests=30
    ).allowed


def test_unit_failure_lockout_per_ip_ticks_down_and_clears_history() -> None:
    clock = FakeClock(8000.0)
    limiter = InviteRedeemRateLimiter(clock=clock)
    shared_ip = "203.0.113.99"

    # u1 失败 2 次 -> 锁 u1（IP 累计 2）
    assert limiter.record_failure(
        "u1", shared_ip, lockout_window_seconds=900, user_max_failures=2, ip_max_failures=5, lockout_duration_seconds=600
    ) == []
    assert limiter.record_failure(
        "u1", shared_ip, lockout_window_seconds=900, user_max_failures=2, ip_max_failures=5, lockout_duration_seconds=600
    ) == ["user"]

    # u2 失败 2 次 -> 锁 u2（IP 累计 4）
    assert limiter.record_failure(
        "u2", shared_ip, lockout_window_seconds=900, user_max_failures=2, ip_max_failures=5, lockout_duration_seconds=600
    ) == []
    assert limiter.record_failure(
        "u2", shared_ip, lockout_window_seconds=900, user_max_failures=2, ip_max_failures=5, lockout_duration_seconds=600
    ) == ["user"]

    # u3 失败 1 次 -> IP 累计达到 5，触发 IP 锁定
    assert limiter.record_failure(
        "u3", shared_ip, lockout_window_seconds=900, user_max_failures=2, ip_max_failures=5, lockout_duration_seconds=600
    ) == ["ip"]

    # 全新账号 u4 在同 IP 上首次尝试即被 IP lockout 拦截
    blocked = limiter.check_and_record_request(
        "u4", shared_ip, window_seconds=60, user_max_requests=10, ip_max_requests=30
    )
    assert blocked == InviteRateLimitDecision(
        allowed=False,
        reason="lockout",
        scope="ip",
        retry_after_seconds=600,
    )

    # 倒计时递减：推进 100.2s -> 剩余 499.8s -> ceil = 500s
    clock.advance(100.2)
    ticking = limiter.check_and_record_request(
        "u4", shared_ip, window_seconds=60, user_max_requests=10, ip_max_requests=30
    )
    assert ticking == InviteRateLimitDecision(
        allowed=False,
        reason="lockout",
        scope="ip",
        retry_after_seconds=500,
    )

    # 锁定期满恢复（累计推进 600s），且旧 IP 失败计数已清零，单次失败不会立即重锁
    clock.advance(499.8)
    assert limiter.check_and_record_request(
        "u4", shared_ip, window_seconds=60, user_max_requests=10, ip_max_requests=30
    ).allowed
    assert limiter.record_failure(
        "u4", shared_ip, lockout_window_seconds=900, user_max_failures=2, ip_max_failures=5, lockout_duration_seconds=600
    ) == []
    assert limiter.check_and_record_request(
        "u5", shared_ip, window_seconds=60, user_max_requests=10, ip_max_requests=30
    ).allowed


def test_unit_slow_drip_failures_trigger_lockout() -> None:
    clock = FakeClock(10_000.0)
    limiter = InviteRedeemRateLimiter(clock=clock)

    # 每 61 秒尝试 1 次失败（永不触发 60s 滑动请求限流），第 10 次在 549s (<900s) 内触发锁定
    for attempt in range(1, 11):
        decision = limiter.check_and_record_request(
            "slow-attacker",
            "198.51.100.77",
            window_seconds=60,
            user_max_requests=10,
            ip_max_requests=30,
        )
        assert decision.allowed, f"attempt {attempt} should pass sliding window"

        triggered = limiter.record_failure(
            "slow-attacker",
            "198.51.100.77",
            lockout_window_seconds=900,
            user_max_failures=10,
            ip_max_failures=30,
            lockout_duration_seconds=900,
        )
        if attempt < 10:
            assert triggered == []
            clock.advance(61.0)
        else:
            assert triggered == ["user"]

    # 再等 61s 后发起第 11 次尝试：滑动窗口完全空闲，但仍被 900s 锁定拦截
    clock.advance(61.0)
    blocked = limiter.check_and_record_request(
        "slow-attacker",
        "198.51.100.77",
        window_seconds=60,
        user_max_requests=10,
        ip_max_requests=30,
    )
    assert blocked == InviteRateLimitDecision(
        allowed=False,
        reason="lockout",
        scope="user",
        retry_after_seconds=900 - 61,
    )


def test_unit_expired_failures_do_not_trigger_lockout() -> None:
    clock = FakeClock(20_000.0)
    limiter = InviteRedeemRateLimiter(clock=clock)

    # 记录 4 次失败（阈值 5）
    for _ in range(4):
        assert limiter.record_failure(
            "u-typo",
            "198.51.100.2",
            lockout_window_seconds=900,
            user_max_failures=5,
            ip_max_failures=20,
            lockout_duration_seconds=900,
        ) == []
        clock.advance(10.0)

    # 推进到第 1 次失败刚好过期（20_000 + 900 = 20_900，当前 20_040 -> 再推进 860s）
    clock.advance(860.0)
    # 此时仅保留最近 3 次 + 本次 = 4 次，不触发锁定
    assert limiter.record_failure(
        "u-typo",
        "198.51.100.2",
        lockout_window_seconds=900,
        user_max_failures=5,
        ip_max_failures=20,
        lockout_duration_seconds=900,
    ) == []
    assert limiter.check_and_record_request(
        "u-typo", "198.51.100.2", window_seconds=60, user_max_requests=10, ip_max_requests=30
    ).allowed

    # 全部旧失败都超过 900s 后，再来 4 次失败仍然不会触发锁定
    clock.advance(901.0)
    for _ in range(4):
        assert limiter.record_failure(
            "u-typo",
            "198.51.100.2",
            lockout_window_seconds=900,
            user_max_failures=5,
            ip_max_failures=20,
            lockout_duration_seconds=900,
        ) == []
    assert limiter.check_and_record_request(
        "u-typo", "198.51.100.2", window_seconds=60, user_max_requests=10, ip_max_requests=30
    ).allowed


def test_unit_bounded_memory_pruning_drops_stale_keys() -> None:
    clock = FakeClock(30_000.0)
    limiter = InviteRedeemRateLimiter(clock=clock, prune_key_threshold=10)

    # 写入 8 组独立 (user, ip) 请求键（16 个键 > threshold=10）
    for i in range(8):
        assert limiter.check_and_record_request(
            f"req-u-{i}",
            f"198.51.100.{i + 1}",
            window_seconds=60,
            user_max_requests=10,
            ip_max_requests=30,
        ).allowed
    assert len(limiter._user_requests) == 8
    assert len(limiter._ip_requests) == 8

    # 推进超过窗口（61s > window=60s 且 >= min_interval=10s）后写入 1 个新键，触发全量过期裁剪
    clock.advance(61.0)
    assert limiter.check_and_record_request(
        "req-fresh",
        "198.51.100.250",
        window_seconds=60,
        user_max_requests=10,
        ip_max_requests=30,
    ).allowed
    assert set(limiter._user_requests.keys()) == {"req-fresh"}
    assert set(limiter._ip_requests.keys()) == {"198.51.100.250"}

    # 同理验证失败桶与已过期锁定键的有界裁剪
    limiter.reset()
    for i in range(6):
        # 偶数组直接触发锁定（生成 lockout 键），奇数组保留 failure 键；合计 > threshold=10
        max_fail = 1 if i % 2 == 0 else 5
        limiter.record_failure(
            f"fail-u-{i}",
            f"203.0.113.{i + 1}",
            lockout_window_seconds=120,
            user_max_failures=max_fail,
            ip_max_failures=max_fail,
            lockout_duration_seconds=60,
        )
    assert len(limiter._user_lockouts) == 3
    assert len(limiter._ip_lockouts) == 3
    assert len(limiter._user_failures) == 3
    assert len(limiter._ip_failures) == 3

    # 推进超过 lockout_window_seconds 与 lockout_duration_seconds
    clock.advance(121.0)
    limiter.record_failure(
        "fail-fresh",
        "203.0.113.250",
        lockout_window_seconds=120,
        user_max_failures=5,
        ip_max_failures=5,
        lockout_duration_seconds=60,
    )
    assert set(limiter._user_failures.keys()) == {"fail-fresh"}
    assert set(limiter._ip_failures.keys()) == {"203.0.113.250"}
    assert limiter._user_lockouts == {}
    assert limiter._ip_lockouts == {}


def test_unit_thread_safety_enforces_exact_cap_under_concurrency() -> None:
    limiter = InviteRedeemRateLimiter()
    workers = 32
    user_cap = 10

    # 同用户高并发竞争：严格只放行 10 次，零超放
    barrier = Barrier(workers)

    def _call_user(_: int) -> InviteRateLimitDecision:
        barrier.wait()
        return limiter.check_and_record_request(
            "concurrent-user",
            "198.51.100.5",
            window_seconds=60,
            user_max_requests=user_cap,
            ip_max_requests=100,
        )

    with ThreadPoolExecutor(max_workers=workers) as pool:
        decisions = list(pool.map(_call_user, range(workers)))

    allowed = [d for d in decisions if d.allowed]
    rejected = [d for d in decisions if not d.allowed]
    assert len(allowed) == user_cap
    assert len(rejected) == workers - user_cap
    assert all(d.reason == "rate_limit" and d.scope == "user" for d in rejected)

    # 同 IP 多账号高并发竞争：严格只放行 12 次，零超放
    limiter.reset()
    ip_cap = 12
    ip_barrier = Barrier(workers)

    def _call_ip(idx: int) -> InviteRateLimitDecision:
        ip_barrier.wait()
        return limiter.check_and_record_request(
            f"concurrent-u-{idx}",
            "198.51.100.6",
            window_seconds=60,
            user_max_requests=10,
            ip_max_requests=ip_cap,
        )

    with ThreadPoolExecutor(max_workers=workers) as pool:
        ip_decisions = list(pool.map(_call_ip, range(workers)))

    assert sum(1 for d in ip_decisions if d.allowed) == ip_cap
    assert sum(
        1 for d in ip_decisions if not d.allowed and d.reason == "rate_limit" and d.scope == "ip"
    ) == workers - ip_cap

    # 并发失败记录：15 次并发失败（阈值 10）恰好触发 1 次 user lockout 且最终处于锁定态
    limiter.reset()
    fail_workers = 15
    fail_barrier = Barrier(fail_workers)

    def _record_fail(_: int) -> list[RateLimitScope]:
        fail_barrier.wait()
        return limiter.record_failure(
            "fail-race-user",
            "198.51.100.7",
            lockout_window_seconds=900,
            user_max_failures=10,
            ip_max_failures=100,
            lockout_duration_seconds=900,
        )

    with ThreadPoolExecutor(max_workers=fail_workers) as pool:
        trigger_lists = list(pool.map(_record_fail, range(fail_workers)))

    user_triggers = sum(1 for scopes in trigger_lists if "user" in scopes)
    assert user_triggers == 1
    post = limiter.check_and_record_request(
        "fail-race-user",
        "198.51.100.7",
        window_seconds=60,
        user_max_requests=10,
        ip_max_requests=100,
    )
    assert post.allowed is False
    assert post.reason == "lockout"
    assert post.scope == "user"


# ---------------------------------------------------------------------------
# 2. FastAPI TestClient 端点测试
# ---------------------------------------------------------------------------


def test_endpoint_accept_brute_force_triggers_lockout(app_env: _AppEnv) -> None:
    _, _, attacker_headers = app_env.register("attacker1@test.local", "dev-att-1")
    client = app_env.client()

    for i in range(10):
        resp = client.post(f"/api/v1/invites/{_bad_code(i)}/accept", headers=attacker_headers)
        assert resp.status_code == 404, resp.text

    blocked = client.post(f"/api/v1/invites/{_bad_code(10)}/accept", headers=attacker_headers)
    retry_after = _assert_lockout_429(blocked, min_retry_after=850, max_retry_after=900)
    assert retry_after > 60


def test_endpoint_valid_code_blocked_while_locked_out_and_invite_unconsumed(
    app_env: _AppEnv,
) -> None:
    _, _, owner_headers = app_env.register("owner-lock@test.local", "dev-owner-lock")
    _, _, attacker_headers = app_env.register("attacker-lock@test.local", "dev-att-lock")
    _, _, legit_headers = app_env.register("legit-lock@test.local", "dev-legit-lock")

    valid_code = app_env.create_ledger_and_invite(owner_headers, "secret-family-1", "Family")
    client = app_env.client()

    # 攻击者连续 10 次猜错触发锁定
    for i in range(10):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/accept", headers=attacker_headers)
        assert r.status_code == 404, r.text

    # 锁定期内，即使拿到真实有效邀请码，/accept 和 /preview 均返回 429
    r_accept = client.post(f"/api/v1/invites/{valid_code}/accept", headers=attacker_headers)
    _assert_lockout_429(r_accept, min_retry_after=850, max_retry_after=900)

    r_preview = client.post(f"/api/v1/invites/{valid_code}/preview", headers=attacker_headers)
    _assert_lockout_429(r_preview, min_retry_after=850, max_retry_after=900)

    # 攻击者未加入账本
    assert "secret-family-1" not in app_env.user_ledger_ids(attacker_headers)

    # 邀请码未被消耗：合法用户仍可正常 preview + accept 并看到账本
    r_legit_preview = client.post(f"/api/v1/invites/{valid_code}/preview", headers=legit_headers)
    assert r_legit_preview.status_code == 200, r_legit_preview.text
    assert r_legit_preview.json()["ledger_external_id"] == "secret-family-1"

    r_legit_accept = client.post(f"/api/v1/invites/{valid_code}/accept", headers=legit_headers)
    assert r_legit_accept.status_code == 200, r_legit_accept.text
    assert r_legit_accept.json()["role"] == "editor"
    assert r_legit_accept.json()["member_count"] == 2
    assert "secret-family-1" in app_env.user_ledger_ids(legit_headers)


def test_endpoint_preview_oracle_blocked_and_shared_budget_with_accept(
    app_env: _AppEnv,
) -> None:
    _, _, owner_headers = app_env.register("owner-prev@test.local", "dev-owner-prev")
    _, _, attacker_headers = app_env.register("attacker-prev@test.local", "dev-att-prev")
    _, _, legit_headers = app_env.register("legit-prev@test.local", "dev-legit-prev")

    valid_code = app_env.create_ledger_and_invite(owner_headers, "oracle-ledger", "Oracle")
    client = app_env.client()

    # 仅打 /preview 10 次无效码 -> 触发锁定
    for i in range(10):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/preview", headers=attacker_headers)
        assert r.status_code == 404, r.text

    # 第 11 次 /preview 被锁
    r_prev_11 = client.post(f"/api/v1/invites/{_bad_code(10)}/preview", headers=attacker_headers)
    _assert_lockout_429(r_prev_11, min_retry_after=850, max_retry_after=900)

    # 共享配额：立刻用真实码调 /accept 同样被 429 锁定
    r_acc_valid = client.post(f"/api/v1/invites/{valid_code}/accept", headers=attacker_headers)
    _assert_lockout_429(r_acc_valid, min_retry_after=850, max_retry_after=900)
    assert "oracle-ledger" not in app_env.user_ledger_ids(attacker_headers)

    # 合法用户仍可接受该有效码
    r_legit = client.post(f"/api/v1/invites/{valid_code}/accept", headers=legit_headers)
    assert r_legit.status_code == 200, r_legit.text


def test_endpoint_mixed_preview_and_accept_share_failure_counter(app_env: _AppEnv) -> None:
    _, _, owner_headers = app_env.register("owner-mix@test.local", "dev-owner-mix")
    _, _, attacker_headers = app_env.register("attacker-mix@test.local", "dev-att-mix")

    valid_code = app_env.create_ledger_and_invite(owner_headers, "mixed-ledger", "Mixed")
    client = app_env.client()

    # 5 次无效 /preview + 5 次无效 /accept = 10 次失败 -> 触发锁定
    for i in range(5):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/preview", headers=attacker_headers)
        assert r.status_code == 404, r.text
    for i in range(5, 10):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/accept", headers=attacker_headers)
        assert r.status_code == 404, r.text

    # 第 11 次无论调 /preview 还是 /accept（含有效码）均返回 429 lockout
    r_prev = client.post(f"/api/v1/invites/{valid_code}/preview", headers=attacker_headers)
    _assert_lockout_429(r_prev, min_retry_after=850, max_retry_after=900)

    r_acc = client.post(f"/api/v1/invites/{valid_code}/accept", headers=attacker_headers)
    _assert_lockout_429(r_acc, min_retry_after=850, max_retry_after=900)


def test_endpoint_sliding_window_without_failures(
    app_env: _AppEnv,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = FakeClock(40_000.0)
    monkeypatch.setattr(invite_rate_limiter, "_clock", clock)

    _, _, owner_headers = app_env.register("owner-win@test.local", "dev-owner-win")
    _, _, viewer_headers = app_env.register("viewer-win@test.local", "dev-viewer-win")

    valid_code = app_env.create_ledger_and_invite(owner_headers, "window-ledger", "Window")
    client = app_env.client()

    # 10 次合法 /preview 全部 200 OK（0 次失败）
    for _ in range(10):
        r = client.post(f"/api/v1/invites/{valid_code}/preview", headers=viewer_headers)
        assert r.status_code == 200, r.text

    # 第 11 次触发 60s 滑动请求窗口限流（非失败锁定）
    r_limited = client.post(f"/api/v1/invites/{valid_code}/preview", headers=viewer_headers)
    _assert_window_rate_limit_429(r_limited, max_retry_after=60)

    # /accept 共享同一滑动窗口，也被 60s 限流拦截
    r_accept_limited = client.post(f"/api/v1/invites/{valid_code}/accept", headers=viewer_headers)
    _assert_window_rate_limit_429(r_accept_limited, max_retry_after=60)

    # 推进 60s 窗口过期后立即恢复（没有触发 900s 锁定）
    clock.advance(60.0)
    r_ok = client.post(f"/api/v1/invites/{valid_code}/accept", headers=viewer_headers)
    assert r_ok.status_code == 200, r_ok.text


def test_endpoint_success_does_not_reset_failure_counter(
    app_env: _AppEnv,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """防双账号清零绕过：9 次失败 -> 接受同伙有效码成功 -> 第 10 次失败仍触发锁定。"""
    clock = FakeClock(50_000.0)
    monkeypatch.setattr(invite_rate_limiter, "_clock", clock)

    _, _, victim_headers = app_env.register("victim-bypass@test.local", "dev-victim-bypass")
    _, _, accomplice_headers = app_env.register("accomplice@test.local", "dev-accomplice")
    _, _, attacker_headers = app_env.register("attacker-bypass@test.local", "dev-att-bypass")

    victim_code = app_env.create_ledger_and_invite(victim_headers, "victim-ledger", "Victim")
    dummy_code = app_env.create_ledger_and_invite(accomplice_headers, "dummy-ledger", "Dummy")
    client = app_env.client()

    # 9 次无效 /accept（累计 9 次失败）
    for i in range(9):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/accept", headers=attacker_headers)
        assert r.status_code == 404, r.text

    # 第 10 次请求：接受同伙创建的合法邀请码 -> 200 OK（不可清零失败计数）
    r_dummy = client.post(f"/api/v1/invites/{dummy_code}/accept", headers=attacker_headers)
    assert r_dummy.status_code == 200, r_dummy.text
    assert "dummy-ledger" in app_env.user_ledger_ids(attacker_headers)

    # 等 60s 滑动请求窗口自然过期（但仍在 900s 失败统计窗口内）
    clock.advance(61.0)

    # 再来 1 次无效 /accept -> 第 10 次失败精准触发锁定
    r_10th_fail = client.post(f"/api/v1/invites/{_bad_code(99)}/accept", headers=attacker_headers)
    assert r_10th_fail.status_code == 404, r_10th_fail.text

    # 下一请求即便提交受害者的真实有效码，也直接 429 锁定
    r_blocked = client.post(f"/api/v1/invites/{victim_code}/accept", headers=attacker_headers)
    retry_after = _assert_lockout_429(r_blocked, min_retry_after=899, max_retry_after=900)
    assert retry_after == 900
    assert "victim-ledger" not in app_env.user_ledger_ids(attacker_headers)


def test_endpoint_per_user_enforcement_across_rotating_ips(app_env: _AppEnv) -> None:
    _, _, owner_headers = app_env.register(
        "owner-rot@test.local", "dev-owner-rot", ip="198.51.100.1"
    )
    _, _, attacker_headers = app_env.register(
        "attacker-rot@test.local", "dev-att-rot", ip="198.51.100.1"
    )
    _, _, legit_headers = app_env.register(
        "legit-rot@test.local", "dev-legit-rot", ip="198.51.100.11"
    )

    valid_code = app_env.create_ledger_and_invite(
        owner_headers, "rotating-ip-ledger", "Rotating", ip="198.51.100.1"
    )

    # 同一账号轮换 10 个不同 IP，各猜错 1 次
    for i in range(10):
        ip = f"198.51.100.{i + 1}"
        r = app_env.client(ip).post(
            f"/api/v1/invites/{_bad_code(i)}/accept", headers=attacker_headers
        )
        assert r.status_code == 404, r.text

    # 第 11 个全新 IP 仍按 user_id 锁定，即使使用真实有效码也返回 429
    r_blocked = app_env.client("198.51.100.11").post(
        f"/api/v1/invites/{valid_code}/accept", headers=attacker_headers
    )
    _assert_lockout_429(r_blocked, min_retry_after=850, max_retry_after=900)
    assert "rotating-ip-ledger" not in app_env.user_ledger_ids(
        attacker_headers, ip="198.51.100.11"
    )

    # 同 IP 上的无辜用户不受影响，可正常接受有效码
    r_legit = app_env.client("198.51.100.11").post(
        f"/api/v1/invites/{valid_code}/accept", headers=legit_headers
    )
    assert r_legit.status_code == 200, r_legit.text


def test_endpoint_per_ip_enforcement_across_multiple_accounts(app_env: _AppEnv) -> None:
    attacker_ip = "203.0.113.50"
    clean_ip = "203.0.113.51"

    _, _, owner_headers = app_env.register("owner-ip@test.local", "dev-owner-ip", ip=clean_ip)
    valid_code = app_env.create_ledger_and_invite(
        owner_headers, "ip-cap-ledger", "IPCap", ip=clean_ip
    )

    # 3 个不同账号从同一 IP 各失败 10 次（合计 30 次 IP 失败 -> 触发 IP 锁定）
    for acct_idx in range(3):
        _, _, headers = app_env.register(
            f"bot-{acct_idx}@test.local", f"dev-bot-{acct_idx}", ip=attacker_ip
        )
        for guess_idx in range(10):
            r = app_env.client(attacker_ip).post(
                f"/api/v1/invites/{_bad_code(acct_idx * 10 + guess_idx)}/accept",
                headers=headers,
            )
            assert r.status_code == 404, r.text

    # 第 4 个全新账号从同一 IP 首次请求（哪怕是有效邀请码）立即被 429 IP lockout 拦截
    _, _, fresh_headers = app_env.register("fresh-4th@test.local", "dev-fresh-4th", ip=attacker_ip)
    r_first = app_env.client(attacker_ip).post(
        f"/api/v1/invites/{valid_code}/accept", headers=fresh_headers
    )
    _assert_lockout_429(r_first, min_retry_after=850, max_retry_after=900)
    assert "ip-cap-ledger" not in app_env.user_ledger_ids(fresh_headers, ip=attacker_ip)

    # 换到干净 IP 后，该全新账号仍可接受未消耗的有效码（证明上面确实是按 IP 锁定）
    r_clean = app_env.client(clean_ip).post(
        f"/api/v1/invites/{valid_code}/accept", headers=fresh_headers
    )
    assert r_clean.status_code == 200, r_clean.text
    assert "ip-cap-ledger" in app_env.user_ledger_ids(fresh_headers, ip=clean_ip)


def test_endpoint_innocent_user_unaffected_by_attacker_lockout(app_env: _AppEnv) -> None:
    shared_nat_ip = "198.51.100.20"
    _, _, owner_headers = app_env.register(
        "owner-innocent@test.local", "dev-owner-inn", ip=shared_nat_ip
    )
    _, _, attacker_headers = app_env.register(
        "attacker-a@test.local", "dev-att-a", ip=shared_nat_ip
    )
    _, _, innocent_headers = app_env.register(
        "innocent-b@test.local", "dev-inn-b", ip=shared_nat_ip
    )

    valid_code = app_env.create_ledger_and_invite(
        owner_headers, "innocent-ledger", "Team", ip=shared_nat_ip
    )
    client = app_env.client(shared_nat_ip)

    # 攻击者 A 猜错 10 次触发账号锁定（IP 失败 10 < 30，未触及 IP 封锁）
    for i in range(10):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/accept", headers=attacker_headers)
        assert r.status_code == 404, r.text
    r_att_blocked = client.post(f"/api/v1/invites/{valid_code}/accept", headers=attacker_headers)
    _assert_lockout_429(r_att_blocked, min_retry_after=850, max_retry_after=900)

    # 同 NAT IP 下的无辜用户 B 可正常 preview 和 accept 并加入账本
    r_prev = client.post(f"/api/v1/invites/{valid_code}/preview", headers=innocent_headers)
    assert r_prev.status_code == 200, r_prev.text
    r_acc = client.post(f"/api/v1/invites/{valid_code}/accept", headers=innocent_headers)
    assert r_acc.status_code == 200, r_acc.text
    assert r_acc.json()["role"] == "editor"
    assert "innocent-ledger" in app_env.user_ledger_ids(innocent_headers, ip=shared_nat_ip)


def test_endpoint_legitimate_user_with_few_typos_succeeds(app_env: _AppEnv) -> None:
    _, _, owner_headers = app_env.register("owner-typo@test.local", "dev-owner-typo")
    _, _, user_headers = app_env.register("legit-typo@test.local", "dev-legit-typo")

    valid_code = app_env.create_ledger_and_invite(owner_headers, "typo-ledger", "Home")
    client = app_env.client()

    # 手误输错 3 次 /preview
    for i in range(3):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/preview", headers=user_headers)
        assert r.status_code == 404, r.text

    # 随后输入正确邀请码 -> preview 200 + accept 200
    r_prev = client.post(f"/api/v1/invites/{valid_code}/preview", headers=user_headers)
    assert r_prev.status_code == 200, r_prev.text
    assert r_prev.json()["ledger_external_id"] == "typo-ledger"

    r_acc = client.post(f"/api/v1/invites/{valid_code}/accept", headers=user_headers)
    assert r_acc.status_code == 200, r_acc.text
    assert r_acc.json()["role"] == "editor"
    assert r_acc.json()["member_count"] == 2
    assert "typo-ledger" in app_env.user_ledger_ids(user_headers)


def test_endpoint_env_var_configuration_override(
    app_env: _AppEnv,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("INVITE_RATE_LIMIT_MAX_REQUESTS", "3")
    monkeypatch.setenv("INVITE_LOCKOUT_MAX_FAILURES", "2")
    monkeypatch.setenv("INVITE_LOCKOUT_DURATION_SECONDS", "120")
    get_settings.cache_clear()

    _, _, owner_headers = app_env.register("owner-env@test.local", "dev-owner-env")
    _, _, fail_user_headers = app_env.register("fail-env@test.local", "dev-fail-env")
    _, _, burst_user_headers = app_env.register("burst-env@test.local", "dev-burst-env")

    valid_code = app_env.create_ledger_and_invite(owner_headers, "env-ledger", "EnvTest")
    client = app_env.client()

    # 失败锁定阈值覆写为 2，锁定时长覆写为 120s
    for i in range(2):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/preview", headers=fail_user_headers)
        assert r.status_code == 404, r.text
    r_locked = client.post(f"/api/v1/invites/{valid_code}/preview", headers=fail_user_headers)
    _assert_lockout_429(r_locked, min_retry_after=61, max_retry_after=120)

    # 请求窗口阈值覆写为 3
    for _ in range(3):
        r = client.post(f"/api/v1/invites/{valid_code}/preview", headers=burst_user_headers)
        assert r.status_code == 200, r.text
    r_burst = client.post(f"/api/v1/invites/{valid_code}/preview", headers=burst_user_headers)
    _assert_window_rate_limit_429(r_burst, max_retry_after=60)


def test_endpoint_lockout_expiry_recovery(
    app_env: _AppEnv,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = FakeClock(60_000.0)
    monkeypatch.setattr(invite_rate_limiter, "_clock", clock)

    _, _, owner_headers = app_env.register("owner-rec@test.local", "dev-owner-rec")
    _, _, user_headers = app_env.register("user-rec@test.local", "dev-user-rec")

    valid_code = app_env.create_ledger_and_invite(owner_headers, "recovery-ledger", "Recovery")
    client = app_env.client()

    for i in range(10):
        r = client.post(f"/api/v1/invites/{_bad_code(i)}/accept", headers=user_headers)
        assert r.status_code == 404, r.text

    # t=60000: 立即锁定，Retry-After == 900
    r_t0 = client.post(f"/api/v1/invites/{valid_code}/accept", headers=user_headers)
    assert _assert_lockout_429(r_t0, min_retry_after=900, max_retry_after=900) == 900

    # t=60899: 到期前 1s 仍锁定，Retry-After == 1
    clock.advance(899.0)
    r_almost = client.post(f"/api/v1/invites/{valid_code}/accept", headers=user_headers)
    assert _assert_lockout_429(r_almost, min_retry_after=1, max_retry_after=1) == 1

    # t=60900: 锁定期满，用户重新提交有效邀请码成功加入
    clock.advance(1.0)
    r_preview = client.post(f"/api/v1/invites/{valid_code}/preview", headers=user_headers)
    assert r_preview.status_code == 200, r_preview.text
    r_accept = client.post(f"/api/v1/invites/{valid_code}/accept", headers=user_headers)
    assert r_accept.status_code == 200, r_accept.text
    assert "recovery-ledger" in app_env.user_ledger_ids(user_headers)


def test_endpoint_metrics_and_retry_after_header(
    app_env: _AppEnv,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 调低阈值便于在单测内同时覆盖 user rate_limit、user lockout 与 ip lockout 三类指标
    monkeypatch.setenv("INVITE_RATE_LIMIT_MAX_REQUESTS", "2")
    monkeypatch.setenv("INVITE_IP_RATE_LIMIT_MAX_REQUESTS", "50")
    monkeypatch.setenv("INVITE_LOCKOUT_MAX_FAILURES", "2")
    monkeypatch.setenv("INVITE_IP_LOCKOUT_MAX_FAILURES", "4")
    monkeypatch.setenv("INVITE_LOCKOUT_DURATION_SECONDS", "300")
    get_settings.cache_clear()

    client = app_env.client("198.51.100.88")
    before_text = client.get("/metrics").text
    before = _parse_prometheus_metrics(before_text)

    _, _, owner_headers = app_env.register(
        "owner-met@test.local", "dev-owner-met", ip="198.51.100.88"
    )
    _, _, burst_headers = app_env.register(
        "burst-met@test.local", "dev-burst-met", ip="198.51.100.88"
    )
    _, _, fail1_headers = app_env.register(
        "fail1-met@test.local", "dev-fail1-met", ip="198.51.100.88"
    )
    _, _, fail2_headers = app_env.register(
        "fail2-met@test.local", "dev-fail2-met", ip="198.51.100.88"
    )
    _, _, fresh_headers = app_env.register(
        "fresh-met@test.local", "dev-fresh-met", ip="198.51.100.88"
    )

    valid_code = app_env.create_ledger_and_invite(
        owner_headers, "metrics-ledger", "Metrics", ip="198.51.100.88"
    )

    # 1) 触发 preview + rate_limit + user
    for _ in range(2):
        assert client.post(
            f"/api/v1/invites/{valid_code}/preview", headers=burst_headers
        ).status_code == 200
    r_rl = client.post(f"/api/v1/invites/{valid_code}/preview", headers=burst_headers)
    _assert_window_rate_limit_429(r_rl, max_retry_after=60)

    # 2) fail1 失败 2 次 -> user lockout (+1)，随后被拦截 -> accept + lockout + user (+1)
    for i in range(2):
        assert client.post(
            f"/api/v1/invites/{_bad_code(i)}/accept", headers=fail1_headers
        ).status_code == 404
    r_ulock = client.post(f"/api/v1/invites/{valid_code}/accept", headers=fail1_headers)
    _assert_lockout_429(r_ulock, min_retry_after=61, max_retry_after=300)

    # 3) fail2 失败 2 次 -> user lockout (+1) 且累计 IP 失败达到 4 -> ip lockout (+1)
    for i in range(2, 4):
        assert client.post(
            f"/api/v1/invites/{_bad_code(i)}/accept", headers=fail2_headers
        ).status_code == 404
    # fresh 用户同 IP 首次尝试 -> accept + lockout + ip (+1)
    r_iplock = client.post(f"/api/v1/invites/{valid_code}/accept", headers=fresh_headers)
    _assert_lockout_429(r_iplock, min_retry_after=61, max_retry_after=300)

    metrics_resp = client.get("/metrics")
    assert metrics_resp.status_code == 200
    after_text = metrics_resp.text
    after = _parse_prometheus_metrics(after_text)

    assert "# TYPE beecount_shared_ledger_invites_rate_limited_total counter" in after_text
    assert "# TYPE beecount_shared_ledger_invites_lockouts_total counter" in after_text

    k_preview_rl = (
        'beecount_shared_ledger_invites_rate_limited_total'
        '{action="preview",reason="rate_limit",scope="user"}'
    )
    k_accept_ulock = (
        'beecount_shared_ledger_invites_rate_limited_total'
        '{action="accept",reason="lockout",scope="user"}'
    )
    k_accept_iplock = (
        'beecount_shared_ledger_invites_rate_limited_total'
        '{action="accept",reason="lockout",scope="ip"}'
    )
    k_lockout_user = 'beecount_shared_ledger_invites_lockouts_total{scope="user"}'
    k_lockout_ip = 'beecount_shared_ledger_invites_lockouts_total{scope="ip"}'

    assert after.get(k_preview_rl, 0.0) - before.get(k_preview_rl, 0.0) == 1.0
    assert after.get(k_accept_ulock, 0.0) - before.get(k_accept_ulock, 0.0) == 1.0
    assert after.get(k_accept_iplock, 0.0) - before.get(k_accept_iplock, 0.0) == 1.0
    assert after.get(k_lockout_user, 0.0) - before.get(k_lockout_user, 0.0) == 2.0
    assert after.get(k_lockout_ip, 0.0) - before.get(k_lockout_ip, 0.0) == 1.0


# ---------------------------------------------------------------------------
# 3. 真实 uvicorn 子进程 + httpx 端到端测试
# ---------------------------------------------------------------------------

_LIVE_UVICORN_CHILD = textwrap.dedent(
    """
    import json
    import threading
    import time

    import httpx
    import uvicorn

    from src import models  # noqa: F401
    from src.database import Base, engine

    Base.metadata.create_all(bind=engine)
    from src.main import app

    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=0, log_level="critical", lifespan="off")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    deadline = time.time() + 30
    while not server.started:
        if time.time() > deadline:
            raise RuntimeError("uvicorn did not start within 30s")
        time.sleep(0.05)

    port = server.servers[0].sockets[0].getsockname()[1]

    def register(client: httpx.Client, email: str, device: str) -> dict:
        resp = client.post(
            "/api/v1/auth/register",
            json={
                "email": email,
                "password": "Pa$$word1!",
                "device_id": device,
                "client_type": "web",
                "device_name": f"live-{device}",
                "platform": "test",
            },
        )
        assert resp.status_code == 200, resp.text
        token = resp.json()["access_token"]
        return {"Authorization": f"Bearer {token}", "X-Device-ID": device}

    try:
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=10.0) as client:
            owner_h = register(client, "live-owner@test.local", "live-owner-dev")
            attacker_h = register(client, "live-attacker@test.local", "live-att-dev")
            legit_h = register(client, "live-legit@test.local", "live-legit-dev")

            r_ledger = client.post(
                "/api/v1/write/ledgers",
                json={"ledger_id": "live-shared", "ledger_name": "Live Family", "currency": "CNY"},
                headers=owner_h,
            )
            assert r_ledger.status_code == 200, r_ledger.text

            r_inv = client.post(
                "/api/v1/ledgers/live-shared/invites",
                json={"role": "editor", "expires_in_hours": 24},
                headers=owner_h,
            )
            assert r_inv.status_code == 201, r_inv.text
            valid_code = r_inv.json()["code"]

            guess_statuses = []
            for i in range(10):
                r = client.post(f"/api/v1/invites/O0I{i:03d}/accept", headers=attacker_h)
                guess_statuses.append(r.status_code)

            r_11th = client.post("/api/v1/invites/O0I099/accept", headers=attacker_h)
            r_att_valid = client.post(f"/api/v1/invites/{valid_code}/accept", headers=attacker_h)

            r_att_ledgers = client.get("/api/v1/sync/ledgers", headers=attacker_h)
            assert r_att_ledgers.status_code == 200, r_att_ledgers.text
            attacker_ledgers = [lg["ledger_id"] for lg in r_att_ledgers.json()]

            r_legit_preview = client.post(
                f"/api/v1/invites/{valid_code}/preview", headers=legit_h
            )
            r_legit_accept = client.post(
                f"/api/v1/invites/{valid_code}/accept", headers=legit_h
            )
            r_legit_ledgers = client.get("/api/v1/sync/ledgers", headers=legit_h)
            assert r_legit_ledgers.status_code == 200, r_legit_ledgers.text
            legit_ledgers = [lg["ledger_id"] for lg in r_legit_ledgers.json()]

            result = {
                "guess_statuses": guess_statuses,
                "eleventh": {
                    "status": r_11th.status_code,
                    "retry_after": r_11th.headers.get("retry-after"),
                    "body": r_11th.json(),
                },
                "attacker_valid": {
                    "status": r_att_valid.status_code,
                    "retry_after": r_att_valid.headers.get("retry-after"),
                    "body": r_att_valid.json(),
                },
                "attacker_ledgers": attacker_ledgers,
                "legit_preview_status": r_legit_preview.status_code,
                "legit_accept_status": r_legit_accept.status_code,
                "legit_accept_body": r_legit_accept.json(),
                "legit_ledgers": legit_ledgers,
            }
            print("@@RESULTS@@" + json.dumps(result))
    finally:
        server.should_exit = True
        thread.join(timeout=5)
    """
)


def test_live_uvicorn_invite_brute_force_lockout(tmp_path: Path) -> None:
    """真实 uvicorn + 临时 SQLite + httpx 端到端验证爆破锁定与正常用户不受影响。"""
    root = tmp_path.resolve()
    data = root / "data"
    data.mkdir()

    env = {
        k: v
        for k, v in os.environ.items()
        if k
        not in {
            "JWT_SECRET",
            "BOOTSTRAP_ADMIN_EMAIL",
            "BOOTSTRAP_ADMIN_PASSWORD",
            "PYTEST_CURRENT_TEST",
        }
        and not k.startswith("INVITE_")
    }
    env.update(
        {
            "PYTHONPATH": str(SOURCE_ROOT),
            "PYTHONDONTWRITEBYTECODE": "1",
            "APP_ENV": "development",
            "REGISTRATION_ENABLED": "true",
            "WEB_STATIC_DIR": str(root / "no-static"),
            "DATA_DIR": str(data),
            "DATABASE_URL": f"sqlite:///{data / 'beecount.db'}",
            "BACKUP_STORAGE_DIR": str(data / "backups"),
            "ATTACHMENT_STORAGE_DIR": str(data / "attachments"),
            "RAG_INDEX_CACHE_DIR": str(data / "rag-index"),
            "RCLONE_CONFIG_PATH": str(data / "rclone.conf"),
            "RAG_INDEX_REFRESH_INTERVAL_SECONDS": "0",
            "MCP_RECURRING_ENABLED": "false",
            "BACKUP_SCHEDULER_ENABLED": "false",
        }
    )

    proc = subprocess.run(
        [sys.executable, "-c", _LIVE_UVICORN_CHILD],
        cwd=root,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert proc.returncode == 0, (
        f"live uvicorn subprocess failed (rc={proc.returncode})\n"
        f"STDOUT:\n{proc.stdout[-2000:]}\nSTDERR:\n{proc.stderr[-4000:]}"
    )

    marker = next(
        (line for line in proc.stdout.splitlines() if line.startswith("@@RESULTS@@")),
        None,
    )
    assert marker is not None, f"missing @@RESULTS@@ marker\nSTDERR:\n{proc.stderr[-4000:]}"
    result = json.loads(marker[len("@@RESULTS@@") :])

    # 10 次无效猜测全部 404
    assert result["guess_statuses"] == [404] * 10

    # 第 11 次猜测返回 429 + Retry-After + RATE_LIMITED
    eleventh = result["eleventh"]
    assert eleventh["status"] == 429
    assert eleventh["retry_after"] is not None
    assert 850 <= int(eleventh["retry_after"]) <= 900
    assert eleventh["body"]["error"]["code"] == "RATE_LIMITED"
    assert "failed" in eleventh["body"]["detail"].lower()

    # 锁定后提交真实有效邀请码仍返回 429 + Retry-After，且攻击者不能加入目标账本
    attacker_valid = result["attacker_valid"]
    assert attacker_valid["status"] == 429
    assert attacker_valid["retry_after"] is not None
    assert 850 <= int(attacker_valid["retry_after"]) <= 900
    assert attacker_valid["body"]["error"]["code"] == "RATE_LIMITED"
    assert "live-shared" not in result["attacker_ledgers"]

    # 合法用户仍可预览并接受该有效邀请码，成功加入账本
    assert result["legit_preview_status"] == 200
    assert result["legit_accept_status"] == 200
    assert result["legit_accept_body"]["role"] == "editor"
    assert result["legit_accept_body"]["member_count"] == 2
    assert "live-shared" in result["legit_ledgers"]


def test_endpoint_malformed_codes_count_toward_lockout_and_expose_retry_after_cors(
    app_env: _AppEnv,
) -> None:
    """畸形/超长邀请码与不存在的合法格式码返回一致 404 且同等计入锁定，CORS 暴露 Retry-After。"""
    ip = "198.51.100.77"
    _, _, owner_headers = app_env.register("owner-malformed@test.local", "dev-owner-mf", ip=ip)
    _, _, attacker_headers = app_env.register(
        "attacker-malformed@test.local", "dev-att-mf", ip=ip
    )
    valid_code = app_env.create_ledger_and_invite(owner_headers, "mf-ledger", ip=ip)

    # 混合：合法字符表但不存在的 6 位码 + 畸形/超长/含排除字符码，确保无格式 oracle 且全部计入失败
    nonexistent_valid_format = "ZZZZZZ" if valid_code != "ZZZZZZ" else "YYYYYY"
    malformed_codes = [
        nonexistent_valid_format,
        "---",
        "AB",
        "A" * 200,
        "000000",
        "IIIIII",
        "1234567",
        "ZZZ",
        "O0I1O0",
        "B" * 128,
    ]
    client = app_env.client(ip)
    for idx, bad in enumerate(malformed_codes):
        endpoint = "preview" if idx % 2 == 0 else "accept"
        r = client.post(
            f"/api/v1/invites/{bad}/{endpoint}",
            headers=attacker_headers,
        )
        assert r.status_code == 404, r.text
        assert r.json()["detail"] == "Invalid or expired invite"

    # 第 11 次带合法 Origin 提交真实有效码：被锁定拦截，且 CORS 暴露 Retry-After
    origin = get_settings().cors_origin_list[0]
    r_locked = client.post(
        f"/api/v1/invites/{valid_code}/accept",
        headers={**attacker_headers, "Origin": origin},
    )
    assert r_locked.status_code == 429, r_locked.text
    assert r_locked.headers.get("Retry-After") is not None
    exposed = r_locked.headers.get("access-control-expose-headers", "")
    assert "Retry-After" in exposed
    assert r_locked.json()["error"]["code"] == "RATE_LIMITED"


"""共享账本邀请码 preview / accept 限流与失败锁定服务。

按 user_id + client_ip 双维度执行滑动窗口请求限流与无效码失败锁定，
preview 与 accept 共享同一计数器，防在线枚举/爆破邀请码。
"""
from __future__ import annotations

import math
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

RateLimitReason = Literal["rate_limit", "lockout"]
RateLimitScope = Literal["user", "ip"]

_DEFAULT_PRUNE_KEY_THRESHOLD = 4096


@dataclass(frozen=True, slots=True)
class InviteRateLimitDecision:
    allowed: bool
    reason: RateLimitReason | None = None
    scope: RateLimitScope | None = None
    retry_after_seconds: int = 0


class InviteRedeemRateLimiter:
    """线程安全、内存有界的邀请码兑换限流与失败锁定器。

    安全不变式：
    - 使用单调时钟（默认 `time.monotonic`），不受 NTP 校时跳变影响。
    - 仅在 `check_and_record_request` 双方维度均通过后才记录请求时间戳。
    - 不提供“成功即清零失败计数”机制，防止攻击者用自建邀请码重置失败窗口。
    - 测试环境下同样保持生效；测试间通过 `reset()` / `reset_invite_rate_limiter()` 隔离。
    """

    def __init__(
        self,
        clock: Callable[[], float] = time.monotonic,
        *,
        prune_key_threshold: int = _DEFAULT_PRUNE_KEY_THRESHOLD,
    ) -> None:
        self._clock = clock
        self._prune_key_threshold = max(1, prune_key_threshold)
        self._lock = threading.Lock()
        self._user_requests: dict[str, deque[float]] = {}
        self._ip_requests: dict[str, deque[float]] = {}
        self._user_failures: dict[str, deque[float]] = {}
        self._ip_failures: dict[str, deque[float]] = {}
        self._user_lockouts: dict[str, float] = {}
        self._ip_lockouts: dict[str, float] = {}
        self._last_request_prune_at: float | None = None
        self._last_failure_prune_at: float | None = None
        self._next_request_prune_keys: int = self._prune_key_threshold
        self._next_failure_prune_keys: int = self._prune_key_threshold

    def check_and_record_request(
        self,
        user_id: str,
        client_ip: str,
        *,
        window_seconds: int,
        user_max_requests: int,
        ip_max_requests: int,
    ) -> InviteRateLimitDecision:
        """原子检查锁定状态与滑动窗口限流；双方均通过时记录本次请求。"""
        now = self._clock()
        with self._lock:
            user_lockout_until = self._user_lockouts.get(user_id)
            if user_lockout_until is not None:
                if now < user_lockout_until:
                    return InviteRateLimitDecision(
                        allowed=False,
                        reason="lockout",
                        scope="user",
                        retry_after_seconds=max(1, math.ceil(user_lockout_until - now)),
                    )
                del self._user_lockouts[user_id]

            ip_lockout_until = self._ip_lockouts.get(client_ip)
            if ip_lockout_until is not None:
                if now < ip_lockout_until:
                    return InviteRateLimitDecision(
                        allowed=False,
                        reason="lockout",
                        scope="ip",
                        retry_after_seconds=max(1, math.ceil(ip_lockout_until - now)),
                    )
                del self._ip_lockouts[client_ip]

            user_reqs = self._prune_bucket(
                self._user_requests, user_id, now, window_seconds
            )
            ip_reqs = self._prune_bucket(
                self._ip_requests, client_ip, now, window_seconds
            )

            if user_max_requests <= 0:
                return InviteRateLimitDecision(
                    allowed=False,
                    reason="rate_limit",
                    scope="user",
                    retry_after_seconds=max(1, window_seconds),
                )
            if user_reqs is not None and len(user_reqs) >= user_max_requests:
                retry_after = max(1, math.ceil(window_seconds - (now - user_reqs[0])))
                return InviteRateLimitDecision(
                    allowed=False,
                    reason="rate_limit",
                    scope="user",
                    retry_after_seconds=retry_after,
                )

            if ip_max_requests <= 0:
                return InviteRateLimitDecision(
                    allowed=False,
                    reason="rate_limit",
                    scope="ip",
                    retry_after_seconds=max(1, window_seconds),
                )
            if ip_reqs is not None and len(ip_reqs) >= ip_max_requests:
                retry_after = max(1, math.ceil(window_seconds - (now - ip_reqs[0])))
                return InviteRateLimitDecision(
                    allowed=False,
                    reason="rate_limit",
                    scope="ip",
                    retry_after_seconds=retry_after,
                )

            if user_reqs is None:
                user_reqs = deque()
                self._user_requests[user_id] = user_reqs
            user_reqs.append(now)

            if ip_reqs is None:
                ip_reqs = deque()
                self._ip_requests[client_ip] = ip_reqs
            ip_reqs.append(now)

            self._maybe_prune_requests(now, window_seconds)
            return InviteRateLimitDecision(allowed=True)

    def record_failure(
        self,
        user_id: str,
        client_ip: str,
        *,
        lockout_window_seconds: int,
        user_max_failures: int,
        ip_max_failures: int,
        lockout_duration_seconds: int,
    ) -> list[RateLimitScope]:
        """原子记录一次无效/过期邀请码尝试，达到阈值时触发锁定并返回触发维度。"""
        now = self._clock()
        triggered: list[RateLimitScope] = []
        with self._lock:
            user_failures = self._prune_bucket(
                self._user_failures, user_id, now, lockout_window_seconds
            )
            if user_failures is None:
                user_failures = deque()
                self._user_failures[user_id] = user_failures
            user_failures.append(now)

            if len(user_failures) >= user_max_failures:
                lockout_until = now + lockout_duration_seconds
                existing = self._user_lockouts.get(user_id)
                self._user_lockouts[user_id] = (
                    max(existing, lockout_until) if existing is not None else lockout_until
                )
                del self._user_failures[user_id]
                triggered.append("user")

            ip_failures = self._prune_bucket(
                self._ip_failures, client_ip, now, lockout_window_seconds
            )
            if ip_failures is None:
                ip_failures = deque()
                self._ip_failures[client_ip] = ip_failures
            ip_failures.append(now)

            if len(ip_failures) >= ip_max_failures:
                lockout_until = now + lockout_duration_seconds
                existing = self._ip_lockouts.get(client_ip)
                self._ip_lockouts[client_ip] = (
                    max(existing, lockout_until) if existing is not None else lockout_until
                )
                del self._ip_failures[client_ip]
                triggered.append("ip")

            self._maybe_prune_failures(now, lockout_window_seconds)

        return triggered

    def reset(self) -> None:
        """清空全部内存状态（仅用于测试隔离，不应在业务成功路径调用）。"""
        with self._lock:
            self._user_requests.clear()
            self._ip_requests.clear()
            self._user_failures.clear()
            self._ip_failures.clear()
            self._user_lockouts.clear()
            self._ip_lockouts.clear()
            self._last_request_prune_at = None
            self._last_failure_prune_at = None
            self._next_request_prune_keys = self._prune_key_threshold
            self._next_failure_prune_keys = self._prune_key_threshold

    def _tracked_key_count(self) -> int:
        return (
            len(self._user_requests)
            + len(self._ip_requests)
            + len(self._user_failures)
            + len(self._ip_failures)
            + len(self._user_lockouts)
            + len(self._ip_lockouts)
        )

    def _maybe_prune_requests(self, now: float, window_seconds: int) -> None:
        tracked = self._tracked_key_count()
        if tracked <= self._prune_key_threshold:
            return
        min_interval = min(float(window_seconds), 10.0)
        if (
            self._last_request_prune_at is not None
            and (now - self._last_request_prune_at) < min_interval
            and tracked < self._next_request_prune_keys
        ):
            return
        self._prune_all_buckets(self._user_requests, now, window_seconds)
        self._prune_all_buckets(self._ip_requests, now, window_seconds)
        self._prune_expired_lockouts(self._user_lockouts, now)
        self._prune_expired_lockouts(self._ip_lockouts, now)
        self._last_request_prune_at = now
        remaining = self._tracked_key_count()
        self._next_request_prune_keys = max(
            self._prune_key_threshold,
            remaining + max(1, self._prune_key_threshold // 4),
        )

    def _maybe_prune_failures(self, now: float, lockout_window_seconds: int) -> None:
        tracked = self._tracked_key_count()
        if tracked <= self._prune_key_threshold:
            return
        min_interval = min(float(lockout_window_seconds), 10.0)
        if (
            self._last_failure_prune_at is not None
            and (now - self._last_failure_prune_at) < min_interval
            and tracked < self._next_failure_prune_keys
        ):
            return
        self._prune_all_buckets(self._user_failures, now, lockout_window_seconds)
        self._prune_all_buckets(self._ip_failures, now, lockout_window_seconds)
        self._prune_expired_lockouts(self._user_lockouts, now)
        self._prune_expired_lockouts(self._ip_lockouts, now)
        self._last_failure_prune_at = now
        remaining = self._tracked_key_count()
        self._next_failure_prune_keys = max(
            self._prune_key_threshold,
            remaining + max(1, self._prune_key_threshold // 4),
        )

    @staticmethod
    def _prune_bucket(
        buckets: dict[str, deque[float]],
        key: str,
        now: float,
        window_seconds: int,
    ) -> deque[float] | None:
        dq = buckets.get(key)
        if dq is None:
            return None
        while dq and (now - dq[0]) >= window_seconds:
            dq.popleft()
        if not dq:
            del buckets[key]
            return None
        return dq

    @staticmethod
    def _prune_all_buckets(
        buckets: dict[str, deque[float]],
        now: float,
        window_seconds: int,
    ) -> None:
        expired_keys: list[str] = []
        for key, dq in buckets.items():
            while dq and (now - dq[0]) >= window_seconds:
                dq.popleft()
            if not dq:
                expired_keys.append(key)
        for key in expired_keys:
            del buckets[key]

    @staticmethod
    def _prune_expired_lockouts(lockouts: dict[str, float], now: float) -> None:
        expired_keys = [key for key, until in lockouts.items() if now >= until]
        for key in expired_keys:
            del lockouts[key]


invite_rate_limiter = InviteRedeemRateLimiter()


def reset_invite_rate_limiter() -> None:
    """清空全局邀请码限流器状态（供测试隔离使用）。"""
    invite_rate_limiter.reset()

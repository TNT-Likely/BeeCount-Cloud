"""BeeCount Cloud 服务端版本号。

单点定义,供 FastAPI app metadata / `/version` 公开端点 /发版 tag 等复用。
mobile + web 都会在 UI 上展示这个数值,方便用户一眼判断 server 跑的哪版。

`__version__` 读取优先级:
1. 构建期版本文件 `/app/VERSION` —— Dockerfile 运行期 stage 由 CI 传入的
   `--build-arg VERSION` 写入(`RUN echo "${VERSION}" > /app/VERSION`,
   自 0.1.2 起所有发布镜像均已携带)。内容 strip、去前导 `v`、必须是
   X.Y.Z(可带 -pre / +build 后缀)格式,非法视同缺失。
   镜像内该文件恒存在 → env 永不参与上报,这是刻意设计:部分厂商(NAS
   应用市场等)编排模板会把 `APP_VERSION` env 钉在旧版本,升级镜像后 env
   不更新,若 env 参与上报会出现"新容器报旧版本"导致 App 被旧版本拦截
   (issue #152)。文件是镜像层里的,运行期 env 改不到它。
2. `APP_VERSION` 环境变量 —— 仅本地源码运行(没有该文件)时才会走到。
3. Fallback:`_FALLBACK_VERSION` 开发期基线(本地跑 uvicorn 时显示,不会误导)。

`MIN_APP_VERSION` / `RECOMMENDED_APP_VERSION` 是代码写死的产品决策常量,
**不读任何 env**——它们决定"多旧的 App 会被拒绝同步",必须与服务端代码
语义绑定,任何 env 钉值都必须被忽略。
"""

from __future__ import annotations

import os
import re
from collections.abc import Mapping

# CI 推 tag 时通过 --build-arg VERSION=x.y.z 传入。Dockerfile 写进
# ENV APP_VERSION(镜像元数据兼容,不再参与上报)和 /app/VERSION 文件
# (上报以此为准)。本地 `uvicorn` 运行时两者都没有,走下面 fallback。
_FALLBACK_VERSION = "1.0.0"

# App 兼容版本门槛(产品决策,写死;调整门槛时改这里即可)。
MIN_APP_VERSION = "4.0.0"
RECOMMENDED_APP_VERSION = "4.3.0"

# 构建期版本文件路径(Dockerfile 写入)。路径固定、不提供 env 覆盖:厂商
# 编排能改 env,改不到镜像内的文件,这正是本机制的信任根。
VERSION_FILE_PATH = "/app/VERSION"

# 版本文件的合法格式:完整 X.Y.Z,可带 -pre / +build 后缀。
# 故意比 parse_semver 严格——文件是构建期自己写死的,不接受
# "web-1.11.0" / "dev" 这类夹带;非法值视同文件缺失,穿透到下一优先级。
_BAKED_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.\-]+)?$")


def _normalize_baked_version(raw: str | None) -> str | None:
    """把版本文件内容规整成合法版本号;缺失 / 空白 / 非法格式返回 None。"""
    if not raw or not isinstance(raw, str):
        return None
    value = raw.strip()
    if value[:1] in ("v", "V"):
        value = value[1:]
    if value and _BAKED_VERSION_RE.match(value):
        return value
    return None


def _load_baked_version() -> str | None:
    """Read the build-time version file /app/VERSION written by the Dockerfile.

    独立成函数便于测试注入(monkeypatch 本函数或 VERSION_FILE_PATH,或走
    resolve_app_version 的 baked 参数);文件缺失 / 非法一律返回 None。
    """
    try:
        with open(VERSION_FILE_PATH, encoding="utf-8") as fh:
            raw = fh.read()
    except OSError:
        return None
    return _normalize_baked_version(raw)


def resolve_app_version(
    environ: Mapping[str, str] | None = None,
    baked: str | None = None,
) -> str:
    """按优先级链解析服务端上报版本(见模块 docstring)。

    environ / baked 均可注入,便于测试:environ=None 读真实 os.environ;
    baked=None 读真实 _load_baked_version(),传入字符串则按"版本文件内容"
    处理(空串等价于无文件,非法内容穿透)。
    """
    env = os.environ if environ is None else environ
    value = _normalize_baked_version(
        _load_baked_version() if baked is None else baked
    )
    if value:
        return value
    value = env.get("APP_VERSION", "").strip()
    if value:
        return value
    return _FALLBACK_VERSION


def _reassign_versions() -> None:
    """用当前优先级链重算模块级 `__version__`。

    模块导入时调用一次(容器生命周期内版本文件与 env 不再变化);测试里
    配合 monkeypatch(_load_baked_version / os.environ)调用本函数,可端到
    端模拟"镜像内 /app/VERSION 恒存在"的场景。
    """
    global __version__
    __version__ = resolve_app_version()


# mypy 可见的模块级声明(实际赋值在 _reassign_versions 里)
__version__: str
_reassign_versions()

APP_NAME = "BeeCount Cloud"
APP_VERSION_HEADER = "X-BeeCount-App-Version"
# Desktop and Cloud are released independently. This contract identifies the
# compatible HTTP/WebSocket surface instead of coupling the two SemVer streams.
DESKTOP_API_CONTRACT = "2026-12"
DESKTOP_MIN_VERSION = "1.0.0"

_SEMVER_RE = re.compile(r"^\s*v?(\d+)\.(\d+)\.(\d+)(?:$|[+\-\s(])", re.IGNORECASE)


def parse_semver(raw: str | None) -> tuple[int, int, int] | None:
    """Parse leading X.Y.Z from strings like '4.1.0', '4.1.0+42', 'v4.1.0 (42)'."""
    if not raw or not isinstance(raw, str):
        return None
    match = _SEMVER_RE.match(raw)
    if not match:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def is_version_below(current: str | None, required: str | None) -> bool:
    """Return True only when both versions parse cleanly, current is a release
    version (major > 0, skipping local 0.0.1 dev builds), and current < required."""
    cur = parse_semver(current)
    req = parse_semver(required)
    if cur is None or req is None or cur[0] == 0:
        return False
    return cur < req


def extract_client_app_version(headers: Mapping[str, str]) -> str | None:
    """Read X-BeeCount-App-Version header trimmed to Device.app_version length."""
    value = headers.get(APP_VERSION_HEADER) or headers.get(APP_VERSION_HEADER.lower())
    if not value:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    return cleaned[:64]

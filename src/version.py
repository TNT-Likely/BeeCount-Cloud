"""BeeCount Cloud 服务端版本号。

单点定义,供 FastAPI app metadata / `/version` 公开端点 /发版 tag 等复用。
mobile + web 都会在 UI 上展示这个数值,方便用户一眼判断 server 跑的哪版。

版本号读取优先级(version / min_app_version / recommended_app_version
三个字段各自独立判定,某项不合格穿透到下一级,不影响其余字段):
1. 构建期 manifest `/app/version_manifest.json`——Dockerfile 运行期 stage
   用构建 ARG(`VERSION` / `MIN_APP_VERSION` / `RECOMMENDED_APP_VERSION`)
   烘焙写入。字段为合法版本格式(X.Y.Z,可带 -pre / +build 后缀)才算数。
   官方镜像内该文件恒存在 → env 不参与上报,这是刻意设计:部分厂商
   (NAS 应用市场等)编排模板会把 `APP_VERSION` 等 env 钉在旧版本,升级
   镜像后 env 不更新,若 env 参与上报会出现"新容器报旧版本"导致 App 被
   旧版本拦截(issue #152)。manifest 是镜像层里的文件,运行期 env 改不到。
2. `APP_VERSION` / `MIN_APP_VERSION` / `RECOMMENDED_APP_VERSION` 环境变量
   ——仅本地源码运行(没有 manifest)时才会走到。
3. Fallback:当前仓库开发期的基线版本(本地跑 uvicorn 时显示,不会误导)。
"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Mapping

# CI 推 tag 时通过 --build-arg VERSION=x.y.z 传入。Dockerfile 一方面写进
# ENV APP_VERSION(镜像元数据兼容,不再参与上报),另一方面烘焙
# /app/version_manifest.json(上报以此为准)。本地 `uvicorn` 运行时两者都
# 没有,走下面 fallback。
_FALLBACK_VERSION = "1.0.0"
_DEFAULT_MIN_APP_VERSION = "4.0.0"
_DEFAULT_RECOMMENDED_APP_VERSION = "4.1.0"

# 构建期 manifest 路径(Dockerfile 运行期 stage 写入)。路径固定、不提供
# env 覆盖:厂商编排能改 env,改不到镜像内的文件,这正是本机制的信任根。
VERSION_MANIFEST_PATH = "/app/version_manifest.json"

# manifest 字段的合法格式:完整 X.Y.Z,可带 -pre / +build 后缀。
# 故意比 parse_semver 严格——manifest 是构建期自己写死的,不接受
# "web-1.11.0" / "dev" 这类夹带;非法值视同字段缺失,逐项穿透。
_MANIFEST_VERSION_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.\-]+)?$")


def _load_version_manifest() -> dict[str, str] | None:
    """Read the build-time version manifest baked into the image.

    独立成函数便于测试注入(monkeypatch 本函数,或走 compute_versions 的
    manifest 参数);文件缺失 / JSON 非法 / 顶层不是 object 一律返回 None。
    """
    try:
        with open(VERSION_MANIFEST_PATH, encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    return {
        key: value
        for key, value in data.items()
        if isinstance(key, str) and isinstance(value, str)
    }


def _resolve_field(
    manifest: Mapping[str, str] | None,
    key: str,
    env_name: str,
    default: str,
    environ: Mapping[str, str],
) -> str:
    """单个版本字段:manifest(合法格式)→ env → default,逐项独立判定。"""
    if manifest:
        value = manifest.get(key, "").strip()
        if value and _MANIFEST_VERSION_RE.match(value):
            return value
    value = environ.get(env_name, "").strip()
    if value:
        return value
    return default


def compute_versions(
    environ: Mapping[str, str] | None = None,
    manifest: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """按优先级链解析三个版本字段(见模块 docstring)。

    environ / manifest 均可注入,便于测试:传 environ=None 读真实
    os.environ;传 manifest=None 读真实 _load_version_manifest(),传空
    mapping(如 {})则显式模拟"无 manifest"。
    """
    env = os.environ if environ is None else environ
    data = _load_version_manifest() if manifest is None else manifest
    return {
        "version": _resolve_field(
            data, "version", "APP_VERSION", _FALLBACK_VERSION, env
        ),
        "min_app_version": _resolve_field(
            data,
            "min_app_version",
            "MIN_APP_VERSION",
            _DEFAULT_MIN_APP_VERSION,
            env,
        ),
        "recommended_app_version": _resolve_field(
            data,
            "recommended_app_version",
            "RECOMMENDED_APP_VERSION",
            _DEFAULT_RECOMMENDED_APP_VERSION,
            env,
        ),
    }


def _reassign_versions() -> None:
    """用当前优先级链重算模块级版本常量。

    模块导入时调用一次(容器生命周期内 manifest 与 env 不再变化);测试里
    配合 monkeypatch(_load_version_manifest / os.environ)调用本函数,可
    端到端模拟"镜像内 manifest 恒存在"的场景。
    """
    global __version__, MIN_APP_VERSION, RECOMMENDED_APP_VERSION
    versions = compute_versions()
    __version__ = versions["version"]
    MIN_APP_VERSION = versions["min_app_version"]
    RECOMMENDED_APP_VERSION = versions["recommended_app_version"]


# mypy 可见的模块级声明(实际赋值在 _reassign_versions 里)
__version__: str
MIN_APP_VERSION: str
RECOMMENDED_APP_VERSION: str
_reassign_versions()

APP_NAME = "BeeCount Cloud"
APP_VERSION_HEADER = "X-BeeCount-App-Version"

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

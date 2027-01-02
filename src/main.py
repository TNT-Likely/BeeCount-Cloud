import logging
from pathlib import Path

# !!! 顺序关键 !!!
# 必须在**任何** `from .routers ...` 之前把 JWT 密钥灌进 env。部分 router
# 模块(write.py)顶层有 `settings = get_settings()`,`get_settings` 是
# @lru_cache 的 —— 首次调用会冻结当前 env 里的 JWT_SECRET。若先触发 routers
# 导入、再 ensure_jwt_secret,settings 已经缓存了默认占位符,后续 env 变更
# 不再被反映,下面 production 校验就会 raise。
from .bootstrap import ensure_jwt_secret
ensure_jwt_secret()

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from starlette.routing import Route
from fastapi.responses import FileResponse, PlainTextResponse
from sqlalchemy import text

from .config import get_settings
from .database import SessionLocal, engine
from .error_handling import register_exception_handlers
from .logging_ring import install_ring_buffer
from .metrics import metrics
from .observability import configure_logging, install_request_middleware
from .bootstrap_admin import ensure_admin
from .routers import admin, attachments, auth, devices, pats, profile, read, recurring, sync, tag_workflow, write, ws
from .routers import admin_backup, mcp_calls, notifications, reconciliations, two_factor
from .routers import ai as ai_router
from .routers import import_data as import_router
from .routers import invites as invites_router
from .routers import members as members_router
from .routers import member_stats as member_stats_router
from .routers import shared_resources as shared_resources_router
from .mcp import server as mcp_server
from .websocket_manager import WSConnectionManager

# 日志配置提前 —— stdout handler 必须在 ensure_admin() 之前就绪,
# 否则 bootstrap 打印的"自动创建管理员账号"banner 只进 ring buffer,
# Docker `docker compose logs` 看不到(用户只能翻 /data/.initial_admin_password)。
configure_logging()
# 再把 ring buffer handler 叠加上去(admin /admin/logs 接口用)。
# basicConfig 幂等 —— 只有首次调用时它才 addHandler;第二次看到已有 handler 就跳过,
# 所以 ring buffer 这条 handler 会独立加,两个 handler 并存。
install_ring_buffer(capacity=1000)
logging.getLogger().setLevel(logging.INFO)

# 双保险:即便后续代码触发了更早的 get_settings 调用,这里清掉 lru_cache
# 让下面的 `settings = get_settings()` 读到 ensure_jwt_secret 注入的新值。
get_settings.cache_clear()
settings = get_settings()

# 数据库为空时自动建一个 admin —— Docker 部署没 Makefile,不能 `make seed-demo`,
# 这是零配置体验的最后一环。ensure_admin 内部是幂等的,第二次启动看到已有
# user 就跳过。
ensure_admin()
if settings.app_env != "development":
    if settings.is_default_jwt_secret or settings.is_weak_jwt_secret:
        raise RuntimeError("JWT_SECRET must be changed to a strong 32+ bytes value")
    if settings.has_wildcard_cors:
        raise RuntimeError("CORS_ORIGINS cannot contain wildcard '*' in non-development environments")

from . import version as _beecount_cloud_version_mod
from .version import __version__ as _beecount_cloud_version

app = FastAPI(
    title=settings.app_name,
    version=_beecount_cloud_version,
    description="BeeCount Cloud v1 API",
)


# 公开版本接口:mobile / web UI 都会调用它,在设置区或 header 展示
# "BeeCount Cloud vX.Y.Z"。不需要认证 —— 版本号不敏感,且 mobile 未登录
# 状态下(登录页)也可能想告诉用户 server 版本。
@app.get(f"{settings.api_prefix}/version")
def public_version() -> dict:
    return {
        "name": _beecount_cloud_version_mod.APP_NAME,
        "version": _beecount_cloud_version_mod.__version__,
        "min_app_version": _beecount_cloud_version_mod.MIN_APP_VERSION,
        "recommended_app_version": _beecount_cloud_version_mod.RECOMMENDED_APP_VERSION,
        "capabilities": ["transaction_move_v1", "recurring_rules_v1", "tag_delta_v1", "tag_library_v1", "tag_impact_v1"],
    }


@app.get(f"{settings.api_prefix}/web-config")
def public_web_config() -> dict:
    """仅公开 Web 展示开关，不暴露实例密钥或其它配置。"""
    current = get_settings()
    return {
        "project_partnerships_enabled": current.project_partnerships_enabled,
        "ai_domestic_only": current.ai_domestic_only,
    }

app.state.ws_manager = WSConnectionManager()

@app.on_event("startup")
async def start_ws_relay() -> None:
    app.state.ws_manager.start(engine.url)


@app.on_event("shutdown")
async def stop_ws_relay() -> None:
    await app.state.ws_manager.stop()



@app.on_event("startup")
async def start_mcp_recurring_scheduler() -> None:
    import asyncio
    if not settings.mcp_recurring_enabled:
        return
    async def tick():
        from .mcp.rule_tools import execute_due_rules
        while True:
            try:
                await execute_due_rules()
            except Exception:
                logging.getLogger(__name__).exception("MCP recurring scheduler tick failed")
            await asyncio.sleep(30)
    app.state.mcp_recurring_task = asyncio.create_task(tick())


@app.on_event("shutdown")
async def stop_mcp_recurring_scheduler() -> None:
    import asyncio
    task = getattr(app.state, "mcp_recurring_task", None)
    if task:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


install_request_middleware(app)
register_exception_handlers(app)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Retry-After"],
)


@app.get("/healthz")
def healthz() -> dict:
    return {"status": "ok"}


@app.get("/ready")
def ready() -> dict:
    db = SessionLocal()
    try:
        db.execute(text("SELECT 1"))
        return {"status": "ready"}
    finally:
        db.close()


@app.get("/metrics", response_class=PlainTextResponse)
def prometheus_metrics() -> str:
    return metrics.render_prometheus()


# OAuth 2.0 Protected Resource Metadata(RFC 9728) — MCP 2025-06-18 spec 要求。
# Claude Code / Cursor 等客户端连 MCP server 之前会探测这个 endpoint,期望拿
# 一个**可解析**的 JSON 决定走 OAuth 还是直接用 Bearer。我们用静态 PAT,
# 没 OAuth server,所以返回 `authorization_servers=[]` + `bearer_methods_
# supported=["header"]`,告诉客户端"直接用 Authorization header 上的 Bearer
# 就行"。注意:即便不用 OAuth,这个 endpoint 也必须存在 — 否则客户端拿到
# FastAPI 默认 404(`{"detail":"Not Found"}`)会因为 schema 不匹配 (缺
# `error` 字段) 整个握手抛 ZodError 报错。
#
# 同时为 `/.well-known/oauth-protected-resource/{path:path}` 提供同样响应:
# 部分 SDK 会按 `oauth-protected-resource/<resource_path>` 形式探测。
from fastapi import Request as _Request


@app.get("/.well-known/oauth-protected-resource", include_in_schema=False)
@app.get(
    "/.well-known/oauth-protected-resource/{_resource_path:path}",
    include_in_schema=False,
)
def oauth_protected_resource_metadata(request: _Request, _resource_path: str = "") -> dict:
    # 用 request.base_url 拼 resource canonical URI(尊重反代的 X-Forwarded-Host
    # / X-Forwarded-Proto,只要前面 uvicorn 启了 --proxy-headers)。退一步即使
    # base_url 是 `http://127.0.0.1:8080/`,也不影响 SDK 解析。
    base = str(request.base_url).rstrip("/")
    resource = f"{base}{settings.api_prefix}/mcp"
    return {
        "resource": resource,
        "authorization_servers": [],
        "bearer_methods_supported": ["header"],
        "resource_documentation": "https://github.com/TNT-Likely/BeeCount-Cloud/blob/main/docs/MCP.md",
    }


app.include_router(auth.router, prefix=f"{settings.api_prefix}/auth", tags=["auth"])
app.include_router(
    two_factor.router,
    prefix=f"{settings.api_prefix}/auth/2fa",
    tags=["2fa"],
)
app.include_router(devices.router, prefix=f"{settings.api_prefix}/devices", tags=["devices"])
app.include_router(sync.router, prefix=f"{settings.api_prefix}/sync", tags=["sync"])
app.include_router(admin.router, prefix=f"{settings.api_prefix}/admin", tags=["admin"])
app.include_router(
    admin_backup.router,
    prefix=f"{settings.api_prefix}/admin/backup",
    tags=["admin-backup"],
)
app.include_router(reconciliations.router, prefix=f"{settings.api_prefix}/reconciliations", tags=["reconciliations"])
app.include_router(read.router, prefix=f"{settings.api_prefix}/read", tags=["read"])
app.include_router(tag_workflow.router, prefix=settings.api_prefix, tags=["tags"])
app.include_router(write.router, prefix=f"{settings.api_prefix}/write", tags=["write"])
app.include_router(attachments.router, prefix=f"{settings.api_prefix}/attachments", tags=["attachments"])
app.include_router(profile.router, prefix=f"{settings.api_prefix}/profile", tags=["profile"])
app.include_router(recurring.router, prefix=settings.api_prefix, tags=["recurring-rules"])
app.include_router(notifications.router, prefix=f"{settings.api_prefix}/notifications", tags=["notifications"])
app.include_router(pats.router, prefix=f"{settings.api_prefix}/profile/pats", tags=["pats"])
app.include_router(
    mcp_calls.router,
    prefix=f"{settings.api_prefix}/profile/mcp-calls",
    tags=["mcp-calls"],
)
# Streamable HTTP MCP 端点。用精确 Route(而非 app.mount)挂载:mount 对
# "无尾斜杠的根请求"(POST /api/v1/mcp)会 307 重定向到带斜杠,而内置 HTTP
# 客户端(非浏览器,如 Hermes)未必跟随 307 的 POST → 连不上。两条精确 Route
# 覆盖带/不带尾斜杠,都直接命中、无重定向。endpoint 是 ASGI app
# (PATAuthMiddleware 包 StreamableHTTPASGIApp),Starlette 对 ASGI endpoint
# 不限制 HTTP method,POST/GET/DELETE 都放行给它处理。必须在下面 SPA
# catch-all(GET /{full_path})之前注册,否则 streamable 的 GET 通道被 SPA 抢走。
for _mcp_path in (f"{settings.api_prefix}/mcp", f"{settings.api_prefix}/mcp/"):
    app.router.routes.append(Route(_mcp_path, mcp_server.app))
app.include_router(ai_router.router, prefix=f"{settings.api_prefix}/ai", tags=["ai"])
app.include_router(
    import_router.router,
    prefix=f"{settings.api_prefix}/import",
    tags=["import"],
)
app.include_router(ws.router, tags=["ws"])
# 共享账本邀请 + 成员管理 — endpoint 内部用绝对路径(/ledgers/.../invites,/invites/...),
# 所以 prefix 就是 api_prefix 不加额外段。
app.include_router(invites_router.router, prefix=settings.api_prefix, tags=["invites"])
app.include_router(members_router.router, prefix=settings.api_prefix, tags=["members"])
app.include_router(shared_resources_router.router, prefix=settings.api_prefix, tags=["shared-resources"])
app.include_router(member_stats_router.router, prefix=settings.api_prefix, tags=["member-stats"])


# ============================================================================
# RAG docs index refresh — a packaged index always remains usable; this task
# merely checks whether BeeCount-Website published a newer validated pair.
# ============================================================================


@app.on_event("startup")
async def _start_rag_index_refresh() -> None:  # noqa: B008
    import asyncio

    from .services.ai.docs_refresh import get_docs_refresh_service

    service = get_docs_refresh_service()  # also selects a persisted cache at boot
    interval = settings.rag_index_refresh_interval_seconds
    if interval <= 0:
        return

    async def _loop() -> None:
        while True:
            await service.refresh()
            await asyncio.sleep(interval)

    app.state.rag_index_refresh_task = asyncio.create_task(_loop())


@app.on_event("shutdown")
async def _stop_rag_index_refresh() -> None:  # noqa: B008
    task = getattr(app.state, "rag_index_refresh_task", None)
    if task is not None and not task.done():
        task.cancel()

_static_dir = Path(settings.web_static_dir).resolve()

if _static_dir.exists():
    _index_file = _static_dir / "index.html"

    @app.get("/", include_in_schema=False)
    def serve_root() -> FileResponse:
        if _index_file.exists():
            return FileResponse(_index_file)
        raise HTTPException(status_code=404, detail="Web console not found")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str) -> FileResponse:
        protected_prefixes = ("api/", "docs", "redoc", "openapi.json", "healthz", "ws")
        if full_path.startswith(protected_prefixes):
            raise HTTPException(status_code=404, detail="Not found")

        # full_path 是 percent-decode 之后、**未规范化**的请求路径:可能带 `..` / `.`
        # 段,也可能以 `/` 开头(pathlib 遇到绝对路径会直接丢弃左侧的 _static_dir)。
        # 必须先 resolve 再做目录边界校验,否则未登录即可读取 web root 之外的任意
        # 文件(容器内即 /data 下的数据库、.jwt_secret、.initial_admin_password)。
        target: Path | None
        try:
            target = (_static_dir / full_path).resolve()
        except (OSError, RuntimeError, ValueError):  # 符号链接循环 / 空字节等
            target = None
        if target is None or not target.is_relative_to(_static_dir):
            raise HTTPException(status_code=404, detail="Not found")
        if target.is_file():
            return FileResponse(target)
        if _index_file.exists():
            return FileResponse(_index_file)
        raise HTTPException(status_code=404, detail="Web console not found")


# ============================================================================
# Backup scheduler — startup 装载,shutdown 关停。lifespan 接口避免
# on_event 的 deprecation warning。
# ============================================================================


@app.on_event("startup")
async def _start_backup_scheduler() -> None:  # noqa: B008
    import asyncio
    from .services.backup.scheduler import get_scheduler

    # 让 admin_backup.run-now 的 thread 能用 run_coroutine_threadsafe 把 WS
    # broadcast 推回主 loop。
    app.state.main_loop = asyncio.get_running_loop()

    scheduler = get_scheduler()

    def _ws_progress(user_id: str, event: dict) -> None:
        try:
            asyncio.run_coroutine_threadsafe(
                app.state.ws_manager.broadcast_to_user(user_id, event),
                app.state.main_loop,
            )
        except Exception:
            logging.getLogger(__name__).exception("scheduled backup WS push failed")

    scheduler.on_progress(_ws_progress)
    try:
        scheduler.start_from_db()
    except Exception:
        # APScheduler 未安装(test env),或 DB 还没建表 — 不阻塞启动
        logging.getLogger(__name__).warning("backup scheduler did not start", exc_info=True)


@app.on_event("shutdown")
async def _stop_backup_scheduler() -> None:  # noqa: B008
    try:
        from .services.backup.scheduler import get_scheduler

        get_scheduler().shutdown()
    except Exception:
        logging.getLogger(__name__).exception("scheduler shutdown failed")


# ============================================================================
# MCP Streamable HTTP — session manager 生命周期。Starlette 的 Mount 不传播
# 子 app 的 lifespan,而 StreamableHTTPSessionManager 必须先进入 run()
# (anyio task group)才能处理请求,所以在主 app 的 startup/shutdown 手动
# 进入/退出。run() 只能进一次(内部 _has_started 保护),用 app.state 幂等
# guard 防重复。测试不触发 lifespan(TestClient 不带 with 上下文),不受影响。
# ============================================================================


@app.on_event("startup")
async def _start_mcp_streamable() -> None:  # noqa: B008
    if getattr(app.state, "_mcp_streamable_cm", None) is not None:
        return
    cm = mcp_server.mcp.session_manager.run()
    await cm.__aenter__()
    app.state._mcp_streamable_cm = cm


@app.on_event("shutdown")
async def _stop_mcp_streamable() -> None:  # noqa: B008
    cm = getattr(app.state, "_mcp_streamable_cm", None)
    if cm is not None:
        await cm.__aexit__(None, None, None)
        app.state._mcp_streamable_cm = None


# ============================================================================
# MCP call log retention — 每 24h 清一次 > 30 天的行,跟 APScheduler 解耦,
# 用纯 asyncio loop 避免额外依赖。loop 首次睡 24h 再跑,意味着冷启动后第一
# 次清理是次日;不影响测试(test 进程秒级退出,任务永远不触发)。
# ============================================================================


_MCP_LOG_RETENTION_DAYS = 30


@app.on_event("startup")
async def _start_pending_attachment_gc() -> None:
    import asyncio

    from .projection import expire_pending_attachment_gc

    def prune() -> int:
        with SessionLocal() as db:
            processed = expire_pending_attachment_gc(db)
            db.commit()
            return processed

    async def loop() -> None:
        while True:
            processed = 0
            try:
                processed = await asyncio.to_thread(prune)
            except Exception:
                logging.getLogger(__name__).exception("Pending attachment cleanup failed")
            await asyncio.sleep(1 if processed == 128 else 300)

    app.state.pending_attachment_gc_task = asyncio.create_task(loop())


@app.on_event("shutdown")
async def _stop_pending_attachment_gc() -> None:
    import asyncio
    from contextlib import suppress

    task = getattr(app.state, "pending_attachment_gc_task", None)
    if task is not None:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


@app.on_event("startup")
async def _start_mcp_log_retention() -> None:  # noqa: B008
    import asyncio

    async def _loop() -> None:
        while True:
            await asyncio.sleep(24 * 3600)
            try:
                await asyncio.to_thread(_prune_mcp_logs)
            except Exception:
                logging.getLogger(__name__).exception("mcp log retention failed")

    app.state.mcp_log_retention_task = asyncio.create_task(_loop())


def _prune_mcp_logs() -> None:
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import delete

    from .models import MCPCallLog

    cutoff = datetime.now(timezone.utc) - timedelta(days=_MCP_LOG_RETENTION_DAYS)
    with SessionLocal() as db:
        result = db.execute(delete(MCPCallLog).where(MCPCallLog.called_at < cutoff))
        db.commit()
        deleted = result.rowcount or 0
        if deleted:
            logging.getLogger(__name__).info("mcp: retention deleted %d old call logs", deleted)


@app.on_event("shutdown")
async def _stop_mcp_log_retention() -> None:  # noqa: B008
    task = getattr(app.state, "mcp_log_retention_task", None)
    if task is not None and not task.done():
        task.cancel()


# ============================================================================
# sync_changes 表规模观测 —— 启动时打印行数 + payload 总字节,运维肉眼
# 跟踪增长趋势。sync_changes 是 append-only log(append 不 compact),长期
# 会膨胀;详见 .docs/dashboard-anomaly-budget/plan.md 关于 compaction 的讨论。
# 当前规模阈值参考:
#   ~25k 行 / 30 MB(线上 2026-05,跨度 1 个月)
#   ~120 MB / 年(线性外推)
# >= 500k 行或 >= 200 MB 时考虑加 retention / compaction job。
# 查询本身扫一遍 sync_changes,大表上几百 ms — 一次性 startup 开销可接受。
# ============================================================================


@app.on_event("startup")
async def _log_sync_changes_size() -> None:  # noqa: B008
    from sqlalchemy import text

    try:
        with SessionLocal() as db:
            # PostgreSQL length() accepts text/bytea, not JSON. Count UTF-8
            # storage bytes on both databases, including non-ASCII payloads.
            bytes_per_payload = (
                "octet_length(CAST(payload_json AS TEXT))"
                if db.get_bind().dialect.name == "postgresql"
                else "length(CAST(payload_json AS BLOB))"
            )
            row = db.execute(text(
                f"SELECT COUNT(*) AS n, COALESCE(SUM({bytes_per_payload}), 0) AS bytes "
                "FROM sync_changes"
            )).first()
            if row is None:
                return
            n, payload_bytes = int(row[0] or 0), int(row[1] or 0)
            logging.getLogger(__name__).info(
                "sync_changes: %d rows, payload=%.1f MB (append-only,长期膨胀 watch)",
                n, payload_bytes / 1024.0 / 1024.0,
            )
    except Exception:
        # 启动早期 DB 可能还没准备好(alembic 没跑 / 测试环境)— 不阻塞
        logging.getLogger(__name__).warning(
            "sync_changes size probe failed", exc_info=True,
        )

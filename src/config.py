from functools import lru_cache
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # `.env.local` 后加载,字段覆盖 `.env` 同名键。本地调试场景(临时切代理 /
    # 关 SSL 校验 / 用别的 EMBEDDING_API_KEY)可以只改 .env.local 不污染 .env,
    # 且 .env.local 已经在 .gitignore 里,不会误提交。
    model_config = SettingsConfigDict(
        env_file=(".env", ".env.local"),
        extra="ignore",
    )

    app_name: str = "BeeCount Cloud"
    app_env: str = "development"
    # Opt in per deployment. Isolated test instances exercise the complete workflow.
    reconciliation_mode: Literal["off", "balance", "draft", "full"] | None = None

    @property
    def reconciliation_access(self) -> str:
        return self.reconciliation_mode or ("full" if self.app_env == "test" else "off")

    api_prefix: str = "/api/v1"
    web_static_dir: str = "/app/static"
    # Cloud 的显式时区；Docker 默认 Asia/Shanghai，也支持 .env 中的 TZ。
    cloud_timezone: str = Field(default="", alias="TZ")
    project_partnerships_enabled: bool = Field(default=True, alias="PROJECT_PARTNERSHIPS_ENABLED")

    database_url: str = Field(default="sqlite:///./beecount.db")

    jwt_secret: str = Field(default="change-me-in-production-at-least-32-bytes")
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 60
    refresh_token_expire_days: int = 30

    cors_origins: str = "http://localhost:8080,http://localhost:5173,http://localhost:3000"
    rate_limit_window_seconds: int = 60
    rate_limit_max_requests: int = 30
    # 共享账本邀请码 preview / accept 限流与失败锁定（按 user_id + client_ip 双维度）
    invite_rate_limit_window_seconds: int = Field(
        default=60, ge=1, alias="INVITE_RATE_LIMIT_WINDOW_SECONDS"
    )
    invite_rate_limit_max_requests: int = Field(
        default=10, ge=1, alias="INVITE_RATE_LIMIT_MAX_REQUESTS"
    )
    invite_ip_rate_limit_max_requests: int = Field(
        default=30, ge=1, alias="INVITE_IP_RATE_LIMIT_MAX_REQUESTS"
    )
    invite_lockout_window_seconds: int = Field(
        default=900, ge=1, alias="INVITE_LOCKOUT_WINDOW_SECONDS"
    )
    invite_lockout_max_failures: int = Field(
        default=10, ge=1, alias="INVITE_LOCKOUT_MAX_FAILURES"
    )
    invite_ip_lockout_max_failures: int = Field(
        default=30, ge=1, alias="INVITE_IP_LOCKOUT_MAX_FAILURES"
    )
    invite_lockout_duration_seconds: int = Field(
        default=900, ge=1, alias="INVITE_LOCKOUT_DURATION_SECONDS"
    )
    backup_storage_dir: str = "./data/backups"
    backup_max_upload_bytes: int = 64 * 1024 * 1024
    attachment_storage_dir: str = "./data/attachments"
    attachment_max_upload_bytes: int = 64 * 1024 * 1024

    # ===== rclone 备份模块 =====
    # rclone.conf 路径(权限 0600,只 server 进程读写)。默认 `./data/rclone.conf`
    # 配合本地开发(WORKDIR 平级 ./data)。**生产 Docker 镜像必须通过
    # `RCLONE_CONFIG_PATH=/data/rclone.conf` env 覆盖**,跟 BACKUP_STORAGE_DIR /
    # ATTACHMENT_STORAGE_DIR 一样落到 mounted volume 持久化。
    # 没 alias 的话 Dockerfile 改 env 不生效 — 容器 WORKDIR /app 下 ./data 是
    # docs-index COPY 来的临时层,容器重建就丢 rclone.conf,scheduled backup
    # 找不到 conf 直接 fail(2026-05-14 线上事故)。
    rclone_config_path: str = Field(
        default="./data/rclone.conf", alias="RCLONE_CONFIG_PATH"
    )
    # rclone 二进制路径,Docker 镜像里 apt 装的会在 /usr/bin/rclone。
    rclone_binary: str = "rclone"
    # 备份打包 + 还原解压的临时区。需要 ≥ 2x DATA_DIR 大小。
    backup_staging_dir: str = "./data/backup-staging"
    # 还原(restore)隔离目录 —— 服务端只往这写,绝不动 live data。
    restore_dir: str = "./data/restore"
    # 调度器开关。测试和某些命令行场景关掉避免后台 thread 干扰。
    backup_scheduler_enabled: bool = Field(default=True, alias="BACKUP_SCHEDULER_ENABLED")
    # 调度器时区(影响 cron 解释)。空 = 走 tzlocal(读 TZ env 或 /etc/localtime)。
    # 显式设置 IANA 时区名(如 'Asia/Shanghai')可绕开 tzlocal 失效坑 — 容器
    # 没装 tzdata 时 tzlocal 会静默 fallback UTC,"0 4 * * *" 就在 UTC 4 点
    # 跑(不是用户期望的本地 4 点)。
    scheduler_timezone: str = Field(default="", alias="SCHEDULER_TIMEZONE")
    mcp_recurring_enabled: bool = Field(default=True, alias="MCP_RECURRING_ENABLED")
    device_online_window_minutes: int = 10
    allow_app_rw_scopes: bool = True

    # Open registration is a footgun on self-hosted deployments: anyone with
    # the public URL could create a user. Default OFF; operators set this to
    # true during bootstrap, create the first admin, then flip back to false.
    # Admins can still create users via POST /api/v1/admin/users regardless.
    registration_enabled: bool = Field(default=False, alias="REGISTRATION_ENABLED")

    # 共享账本邀请短链域名前缀(Phase 2 才点击跳转,MVP 仅用于复制文案展示)。
    invite_share_origin: str = Field(
        default="https://count.beejz.com", alias="INVITE_SHARE_ORIGIN"
    )

    # Legacy strict `base_change_id` check on /write/* endpoints. When mobile
    # fullPush is streaming changes, the server-side materializer bumps the
    # latest ledger_snapshot change_id faster than any web retry can catch up,
    # producing endless 409s. With this flag OFF (default) we drop the strict
    # equality check and fall back to per-entity LWW for actual conflict
    # resolution. Set to ``true`` to re-enable the old behavior if something
    # regresses in the field.
    strict_base_change_id: bool = Field(default=False, alias="STRICT_BASE_CHANGE_ID")

    # ===== 2FA(TOTP)=====
    # authenticator app 扫描 QR 后展示的"账号名"前缀。默认 "BeeCount",
    # 自托管用户可以改成自己的品牌(如 "蜜蜂记账云" / "MyAcme")。
    totp_issuer_name: str = Field(default="BeeCount", alias="TOTP_ISSUER_NAME")
    # otpauth URI 上挂的 image= 参数,部分 authenticator app(Microsoft Authenticator
    # 等)会取这个 URL 显示账号 logo。需要是公网可访问的 https PNG/SVG。
    # 空字符串 = 不附加 image 参数。Google Authenticator 不支持这个参数。
    # 推荐值:'https://<your-host>/branding/logo.png'
    totp_image_url: str = Field(default="", alias="TOTP_IMAGE_URL")

    # ===== AI 文档 Q&A(/api/v1/ai/ask)=====
    # Server-side embedding key —— 用来把 user 的查询问题转向量,跟 docs sqlite
    # 索引(用 BGE-M3 预算好的 1024 维向量)做 cosine 检索。
    # 必须跟 BeeCount-Website build_docs_index.py 用同一个 embedding 模型
    # (默认 BGE-M3),否则向量空间不对齐 → 检索结果错乱。
    # 部署者自己注册 https://siliconflow.cn 拿一把(免费 quota cover 几百万次问答),
    # 或换 OpenAI / 自托管 BGE。空 → /ai/ask 返 503 AI_EMBEDDING_UNAVAILABLE,
    # 前端 fallback 到「跳官网搜文档」。
    embedding_base_url: str = Field(
        default="https://api.siliconflow.cn/v1", alias="EMBEDDING_BASE_URL",
    )
    embedding_api_key: str = Field(default="", alias="EMBEDDING_API_KEY")
    embedding_model: str = Field(default="BAAI/bge-m3", alias="EMBEDDING_MODEL")
    embedding_timeout: float = Field(default=10.0, alias="EMBEDDING_TIMEOUT")
    # RAG index is bundled in the image for offline use. A validated newer copy
    # is cached on the persistent volume and hot-swapped without restart.
    rag_index_cache_dir: str = Field(default="./data/rag-index", alias="RAG_INDEX_CACHE_DIR")
    rag_index_source_url: str = Field(
        default="https://raw.githubusercontent.com/TNT-Likely/BeeCount-Website/main/data",
        alias="RAG_INDEX_SOURCE_URL",
    )
    rag_index_refresh_interval_seconds: int = Field(
        default=21600, alias="RAG_INDEX_REFRESH_INTERVAL_SECONDS",
    )
    rag_index_refresh_timeout: float = Field(default=15.0, alias="RAG_INDEX_REFRESH_TIMEOUT")
    # AI outbound HTTP SSL 校验。本地走自签根证书代理(MITM)调试时可临时关掉。
    # 默认 true — 生产 / docker 部署千万别关,关了会被中间人篡改流量也不知。
    ai_http_verify_ssl: bool = Field(default=True, alias="AI_HTTP_VERIFY_SSL")
    # AI 服务商区域开关。默认 False，支持国内外全部 11 家一线主流服务商；
    # 仅当运营者显式配置 AI_DOMESTIC_ONLY=true 时启用国内合规拦截与目录过滤。
    ai_domestic_only: bool = Field(default=False, alias="AI_DOMESTIC_ONLY")

    # ===== 汇率代理(多币种 MVP)=====
    # 设计:BeeCount 仓 .docs/multi-currency/03-tech-design-cloud.md §五。
    # 只允许 CC0/央行类上游(fawazahmed0 / Frankfurter);
    # 绝不可配置 open.er-api.com —— 其 Terms 明文禁止再分发与程序化转发。
    exchange_rate_proxy_enabled: bool = Field(default=True, alias="EXCHANGE_RATE_PROXY_ENABLED")
    exchange_rate_cache_ttl_hours: int = Field(default=12, alias="EXCHANGE_RATE_CACHE_TTL_HOURS")
    # 整体替换内置上游链,指向 Frankfurter 兼容服务的根地址(如自托管
    # `docker run -d -p 8080:8080 lineofflight/frankfurter` → http://host:8080)。
    exchange_rate_upstream: str = Field(default="", alias="EXCHANGE_RATE_UPSTREAM")

    @property
    def cors_origin_list(self) -> list[str]:
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]

    @property
    def is_default_jwt_secret(self) -> bool:
        return self.jwt_secret in {
            "change-me",
            "change-me-in-production",
            "change-me-in-production-at-least-32-bytes",
        }

    @property
    def is_weak_jwt_secret(self) -> bool:
        return len(self.jwt_secret.encode("utf-8")) < 32

    @property
    def has_wildcard_cors(self) -> bool:
        return any(origin == "*" for origin in self.cors_origin_list)


@lru_cache
def get_settings() -> Settings:
    return Settings()

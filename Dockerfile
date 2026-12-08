# BeeCount-Cloud Dockerfile
# 多阶段构建：frontend (pnpm + Vite) + Python (FastAPI + Alembic)

# ===== Stage 1: frontend 构建 =====
# 固定跑在构建机原生平台($BUILDPLATFORM=amd64),不要进 arm64 的 QEMU 模拟:
# 产物是静态 JS/CSS,架构无关;而 node/pnpm 在 QEMU 模拟下会偶发挂死
# (2026-10-04 连续两次 release 卡死在 arm64 pnpm install,20+ 分钟零输出)。
FROM --platform=$BUILDPLATFORM node:20-alpine AS frontend-builder
WORKDIR /workspace/frontend
RUN corepack enable

# 先只拷 lock / workspace / 各 package.json，让依赖层可以被 cache 住。
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml /workspace/frontend/
COPY frontend/apps/web/package.json /workspace/frontend/apps/web/package.json
COPY frontend/packages/api-client/package.json /workspace/frontend/packages/api-client/package.json
COPY frontend/packages/ui/package.json /workspace/frontend/packages/ui/package.json
COPY frontend/packages/web-features/package.json /workspace/frontend/packages/web-features/package.json

RUN pnpm install --frozen-lockfile || pnpm install --no-frozen-lockfile

COPY frontend /workspace/frontend
ARG VITE_API_BASE_URL=/api/v1
ARG VERSION=dev
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ENV VITE_APP_VERSION=$VERSION
RUN pnpm -C apps/web build


# ===== Stage 1.5: docs index 拉取 =====
# 从 BeeCount-Website 拉构建好的 RAG 索引(由 Website CI 维护)。
# Website 在 docs 改动时已经 build 好 sqlite 提交回 main,Cloud 这边只 cp。
# 详见 .docs/web-cmdk-ai-doc-search.md。
# 同理固定原生平台:git clone + 拷 sqlite 索引,产物架构无关,没必要进模拟。
FROM --platform=$BUILDPLATFORM alpine/git:latest AS docs-index-fetcher
ARG DOCS_INDEX_REPO=https://github.com/TNT-Likely/BeeCount-Website.git
ARG DOCS_INDEX_BRANCH=main
RUN git clone --depth 1 --branch ${DOCS_INDEX_BRANCH} ${DOCS_INDEX_REPO} /website || \
    mkdir -p /website/data
RUN ls /website/data 2>/dev/null || echo 'no docs index found (Website CI 未跑或 repo private,A1 文档 Q&A 将降级)'


# ===== Stage 2: Python 运行环境 =====
FROM python:3.12-slim

ARG VERSION=dev
# App 兼容版本门槛,与 src/version.py 的 _DEFAULT_* 保持一致(CI 不传这两个
# build-arg,用这里的默认值;日后调整门槛时需同步改 version.py)。
ARG MIN_APP_VERSION=4.0.0
ARG RECOMMENDED_APP_VERSION=4.1.0

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# 系统依赖:
#  - tzdata: 时区数据
#  - curl: HEALTHCHECK 用(比 Python urllib 省事)
#  - rclone: 备份模块用,subprocess 调用推数据到对象存储。
#    Debian 12 仓库版本 1.60.x,S3/R2/WebDAV/B2/GDrive/OneDrive 全支持。
# 注:age 加密走 pyrage Python binding(见 requirements.txt),不需要装
# age CLI。用户灾难恢复在自己机器装 age 即可。
RUN apt-get update && apt-get install -y --no-install-recommends \
    tzdata \
    curl \
    rclone \
    && rm -rf /var/lib/apt/lists/*

# 先装 Python 依赖（单独一层，改业务代码时不用重装）
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

# 后端代码
COPY alembic.ini /app/alembic.ini
COPY alembic /app/alembic
COPY src /app/src
COPY server.py /app/server.py
COPY scripts /app/scripts

# 静态资源（前端构建产物）
COPY --from=frontend-builder /workspace/frontend/apps/web/dist /app/static

# RAG docs 索引(没拉到时是空目录,server 会优雅降级到 fallback 提示)
COPY --from=docs-index-fetcher /website/data /app/data

# 数据目录:所有持久化数据(DB / 附件 / 备份 / 头像)统一放 /data,
# 容器部署直接挂一个 volume 到 /data 就能全量备份。本地开发走 config.py
# 的相对路径默认值(./data/*),两种场景互不干扰。
RUN mkdir -p /data /app/logs
ENV APP_ENV=production \
    DATA_DIR=/data \
    DATABASE_URL=sqlite:////data/beecount.db \
    BACKUP_STORAGE_DIR=/data/backups \
    ATTACHMENT_STORAGE_DIR=/data/attachments \
    RAG_INDEX_CACHE_DIR=/data/rag-index \
    RAG_INDEX_REFRESH_INTERVAL_SECONDS=21600 \
    RCLONE_CONFIG_PATH=/data/rclone.conf \
    WEB_STATIC_DIR=/app/static \
    ALLOW_APP_RW_SCOPES=true \
    APP_VERSION=${VERSION}

# 记下版本号便于排查
RUN echo "${VERSION}" > /app/VERSION

# 构建期版本 manifest:/api/v1/version 上报以本文件为准(上面的 ENV
# APP_VERSION 只是镜像元数据兼容,不再参与上报)。部分厂商(NAS 应用市场
# 等)编排模板会把 APP_VERSION env 钉在旧版本,升级镜像后 env 不更新——
# manifest 烘焙在镜像层里,运行期 env 改不到它,"新容器报旧版本被 App
# 拦同步"一类问题(issue #152)不再发生。字段非法时 src/version.py 会
# 逐项穿透回 env / 默认值,因此 VERSION=dev 的本地构建行为不变。
# 版本统一去掉可能的前缀 v(与 version_no_v 口径一致)。
RUN VERSION_NO_V=$(printf '%s' "${VERSION}" | sed 's/^v//') && \
    printf '{\n  "version": "%s",\n  "min_app_version": "%s",\n  "recommended_app_version": "%s"\n}\n' \
      "$VERSION_NO_V" "${MIN_APP_VERSION}" "${RECOMMENDED_APP_VERSION}" \
      > /app/version_manifest.json

# 默认时区(docker run 可通过 -e TZ=... 覆盖)。
# APScheduler 通过 tzlocal 自动从 TZ env 读取,镜像里 tzdata 已装,
# "0 4 * * *" 在容器本地 4 点触发。如 tzlocal 极少数情况失效(自定义
# minimal base),可显式设置 SCHEDULER_TIMEZONE=<IANA TZ> 兜底。
ENV TZ=Asia/Shanghai

EXPOSE 8080

# 健康检查:打根路径的 /healthz(app.get('/healthz') 直接挂在根,不在
# /api/v1/ 前缀下)。以前写成 /api/v1/healthz + fallback 到 /,每 30s 日志
# 里都多一条 404 噪声;这里直接打对的路径,/ 作二次兜底。
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD curl -fsSL http://localhost:8080/healthz \
     || curl -fsSL http://localhost:8080/ \
     || exit 1

CMD ["sh", "-c", "alembic upgrade head && uvicorn server:app --host 0.0.0.0 --port 8080"]

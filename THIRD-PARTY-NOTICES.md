# 第三方组件声明 / Third-Party Notices

本仓库源码**不包含（vendor）任何第三方库的源代码**。所有第三方依赖在构建/部署时由包管理器（pip / pnpm）从官方源获取，各自按其原始开源协议授权，与本项目的 [LICENSE](LICENSE)（`AGPL-3.0-only`）相互独立且均兼容。使用、部署、构建镜像或基于本项目二次开发时，请一并遵守下列组件各自的协议。

> 下表为**直接依赖**及其上游申明的协议（截至 2026-12 整理，以各包发布页为准）。完整含传递依赖的清单可随时用 `pip-licenses`（后端）/ `pnpm licenses list`（前端）生成。

> **English**: This repository does **not vendor** any third-party source code. All dependencies are fetched at build/deploy time by pip / pnpm under their own licenses, independent of and compatible with this project's `AGPL-3.0-only` license (see [LICENSE](LICENSE)). The tables below list **direct dependencies** with their upstream-declared licenses (as of 2026-12; upstream prevails). Note on **psycopg (LGPL-3.0)**: it is pip-installed, unmodified and used dynamically as a library, which is compatible with `AGPL-3.0-only` and does not affect separate commercial exception licensing of this project's own code; redistributing images or bundles containing psycopg must comply with LGPL-3.0 obligations.

## 后端（Python，见 requirements.txt）

| 组件 | 协议 |
|---|---|
| fastapi | MIT |
| uvicorn | BSD-3-Clause |
| sqlalchemy | MIT |
| alembic | MIT |
| **psycopg** | **LGPL-3.0**（见下方说明） |
| pydantic / pydantic-settings | MIT |
| email-validator | CC0-1.0 |
| passlib | BSD |
| PyJWT | MIT |
| python-multipart | Apache-2.0 |
| Pillow | MIT-CMU |
| apscheduler | MIT |
| pyzipper | MIT |
| pyotp | MIT |
| cryptography | Apache-2.0 OR BSD-3-Clause |
| mcp | MIT |
| httpx | BSD-3-Clause |
| numpy | BSD-3-Clause |
| openpyxl | MIT |
| pytest（仅开发/测试） | MIT |
| ruff（仅开发/检查） | MIT |
| mypy（仅开发/类型检查） | MIT |
| types-PyYAML（仅开发/类型检查） | Apache-2.0 |

### 关于 psycopg（LGPL-3.0）

psycopg（PostgreSQL 驱动）采用 LGPL-3.0 协议。本项目**未修改** psycopg 源码、**未将其打包进本仓库**，仅在运行环境中经 pip 安装后以库的形式动态调用——该使用方式与 `AGPL-3.0-only` 兼容，也不影响著作权人就本项目自有代码另行签发书面商业例外授权。若你需要**再分发包含 psycopg 的容器镜像或安装包**，请一并遵守 LGPL-3.0 的相应义务。

## 前端（pnpm workspace，见 frontend/）

| 组件 | 协议 |
|---|---|
| react / react-dom | MIT |
| react-router-dom | MIT |
| recharts | MIT |
| @radix-ui/*（accordion / dialog / dropdown-menu / select） | MIT |
| lucide-react | ISC |
| framer-motion | MIT |
| html-to-image | MIT |
| country-flag-icons | MIT |
| qrcode | MIT |
| cmdk | MIT |
| clsx / tailwind-merge | MIT |
| class-variance-authority | Apache-2.0 |
| tailwindcss / postcss / autoprefixer（构建期） | MIT |
| vite / vitest（构建期） | MIT |
| typescript（构建期） | Apache-2.0 |

## 容器镜像附带工具与文档索引（见 Dockerfile）

| 组件 | 协议 / 来源说明 |
|---|---|
| rclone | MIT（通过 Debian 仓库安装，以子进程方式调用） |
| curl | curl License（MIT 风格，用于容器健康检查） |
| tzdata | Public Domain（时区数据） |
| 官方文档 RAG 索引（`docs-index.*.sqlite`） | 构建期可选拉取自 [BeeCount-Website](https://github.com/TNT-Likely/BeeCount-Website)（同一著作权人维护，README 声明 MIT）；拉取失败时服务自动降级，不影响核心同步与记账功能 |

---

如发现本清单与上游实际协议不符，以上游为准，并欢迎提 Issue 指正。

# BeeCount Cloud &nbsp; [English](./README.en.md)

[![Docker Pulls](https://img.shields.io/docker/pulls/sunxiao0721/beecount-cloud)](https://hub.docker.com/r/sunxiao0721/beecount-cloud)
[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue)](./LICENSE)

[🌐 官网](https://count.beejz.com) · [📖 文档](https://count.beejz.com/docs/intro) · [💝 捐赠](#-捐赠支持) · [🤝 商务合作](mailto:sunxiaoyes@outlook.com?subject=BeeCount%20Business%20Inquiry)

**[BeeCount(蜜蜂记账)](https://github.com/TNT-Likely/BeeCount) App 的自部署同步云端。** 让 iOS / Android / Web 三端共用一份完全属于你的账本 — 无广告、无订阅、无第三方依赖。

![BeeCount Cloud Web 控制台](./docs/screenshot-zh.png)

> 🤖 **新:用 LLM 直接管理账本** — BeeCount Cloud 内置 [MCP](https://count.beejz.com/docs/mcp) server,在 Claude Desktop / Cursor / Cline 里跟 LLM 自然语言对话就能查询交易、记账、改预算。👉 **[查看 MCP 文档](https://count.beejz.com/docs/mcp)**

---

## 🤔 为什么选 BeeCount Cloud

### vs 其他自托管账本

| 项 | BeeCount Cloud | Firefly III | Actual Budget | Maybe Finance |
|---|---|---|---|---|
| 移动端原生 App | ✅ iOS + Android | ❌ Web only | ⚠️ 仅 Web PWA | ❌ Web only |
| 实时多端同步 | ✅ WebSocket 秒级 | ❌ 无 | ⚠️ 文件同步 | ❌ 无 |
| AI 智能记账 | ✅ AI / OCR / 语音 | ❌ | ❌ | ⚠️ 部分 |
| 部署成本 | 单容器 + 1 个 volume | 容器 + Postgres | 容器 + 文件存储 | 多服务 |
| 加密备份 | ✅ AES-256 + 多远端 | ⚠️ 手动 | ❌ | ⚠️ 手动 |
| 中文 / i18n | ✅ 简繁中英 | ⚠️ 部分 | ❌ | ❌ |

### vs 商业云账本

- 🔐 **隐私第一** — 数据不离开你的服务器,开发者无法访问
- 💰 **完全免费** — 一个 Docker volume 的成本,没有订阅
- 🛡️ **无锁定** — 数据 = SQLite + 附件文件,随时打包带走
- 🔓 **代码可审计** — 全开源,FastAPI + React 都在仓库里

---

## ✨ 核心特性

### 同步

- **双向实时同步** — 手机 / 网页改动约 2 秒内送达其他设备(WebSocket)
- **离线优先** — App 本地先写,恢复网络后自动对账;冲突按"最后写入 + 设备 ID"确定性解决
- **实体级变更** — 交易 / 账户 / 分类 / 标签 / 预算 分别跟踪,不做全量快照覆盖
- **会话自愈** — token 过期自动用本地凭证重登,网络抖动后设备重连不掉线
- **深度体检** — 同步页下拉刷新时对比本地和云端计数,发现差异自动修复

### 共享账本(多人协作)

- **Owner / Editor 双角色** — Owner 邀请 / 踢人 / 改账本元数据;Editor 共记交易
- **一键邀请** — Owner 在 App / Web 上生成邀请码(默认 24 小时),Editor 输码即加入
- **谁记的 / 谁编辑的** — 每条交易自动标 creator + last editor(头像 + 角色,App 编辑器 + Web 详情弹窗都展示)
- **成员收支统计** — Web 端独立图表弹窗(柱图 + 饼图 + KPI),App 端简版列表
- **实时 WS 推送** — 任一成员改动其他成员秒级看到,离线期间被踢 / 接受邀请也能正确收敛

### 记账

- **多账本**,每本独立币种
- **交易** — 收入 / 支出 / 转账,多账户、分类、标签、附件
- **预算** — 按分类或总额,月 / 年周期
- **周期记账**(App)
- **CSV 导入导出**(App,支持支付宝/微信账单)
- **丰富图表** — 月度趋势、分类占比、年度热力图、储蓄率、标签/账户 Top 排行

### 偏好(跨端同步)

- 主题色、收支配色、头像、昵称
- 月份显示格式、紧凑金额、交易时间展示开关
- AI 服务商配置 + 自定义提示词(App AI 集成)

### Web 控制台

- 完整记账 UI(交易 / 账户 / 分类 / 标签 / 预算)
- 响应式 Dashboard(与 App 观感一致,移动端友好)
- **⌘K 命令面板 + AI 文档问答** — 任意页面 ⌘K(macOS)/ Ctrl+K 打开搜索;输入 `?xxx` 或选「问 AI」,基于官方文档 RAG 检索 + 用 App 配的 LLM 生成答案,自动贴 source 链接
- **PWA 支持** — 浏览器地址栏的"安装"图标点一下,即可作为独立 app 装到桌面 / Dock,断网时离线读缓存
- 三语 — 简体中文 / 繁體中文 / English
- 深浅色主题 + 个性化主题色
- 管理面板 — 设备 / 健康 / 同步错误 / 备份归档 / **实时服务端日志**

### 管理与运维

- 内存 ring buffer 日志查看器(级别 / 来源 / 关键词过滤 + 自动刷新)
- 设备会话列表、在线状态、强制下线
- Prometheus `/metrics`,`/ready` 健康探针

---

## 🔐 备份系统

> 单容器自带的**多远端 + AES-256 加密**备份系统。本地数据库 / 附件 / JWT 密钥可定时自动推送到任意 S3 / R2 / B2 / WebDAV / Google Drive / OneDrive。

### 关键特性

- **rclone 多远端 fan-out** — 一份备份并行推到多个远端做冗余,任何一家挂了都还有
- **AES-256 加密 zip** — 备份文件是标准的密码加密 zip,**用户从对象存储下载下来双击 → macOS Archive Utility / 7-Zip / Keka / WinRAR 自动弹密码框 → 解开**(脱离 BeeCount 服务也能恢复)
- **APScheduler cron 调度** — 标准 cron 表达式,时区跟随容器 `TZ`
- **保留期清理** — 保留最近 N 天,旧的自动删,`keep_at_least=1` 防误配
- **Web 三标签页**:
  - **远端配置** — S3 / R2 / B2 / WebDAV 等表单填写,32 位口令一键生成
  - **定时任务** — cron 预设、多远端选择、立即运行
  - **历史与进度** — 实时上传进度、历史记录、一键 Restore
- **Restore 隔离目录** — 服务端恢复**绝不动 live data**,只往 `<DATA_DIR>/restore/<run_id>/` 写,用户手动 cp/rsync 替换
- **审计日志** — 每次创建 / 测试 / 揭露 / 备份运行都打 audit log

### 默认推荐

- **每天 4 点本地时间**,保留 30 天,加密 + 包含附件
- **2 个远端冗余**(如 R2 + WebDAV),其中之一挂了不影响

### 灾难恢复

只要你有 .zip 文件 + 口令,任何系统、任何标准解压工具都能解开备份,不依赖 BeeCount 服务存在。

---

## 📸 截图

完整页面截图保留图表、列表底部与分页;点击图片可查看原图。使用独立演示账本与合成小票。

![中文仪表盘完整页面](./docs/screenshot-zh.png)

<details>
<summary>更多 Web 界面:交易、资产、小票、设备与暗黑模式</summary>

### 交易与分页

![交易列表与完整分页](docs/screenshots/zh-02-transactions.png)

### 资产与账户

![资产与账户完整页面](docs/screenshots/zh-05-assets.png)

### 小票原图与关联流水

![小票预览与完整工具栏](docs/screenshots/zh-04-attachments.png)

### 设备与会话

![设备管理](docs/screenshots/zh-03-devices.png)

### 暗黑模式

![暗黑仪表盘完整页面](docs/screenshots/zh-01-home-dark.png)

</details>

[English 截图与说明](README.en.md#-screenshots)

### Web 小票附件

![添加并预览小票附件](docs/demos/zh/transaction-attachments.gif)

---

## 🚀 Docker Compose 部署

预构建镜像 [`sunxiao0721/beecount-cloud`](https://hub.docker.com/r/sunxiao0721/beecount-cloud) 一体化打包 FastAPI 后端 + Web 控制台 — 单容器 + 一个数据卷,搞定。

### 1) 新建 `docker-compose.yml`

```yaml
services:
  beecount-cloud:
    image: sunxiao0721/beecount-cloud:latest
    restart: unless-stopped
    ports:
      - "8869:8080"
    volumes:
      - ./data:/data
    environment:
      # —— 可选:启用 ⌘K「AI 文档问答」(对官方文档做 RAG 检索)——
      # 不填这把 key 也行,功能就走 fallback「跳官网搜文档」,其它功能完全不受影响。
      # 默认走 SiliconFlow 免费 quota(月 10 万次问答足够小规模自托管),
      # 注册 https://siliconflow.cn 拿 key 填进来即可。
      EMBEDDING_BASE_URL: https://api.siliconflow.cn/v1
      EMBEDDING_MODEL: BAAI/bge-m3
      EMBEDDING_API_KEY: ""        # ← 填你的 SiliconFlow key 启用 AI Q&A
```

> 兼容的 embedding provider 完整列表(SiliconFlow / OpenAI / 智谱 / 阿里 / 火山 / Voyage / Mistral / Jina / Together / 自托管 Ollama...)+ 切换说明 见 [`.env.example`](./.env.example)。**关键约束**:`EMBEDDING_MODEL` 必须跟 docker image 里自带的 sqlite 索引 build 时一致(默认 `BAAI/bge-m3`),换 model 必须双侧同步重 build 索引。

> 文档索引会保留镜像内置版本作为离线兜底,并默认每 6 小时从 BeeCount-Website 检查一次更新;更新会校验完整中英文索引后热切换,不需要重启或重建镜像。可在「设置 → 健康」查看构建时间并由管理员手动更新;用 `RAG_INDEX_REFRESH_INTERVAL_SECONDS=0` 关闭自动检查。

### 2) 启动

```bash
docker compose up -d
# 查看首次启动生成的随机管理员账号密码:
docker compose logs beecount-cloud | grep -A 10 "初次启动"
```

看到类似:

```
 BeeCount Cloud — 初次启动,已自动创建管理员账号:

   邮箱:    owner@example.com
   密码:    <生成的密码>
```

拿这个账号:

- 浏览器访问 `http://<你的服务器 IP>:8869` 即可用 **Web 管理端**
- App 里选「BeeCount Cloud」,填服务器地址 + 上面账号登录

### 3) 升级

```bash
docker compose pull
docker compose up -d
```

Alembic 迁移会在容器启动时自动执行(详见[数据库迁移](#-数据库迁移))。

### 4) 备份

`./data/` 目录包含所有持久化数据:SQLite 数据库、附件、备份归档、JWT 密钥。直接打包目录即可:

```bash
tar czf beecount-$(date +%F).tar.gz ./data
```

或更推荐的:配置内置的**多远端加密备份**(见[备份系统](#-备份系统)),自动 cron 推到 S3 / R2 / WebDAV。

### 5) 自定义初始管理员

```yaml
services:
  beecount-cloud:
    image: sunxiao0721/beecount-cloud:latest
    restart: unless-stopped
    ports:
      - "8869:8080"
    environment:
      # 自指定管理员账号(替代默认随机生成):
      BOOTSTRAP_ADMIN_EMAIL: me@example.com
      BOOTSTRAP_ADMIN_PASSWORD: <你的强密码>
      # 调度器时区(默认 Asia/Shanghai,跟容器 TZ 同步):
      # TZ: Asia/Shanghai
    volumes:
      - ./data:/data
```

### 6) 公网部署

建议在前面套一层 nginx / caddy 做 HTTPS + 域名。App 和 Web 都支持 `https://` 地址。

---

## 🗄️ 数据库迁移

schema 版本由 [Alembic](https://alembic.sqlalchemy.org/) 管理。

**每次容器启动**入口脚本会执行:

```bash
alembic upgrade head && uvicorn server:app --host 0.0.0.0 --port 8080
```

所以升级镜像后,任何新迁移会在服务接收请求前自动按顺序执行。数据持久化在 `./data/` 目录,升级无需手动介入。

如果迁移失败(罕见),容器会退出、数据库保留在升级前的版本上 — 修复问题后 `docker compose pull && up -d` 重试即可。

---

## 📱 移动端 App 接入

安装 [BeeCount](https://github.com/TNT-Likely/BeeCount) App(iOS / Android),然后在 App 中:

1. 设置 → 云服务 → BeeCount Cloud
2. 填写服务器地址(如 `https://your-domain.com`)和登录凭证
3. 开启同步 — 首次同步会把本地已有数据推送到云端

---

## 🛠️ 本地开发

<details>
<summary>点击展开开发环境搭建</summary>

### 依赖

- Python `3.11+`
- Node `20+`、pnpm `9+`

### 首次安装

```bash
make setup-backend
pnpm -C frontend install
```

### 本地启动

```bash
# 终端 1 — API(端口 8080)
make migrate
make dev-api

# 终端 2 — Web 开发服务(端口 5173)
make dev-web
```

### 示例账号

```bash
make seed-demo
# Email: owner@example.com  Password: 123456
```

### 测试

```bash
make test        # pytest
make lint        # ruff
make typecheck   # mypy
pnpm -C frontend/apps/web test:unit
pnpm -C frontend/apps/web exec tsc --noEmit --skipLibCheck
```

### 一键联动

```bash
make dev-up
```

### 前端包结构

- `frontend/apps/web` — shell、路由、页面编排
- `frontend/packages/api-client` — HTTP + 类型化响应
- `frontend/packages/web-features` — 业务面板、权限、格式化
- `frontend/packages/ui` — shadcn 风格基座(Radix)

### 构建 Docker 镜像

```bash
docker build -t sunxiao0721/beecount-cloud:dev .
docker run -p 8080:8080 -v beecount_data:/data \
  -e JWT_SECRET=dev-secret-at-least-32-bytes-long \
  sunxiao0721/beecount-cloud:dev
```

</details>

---

## 📚 更多文档

- [官网更新日志](https://count.beejz.com/docs/cloud-changelog) · [GitHub Releases](https://github.com/TNT-Likely/BeeCount-Cloud/releases)
- [项目发布与隔离验收 skill](https://github.com/TNT-Likely/BeeCount/blob/main/docs/contributing/PROJECT_SKILLS_ZH.md) — 在 BeeCount 仓维护,按项目安装到 Codex / Claude Code
- [部署指南](./docs/DEPLOYMENT.md)
- [迁移与回滚](./docs/MIGRATION.md)
- [可观测性](./docs/OBSERVABILITY.md)
- [同步架构](./docs/SYNC_ARCHITECTURE.md)
- [MCP server(LLM 集成)](./docs/MCP.md) — Claude Desktop / Cursor / Cline 通过 PAT 直接操作账本([English](./docs/MCP.en.md))
- 运行时 OpenAPI / Swagger UI: 访问 `http://your-domain.com/docs`

---

## 💝 捐赠支持

BeeCount 和 BeeCount Cloud 由同一作者维护。如果这些项目对你有帮助,欢迎请作者喝杯咖啡 ☕,支持持续开发。

### 捐赠方式

[![PayPal](https://img.shields.io/badge/PayPal-Donate-0070BA?logo=paypal&logoColor=white&style=for-the-badge)](https://paypal.me/sunxiaoyes)
[![Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/sunxiao)

<details><summary>支付宝 / 微信二维码</summary>

| 支付宝 | 微信支付 |
|:---:|:---:|
| <img src="https://raw.githubusercontent.com/TNT-Likely/BeeCount/main/docs/donate/alipay.png" width="160" alt="支付宝"/> | <img src="https://raw.githubusercontent.com/TNT-Likely/BeeCount/main/docs/donate/wechat.png" width="160" alt="微信支付"/> |

</details>

<details>
<summary>USDT</summary>

**币安 Pay**(币安 App 内扫码转账):

<img src="https://raw.githubusercontent.com/TNT-Likely/BeeCount/main/docs/donate/binance.png" width="220" alt="币安 Pay 收款码"/>

**链上 USDT(TRC20)**——任意 TRON 钱包扫码:

地址:`TKBV69B2AoU67p3vDhnJUbMJtZ1DxuUF5C`

<img src="https://raw.githubusercontent.com/TNT-Likely/BeeCount/main/docs/donate/trc20.png" width="220" alt="USDT TRC20 地址二维码"/>

</details>

感谢支持项目的朋友们,支持者头像见 [App 支持者列表](https://github.com/TNT-Likely/BeeCount/blob/main/README.md#感谢支持者)。

---

## 🤝 商务合作

欢迎商业例外授权（闭源修改 / OEM 集成等需求）、部署协助、定制开发与合作咨询。请邮件联系,并简要说明你的需求与使用场景。

**[📧 sunxiaoyes@outlook.com](mailto:sunxiaoyes@outlook.com?subject=BeeCount%20Business%20Inquiry)**

---

## 📄 许可证

Copyright (c) 2024-2026 sunxiao (GitHub: TNT-Likely)

本仓库内的 **BeeCount Cloud 服务端与 Web 管理端**采用 **GNU Affero General Public License v3.0 only（`AGPL-3.0-only`）**，完整协议正文见 [LICENSE](./LICENSE)；第三方组件及镜像附带工具按各自许可执行（见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)）。

| 场景 | 说明 |
|---|---|
| ✅ **个人 / 家庭 / 企业自部署** | 免费使用与修改，可自建同步服务，也可依法提供收费托管或 SaaS 服务 |
| ✅ **开源修改与再分发** | 允许修改与再分发，衍生作品须同样以 `AGPL-3.0-only` 授权并保留版权与许可声明 |
| ⚠️ **网络交互源码义务（第 13 条）** | 修改本软件并通过网络向远程用户提供交互时，须显著向所有交互用户免费提供该修改版本对应的完整源代码（无需向本仓库回传） |
| 💼 **闭源 / OEM 商业例外** | 如需在无法履行 AGPL-3.0 开源义务的场景下闭源修改、白标或商业集成，请联系著作权人洽谈书面商业例外授权 |

**边界与生效说明**：

- **生效版本**：`AGPL-3.0-only` 适用于 `1.12.0` 之后的正式发布版本及采用本许可的提交；`1.12.0` 及此前已发布版本按各自发布时随附的许可条款执行，已签署的书面商业授权合同继续按原合同履行。
- **对应源码获取**：各正式版本的对应源码归档均可通过 [GitHub Releases](https://github.com/TNT-Likely/BeeCount-Cloud/releases) 及对应版本 tag 免费获取。
- **移动端独立许可**：[BeeCount 移动端 App](https://github.com/TNT-Likely/BeeCount) 单独许可，不受本仓库 `AGPL-3.0-only` 变更影响。
- **商标与运营方标识**：`BeeCount` / `蜜蜂记账` 名称及相关标识由著作权人独立管理。第三方基于本项目运营服务时，请清楚标明实际运营方，避免用户误认为官方服务。

如需洽谈书面商业例外授权，请发邮件至 [sunxiaoyes@outlook.com](mailto:sunxiaoyes@outlook.com?subject=BeeCount%20Cloud%20Commercial%20License%20Inquiry)。

---

## 🔗 相关链接

- 移动端 App: <https://github.com/TNT-Likely/BeeCount>
- Docker Hub: <https://hub.docker.com/r/sunxiao0721/beecount-cloud>
- 问题反馈: <https://github.com/TNT-Likely/BeeCount-Cloud/issues>

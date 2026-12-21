# BeeCount Cloud

[![GitHub Release](https://img.shields.io/github/v/release/TNT-Likely/BeeCount-Cloud?display_name=tag&sort=semver)](https://github.com/TNT-Likely/BeeCount-Cloud/releases/latest) [![Docker Pulls](https://img.shields.io/docker/pulls/sunxiao0721/beecount-cloud)](https://hub.docker.com/r/sunxiao0721/beecount-cloud) [![Docker amd64 and arm64](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/sunxiao0721/beecount-cloud/tags) [![AGPL 3.0](https://img.shields.io/badge/License-AGPL%203.0-2EA44F)](./LICENSE)

BeeCount Cloud 是 [蜜蜂记账（BeeCount）](https://github.com/TNT-Likely/BeeCount) iOS / Android App 的自托管同步服务，内置 Web 记账界面，账本保存在你自己的服务器上。

[快速开始](#快速开始) · [部署文档](#部署与运维) · [MCP](./docs/MCP.md) · [官网](https://count.beejz.com) · [捐赠](#-捐赠支持) · [商务合作](#-商务合作) · [English](./README.en.md)

## Cloud Web 演示

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/demos/zh/cloud-web-overview-dark.gif">
  <img src="./docs/demos/zh/cloud-web-overview-light.gif" alt="BeeCount Cloud Web 实录，新增支出后更新交易列表和仪表盘">
</picture>

在演示账本新增一笔支出，在交易列表确认记录，再回到仪表盘查看统计更新。

<details>
<summary>查看静态截图与小票附件演示</summary>

![BeeCount Cloud 中文仪表盘](./docs/screenshot-zh.png)

### 交易与分页

![交易列表与分页](./docs/screenshots/zh-02-transactions.png)

### 资产与账户

![资产与账户](./docs/screenshots/zh-05-assets.png)

### 小票附件

![小票预览与关联交易](./docs/screenshots/zh-04-attachments.png)

![添加并预览小票附件](./docs/demos/zh/transaction-attachments.gif)

### 设备与会话

![设备管理](./docs/screenshots/zh-03-devices.png)

### 暗色模式

![暗色仪表盘](./docs/screenshots/zh-01-home-dark.png)

</details>

## 快速开始

在已安装 Docker 和 Compose 的服务器上新建一个目录，将以下内容保存为该目录中的 `docker-compose.yml`。镜像内含服务端和 Web 界面，数据库与附件等持久数据保存在同目录的 `./data/`。

```yaml
services:
  beecount-cloud:
    image: sunxiao0721/beecount-cloud:latest
    restart: unless-stopped
    ports:
      - "8869:8080"
    volumes:
      - ./data:/data
```

### 1. 启动并登录 Web

在该目录下运行：

```bash
docker compose up -d
docker compose logs -f beecount-cloud
```

首次启动会在日志中显示自动创建的管理员邮箱和密码。看到凭据后，按 `Ctrl+C` 退出日志查看。打开 `http://服务器地址:8869`，用该账号登录 Web 并修改初始密码。

### 2. 连接蜜蜂记账 App

1. 在 App 中打开「我的 → 云服务 → 云端协同」，选择「BeeCount Cloud」。
2. 填入手机能访问的服务器地址，如 `http://192.168.1.100:8869`，以及刚才登录 Web 的邮箱和密码，保存配置。
3. 如果 BeeCount Cloud 还未启用，再点一次服务卡片并确认切换。
4. 等当前账本完成同步后，在 Web 选择同一账本，核对一笔 App 中已有的交易。

如果需要手动触发同步，在 App 打开「我的 → 同步」并下拉刷新。若提示登录，使用上面配置的账号。

通过公网访问时，请使用 HTTPS 地址。更多配置和常见问题见[自建云指南](https://count.beejz.com/docs/cloud-sync/beecount-cloud)和[部署与运维](#部署与运维)。

## 核心能力

- **离线记账与双向同步**。App 可以离线记账，联网后与其他设备和 Web 同步交易、账户、分类、标签、预算及相关偏好。
- **共享账本**。邀请家人或队友一起记账，查看每笔交易由谁创建和编辑。
- **Web 记账**。管理多账本、交易、预算和小票附件，查看图表，也可将 Web 界面作为 PWA 安装。
- **自动备份**。定时生成加密归档，可推送到 S3、R2、WebDAV 等多个远端。
- **MCP 集成**。从 Claude Desktop、Cursor 等客户端查询账本、记账和管理预算。[查看接入方式](./docs/MCP.md)

## 部署与运维

| 任务 | 文档 |
| --- | --- |
| 部署、HTTPS、初始化账号和可选配置 | [部署指南](./docs/DEPLOYMENT.md) · [公网部署](./docs/DEPLOYMENT.md#public-deployment) |
| 升级与回滚 | [升级步骤](./docs/DEPLOYMENT.md#upgrade) · [迁移说明](./docs/MIGRATION.md) · [回滚步骤](./docs/ROLLBACK_SOP.md) |
| 定时备份与恢复 | [备份指南](./docs/DEPLOYMENT.md#backup-and-restore) |
| 检查服务与同步状态 | [常见问题](https://count.beejz.com/docs/cloud-sync/beecount-cloud#常见问题) · [可观测性](./docs/OBSERVABILITY.md) · [同步架构](./docs/SYNC_ARCHITECTURE.md) |
| 接入 AI 客户端或 API | [MCP 接入](./docs/MCP.md) · 服务运行后访问 `/docs` 查看 OpenAPI |

## 参与项目

[更新日志](https://count.beejz.com/docs/cloud-changelog) · [GitHub Releases](https://github.com/TNT-Likely/BeeCount-Cloud/releases) · [问题反馈](https://github.com/TNT-Likely/BeeCount-Cloud/issues) · [贡献指南](./CONTRIBUTING.md)

### 本地开发

<details>
<summary>点击展开开发环境搭建</summary>

#### 依赖

- Python `3.11+`
- Node `20+`、pnpm `9+`

#### 首次安装

```bash
make setup-backend
pnpm -C frontend install
```

#### 本地启动

```bash
# 终端 1 — API(端口 8080)
make migrate
make dev-api

# 终端 2 — Web 开发服务(端口 5173)
make dev-web
```

#### 示例账号

若要使用预设的本地开发账号，请在首次启动 API 前执行：

```bash
make migrate
make seed-demo
```

新建的管理员 `owner@example.com` 和普通用户 `test@example.com` 的初始密码均为 `123456`。已有账号保留原密码。

#### 测试

```bash
make test        # pytest
make lint        # ruff
make typecheck   # mypy
pnpm -C frontend/apps/web test:unit
pnpm -C frontend/apps/web exec tsc --noEmit --skipLibCheck
```

#### 一键联动

```bash
make dev-up
```

#### 前端包结构

- `frontend/apps/web` — shell、路由、页面编排
- `frontend/packages/api-client` — HTTP + 类型化响应
- `frontend/packages/web-features` — 业务面板、权限、格式化
- `frontend/packages/ui` — shadcn 风格基座(Radix)

#### 构建 Docker 镜像

```bash
docker build -t sunxiao0721/beecount-cloud:dev .
docker run -p 8080:8080 -v beecount_data:/data \
  -e JWT_SECRET=dev-secret-at-least-32-bytes-long \
  sunxiao0721/beecount-cloud:dev
```

</details>

发布与隔离验收流程见 [项目 skills](https://github.com/TNT-Likely/BeeCount/blob/main/docs/contributing/PROJECT_SKILLS_ZH.md)。

### 💝 捐赠支持

BeeCount 和 BeeCount Cloud 由同一作者维护。如果这些项目对你有帮助,欢迎请作者喝杯咖啡 ☕,支持持续开发。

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

### 🤝 商务合作

欢迎商业例外授权（闭源修改 / OEM 集成等需求）、部署协助、定制开发与合作咨询。请邮件联系,并简要说明你的需求与使用场景。

**[📧 sunxiaoyes@outlook.com](mailto:sunxiaoyes@outlook.com?subject=BeeCount%20Business%20Inquiry)**

### 📄 许可证

Copyright (c) 2026 sunxiao (GitHub: TNT-Likely)

本仓库内的 **BeeCount Cloud 服务端与 Web 管理端**采用 **GNU Affero General Public License v3.0 only（`AGPL-3.0-only`）**，完整协议正文见 [LICENSE](./LICENSE)；第三方组件及镜像附带工具按各自许可执行（见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)）。

<details>
<summary>适用场景与生效版本</summary>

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

</details>

如需洽谈书面商业例外授权，请发邮件至 [sunxiaoyes@outlook.com](mailto:sunxiaoyes@outlook.com?subject=BeeCount%20Cloud%20Commercial%20License%20Inquiry)。

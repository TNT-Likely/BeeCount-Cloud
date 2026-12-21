# BeeCount Cloud

[![GitHub Release](https://img.shields.io/github/v/release/TNT-Likely/BeeCount-Cloud?display_name=tag&sort=semver)](https://github.com/TNT-Likely/BeeCount-Cloud/releases/latest) [![Docker Pulls](https://img.shields.io/docker/pulls/sunxiao0721/beecount-cloud)](https://hub.docker.com/r/sunxiao0721/beecount-cloud) [![Docker amd64 and arm64](https://img.shields.io/badge/Docker-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white)](https://hub.docker.com/r/sunxiao0721/beecount-cloud/tags) [![AGPL 3.0](https://img.shields.io/badge/License-AGPL%203.0-2EA44F)](./LICENSE)

BeeCount Cloud is the self-hosted sync server for the [BeeCount](https://github.com/TNT-Likely/BeeCount) iOS and Android app. It includes a Web app for bookkeeping and keeps your ledgers on your own server.

[Quick start](#quick-start) · [Deployment docs](#deployment-and-operations) · [MCP](./docs/MCP.en.md) · [Website](https://count.beejz.com/en/) · [Donate](#-donate) · [Business inquiries](#-business-inquiries) · [简体中文](./README.md)

## Cloud Web demo

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/demos/en/cloud-web-overview-dark.gif">
  <img src="./docs/demos/en/cloud-web-overview-light.gif" alt="BeeCount Cloud Web recording showing a new expense in Transactions and the updated dashboard">
</picture>

Record an expense, find it in Transactions, then return to the dashboard to see the updated totals.

<details>
<summary>See screenshots and the receipt attachment demo</summary>

![BeeCount Cloud English dashboard](./docs/screenshot-en.png)

### Transactions and pagination

![Transaction list and pagination](./docs/screenshots/en-02-transactions.png)

### Assets and accounts

![Assets and accounts](./docs/screenshots/en-05-assets.png)

### Receipt attachments

![Receipt preview and related transaction](./docs/screenshots/en-04-attachments.png)

![Adding and previewing a receipt attachment](./docs/demos/en/transaction-attachments.gif)

### Devices and sessions

![Device management](./docs/screenshots/en-03-devices.png)

### Dark mode

![Dark dashboard](./docs/screenshots/en-01-home-dark.png)

</details>

## Quick start

On a server with Docker and Compose installed, create a directory and save the following as `docker-compose.yml`. The image includes the server and Web app. Your database, attachments, and other persistent data go in the `./data/` directory next to the Compose file.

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

### 1. Start the server and sign in on the Web

Run these commands in the same directory.

```bash
docker compose up -d
docker compose logs -f beecount-cloud
```

On first launch, the logs show the generated admin email and password. Once you have them, press `Ctrl+C` to stop following the logs. Open `http://your-server:8869`, sign in with that account, and change the initial password.

### 2. Connect the BeeCount app

1. In BeeCount, go to **Mine → Cloud Service → Cloud Sync** and select **BeeCount Cloud**.
2. Enter a server URL your phone can reach, such as `http://192.168.1.100:8869`, and the email and password you used on the Web. Save the configuration.
3. If BeeCount Cloud is inactive, tap its service card again and confirm the switch.
4. Once your current ledger finishes syncing, open the same ledger on the Web and check for an existing transaction from the app.

To trigger a sync manually, open **Mine → Sync** in the app and pull to refresh. If prompted, sign in with the account you configured above.

Use an HTTPS URL for access over the public internet. See the [self-hosting guide](https://count.beejz.com/en/docs/cloud-sync/beecount-cloud) and [deployment docs](#deployment-and-operations) for configuration and troubleshooting.

## Features

- **Offline bookkeeping and two-way sync.** Log transactions offline in the mobile app. When you reconnect, transactions, accounts, categories, tags, budgets, and related preferences sync across devices and the Web app.
- **Shared ledgers.** Invite family members or teammates and see who created or edited each transaction.
- **Web bookkeeping.** Manage multiple ledgers, transactions, budgets, and receipts, view charts, and install the Web app as a PWA.
- **Automatic backups.** Create encrypted archives on a schedule and send them to multiple destinations such as S3, R2, and WebDAV.
- **MCP integration.** Query ledgers, record transactions, and manage budgets from clients such as Claude Desktop or Cursor. [Connect an MCP client](./docs/MCP.en.md)

## Deployment and operations

| Task | Documentation |
| --- | --- |
| Deploy, set up HTTPS, and configure the initial account and optional features | [Deployment guide](./docs/DEPLOYMENT.md) · [Public deployment](./docs/DEPLOYMENT.md#public-deployment) |
| Upgrade or roll back | [Upgrade steps](./docs/DEPLOYMENT.md#upgrade) · [Migration guide](./docs/MIGRATION.md) · [Rollback steps](./docs/ROLLBACK_SOP.md) |
| Schedule backups and restore data | [Backup guide](./docs/DEPLOYMENT.md#backup-and-restore) |
| Check service health and troubleshoot sync | [FAQ](https://count.beejz.com/en/docs/cloud-sync/beecount-cloud#faq) · [Observability](./docs/OBSERVABILITY.md) · [Sync architecture](./docs/SYNC_ARCHITECTURE.md) |
| Connect an AI client or use the API | [MCP setup](./docs/MCP.en.md) · Open `/docs` on your running server for OpenAPI |

## Project and community

[Changelog](https://count.beejz.com/en/docs/cloud-changelog) · [GitHub Releases](https://github.com/TNT-Likely/BeeCount-Cloud/releases) · [Issue tracker](https://github.com/TNT-Likely/BeeCount-Cloud/issues) · [Contributing](./CONTRIBUTING.md)

### Local Development

<details>
<summary>Click to expand setup</summary>

#### Requirements

- Python `3.11+`
- Node `20+`, pnpm `9+`

#### First-time Install

```bash
make setup-backend
pnpm -C frontend install
```

#### Local Start

```bash
# Terminal 1 — API (port 8080)
make migrate
make dev-api

# Terminal 2 — Web dev server (port 5173)
make dev-web
```

#### Demo Account

To use the preset local development accounts, run these commands before starting the API for the first time.

```bash
make migrate
make seed-demo
```

The new admin account `owner@example.com` and regular account `test@example.com` both start with the password `123456`. Existing accounts keep their passwords.

#### Tests

```bash
make test        # pytest
make lint        # ruff
make typecheck   # mypy
pnpm -C frontend/apps/web test:unit
pnpm -C frontend/apps/web exec tsc --noEmit --skipLibCheck
```

#### One-shot

```bash
make dev-up
```

#### Frontend Package Layout

- `frontend/apps/web` — shell, routing, page composition
- `frontend/packages/api-client` — HTTP + typed responses
- `frontend/packages/web-features` — business panels, permissions, formatting
- `frontend/packages/ui` — shadcn-style base (Radix)

#### Build Docker Image

```bash
docker build -t sunxiao0721/beecount-cloud:dev .
docker run -p 8080:8080 -v beecount_data:/data \
  -e JWT_SECRET=dev-secret-at-least-32-bytes-long \
  sunxiao0721/beecount-cloud:dev
```

</details>

See the [project skills](https://github.com/TNT-Likely/BeeCount/blob/main/docs/contributing/PROJECT_SKILLS_ZH.md) for releases and isolated QA.

### 💝 Donate

BeeCount and BeeCount Cloud are maintained by the same developer. If these projects help you, consider buying the developer a coffee ☕ to support continued development.

[![PayPal](https://img.shields.io/badge/PayPal-Donate-0070BA?logo=paypal&logoColor=white&style=for-the-badge)](https://paypal.me/sunxiaoyes)
[![Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/sunxiao)

<details><summary>Alipay / WeChat QR codes</summary>

| Alipay | WeChat Pay |
|:---:|:---:|
| <img src="https://raw.githubusercontent.com/TNT-Likely/BeeCount/main/docs/donate/alipay.png" width="160" alt="Alipay"/> | <img src="https://raw.githubusercontent.com/TNT-Likely/BeeCount/main/docs/donate/wechat.png" width="160" alt="WeChat"/> |

</details>

<details>
<summary>USDT</summary>

**Binance Pay** — scan with the Binance app:

<img src="https://raw.githubusercontent.com/TNT-Likely/BeeCount/main/docs/donate/binance.png" width="220" alt="Binance Pay QR code"/>

**On-chain USDT (TRC20)** — scan with any TRON wallet:

Address: `TKBV69B2AoU67p3vDhnJUbMJtZ1DxuUF5C`

<img src="https://raw.githubusercontent.com/TNT-Likely/BeeCount/main/docs/donate/trc20.png" width="220" alt="USDT TRC20 address QR code"/>

</details>

Thank you to everyone who supports the projects. See the [App supporter list](https://github.com/TNT-Likely/BeeCount/blob/main/README_EN.md#supporters).

### 🤝 Business Inquiries

For commercial license exceptions (e.g., closed-source modifications or OEM integration), deployment assistance, custom development, or partnerships, email us with a brief description of your needs and use case.

**[📧 sunxiaoyes@outlook.com](mailto:sunxiaoyes@outlook.com?subject=BeeCount%20Business%20Inquiry)**

### 📄 License

Copyright (c) 2026 sunxiao (GitHub: TNT-Likely)

The **BeeCount Cloud server and Web console** in this repository are licensed under the **GNU Affero General Public License v3.0 only (`AGPL-3.0-only`)**. See [LICENSE](./LICENSE) for the full license text. Third-party dependencies and bundled image tools remain under their own licenses (see [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)).

<details>
<summary>Use cases and effective versions</summary>

| Use Case | Terms |
|---|---|
| ✅ **Personal / family / commercial self-hosting** | Free to run and modify; you may also legally operate paid hosting or SaaS |
| ✅ **Open-source modification & redistribution** | Permitted under `AGPL-3.0-only`, keeping copyright and license notices intact |
| ⚠️ **Remote network interaction (Section 13)** | If you modify the software and allow remote users to interact with it over a network, you must prominently offer all interacting users free access to the Corresponding Source of your modified version (upstreaming to this repository is not required) |
| 💼 **Closed-source / OEM commercial exception** | If your use case cannot satisfy AGPL-3.0 source obligations (e.g., proprietary modifications, white-labeling, or OEM embedding), contact the copyright holder for a written commercial license exception |

**Scope & Effective Version**:

- **Effective version**: `AGPL-3.0-only` applies to commits adopting this license and releases after `1.12.0`. Releases `1.12.0` and earlier remain governed by the license included with those versions, and any previously executed written commercial license agreements remain in force under their original terms.
- **Corresponding Source**: Source archives for each release are freely available from [GitHub Releases](https://github.com/TNT-Likely/BeeCount-Cloud/releases) and the corresponding version tags.
- **Mobile App licensed separately**: The [BeeCount mobile app](https://github.com/TNT-Likely/BeeCount) is licensed separately and is not covered by this repository's `AGPL-3.0-only` license.
- **Trademarks & operator attribution**: The `BeeCount` / `蜜蜂记账` names and related marks are managed separately by the copyright holder. Third-party operators hosting services based on this software must clearly identify themselves so users do not mistake them for an official service.

</details>

For commercial license exceptions, email [sunxiaoyes@outlook.com](mailto:sunxiaoyes@outlook.com?subject=BeeCount%20Cloud%20Commercial%20License%20Inquiry).

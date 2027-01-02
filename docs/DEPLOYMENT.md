# Deployment Guide

## Monthly reconciliation

Set `RECONCILIATION_MODE` on the API service and restart it to change the rollout stage.
See [the operator guide](RECONCILIATION.md) for the CSV columns, private data, write limits and rollback.

## Default deployment

Follow the [README quick start](../README.en.md#quick-start) to run the published
image with SQLite. The Compose example serves Web on port `8869` and mounts
`./data` on the host at `/data` in the container. The
[repository Compose file](../docker-compose.yml) uses the same mount.

- SQLite database lives at `/data/beecount.db` (`DATABASE_URL=sqlite:////data/beecount.db`).
- Attachments live at `/data/attachments` (`ATTACHMENT_STORAGE_DIR`).
- Local backup artifacts live at `/data/backups` (`BACKUP_STORAGE_DIR`).
- The generated JWT signing secret lives at `/data/.jwt_secret`. Remote backup configuration lives at `/data/rclone.conf` (`RCLONE_CONFIG_PATH`).
- If your Compose configuration uses a named volume mounted at `/data`, back up that volume. The host path `./data` applies to the bind mount in the quick start.

## Configuration

### Initial administrator

On an empty database, BeeCount Cloud creates `owner@example.com` with a random
password by default. Check `docker compose logs beecount-cloud` or, with the
quick-start bind mount, read `./data/.initial_admin_password`. Change the
generated password after signing in.

To choose the initial credentials, add both variables under the `beecount-cloud`
service before the first start. Set `BEECOUNT_ADMIN_PASSWORD` to a strong password
in the environment or in a private Compose `.env` file.

```yaml
environment:
  BOOTSTRAP_ADMIN_EMAIL: "me@example.com"
  BOOTSTRAP_ADMIN_PASSWORD: "${BEECOUNT_ADMIN_PASSWORD:?Set BEECOUNT_ADMIN_PASSWORD}"
```

The bootstrap settings apply only while the database has no users.

### AI document Q&A

The Web command palette (`⌘K` or `Ctrl+K`) can answer questions using the
official BeeCount documentation. **Ask AI** needs a server-side embedding key
for document search and a text model configured in the user's AI settings for
the answer. Without the embedding key, the command links to the official docs.

To enable it with the default embedding provider, set `EMBEDDING_API_KEY` in
your environment or private Compose `.env` file and add the following to the
service configuration. Recreate the container with `docker compose up -d`.

```yaml
environment:
  EMBEDDING_BASE_URL: "https://api.siliconflow.cn/v1"
  EMBEDDING_MODEL: "BAAI/bge-m3"
  EMBEDDING_API_KEY: "${EMBEDDING_API_KEY:-}"
```

The embedding model must match the one that generated the document index. The
official index uses `BAAI/bge-m3`. If you switch models, build and serve both the
English and Chinese indexes with the new model. See [`.env.example`](../.env.example)
for provider examples and `RAG_INDEX_SOURCE_URL`.

The image includes a fallback index and checks BeeCount-Website for updates
every six hours by default. It validates both languages before switching to the
new index without a restart. In **Settings → Health**, admins can see the build
times and update the index manually. Set `RAG_INDEX_REFRESH_INTERVAL_SECONDS=0`
to disable automatic checks.

### Cloud timezone

The official image defaults to `TZ=Asia/Shanghai`. You can explicitly override it
under the service's `environment` section in Compose:

```yaml
environment:
  TZ: "Asia/Shanghai"
  # Optional: takes precedence over TZ for scheduling and offset-free MCP times.
  # SCHEDULER_TIMEZONE: "Asia/Shanghai"
```

Recreate the container after changing environment variables (`docker compose up -d`).
MCP transaction timestamps with explicit UTC offsets retain their actual instant;
offset-free timestamps use `SCHEDULER_TIMEZONE`, then `TZ`. See
[MCP time rules](./MCP.md#交易时间与-csv-时区) for source-timezone fallback and CSV examples.
Older MCP versions ignore these defaults when writing transactions; setting `TZ`
alone does not fix their eight-hour shift. Existing records are not rewritten.

### Project cooperation links

Web's About dialog includes a secondary **BeeCount project business cooperation**
link, and AI settings includes a provider setup guide. Both open the project's
website in a new tab. They do not change provider configuration or load advertising
scripts. The AI settings entry is a single secondary guide link.

Self-host operators can hide both links with a backend runtime setting:

```yaml
environment:
  PROJECT_PARTNERSHIPS_ENABLED: "false"
```

The default is `true`. Recreate the container to apply the setting; no frontend
rebuild is required. Public `GET /api/v1/web-config` (or the configured API prefix)
returns only this display flag. Web hides these links until configuration loads,
and also hides them if this endpoint is unavailable on an older backend.

## Public deployment

- Run a TLS reverse proxy such as Caddy, Nginx, or Traefik in front of BeeCount Cloud. Use the `https://` address in both Web and App.
- Keep `/data` on persistent storage. The image creates a 32-byte JWT signing secret in `/data/.jwt_secret` on first boot. Set `JWT_SECRET` if you manage the key separately.

## Health checks

- Liveness: `GET /healthz`
- Readiness: `GET /ready`
- Metrics: `GET /metrics`
- The image includes a container health check for `/healthz`.

## Upgrade

Review the [release notes](https://github.com/TNT-Likely/BeeCount-Cloud/releases)
and [back up your data](#backup-and-restore) before updating the published image.

```bash
docker compose pull
docker compose up -d
```

The image runs Alembic migrations before starting the API. Check `GET /ready` and
sign in to Web after the upgrade. For schema and recovery procedures, see
[Migration & Rollback](./MIGRATION.md) and the [Rollback SOP](./ROLLBACK_SOP.md).

## Backup and restore

### Full data backup

For the quick-start `./data:/data` bind mount, stop the service before archiving
the full data directory. This includes the SQLite database, attachments,
rclone configuration, local backup artifacts, and generated JWT secret.

```bash
mkdir -p ./backups
docker compose stop beecount-cloud
(umask 077 && tar -czf "./backups/beecount-data-$(date +%Y%m%d-%H%M%S).tar.gz" ./data)
docker compose start beecount-cloud
```

For a named volume, archive the contents of the volume mounted at `/data` while
the service is stopped. Keep a separate copy of your Compose configuration and
any environment-supplied secrets needed to recreate the service. Store the
backup somewhere private.

### Online SQLite backup

For a database-only snapshot while the service is running, use the
[backup script](../scripts/backup_sqlite.sh) on the host with `sqlite3` installed.
From a repository checkout, give it the actual host-side database path.

```bash
./scripts/backup_sqlite.sh /path/to/beecount/data/beecount.db ./backups/sqlite
```

The script uses SQLite's online backup API to include writes in the WAL and
produce a standalone database file.

### Scheduled remote backups

Use the **Backup** page in Web to schedule SQLite snapshots with optional
attachments and upload them to one or more rclone remotes.

1. In **Remotes**, create and test each destination, such as S3, R2, B2, WebDAV,
   Google Drive, or OneDrive. Enable encryption to upload password-protected
   AES-256 ZIP archives. Save the passphrase separately so you can recover the
   archive if the server is unavailable.
2. In **Schedules**, choose the remotes, enable **Include attachments** if needed,
   and set a cron expression and retention period. For example, `0 4 * * *`
   runs daily at 04:00 in the [configured time zone](#cloud-timezone).
3. Select **Run Now** and check the result for each destination in **Runs**.

### Restore

In **Backup → Runs**, select **Restore** to download and extract a remote
archive into a staging directory. If the reported path is inside the container,
copy it to the host. For example, with the default image and run ID `123`:

```bash
docker compose cp beecount-cloud:/app/data/restore/123/extracted ./restore-staging
```

You can also download the archive directly from the remote and extract it with
`tar` for `.tar.gz` or a tool with AES ZIP support for `.zip`.

For SQLite, stop the service and preserve the current data before replacing
files. A scheduled backup contains `db.sqlite3`, which restores to
`beecount.db` at the default database path. Restore any included attachments
and `.jwt_secret` alongside it. Follow the [Rollback SOP](./ROLLBACK_SOP.md#sqlite)
to remove the old WAL and SHM files before replacing the database, then restart
and verify the instance. The SOP also covers [PostgreSQL](./ROLLBACK_SOP.md#postgresql).

## App scope troubleshooting

- Symptom: App shows collaboration role as not ready or device page reports `Insufficient scope`.
- `ALLOW_APP_RW_SCOPES` defaults to `true`. Check whether your instance overrides it to `false`.
- Apply changes: restart service/container, then sign out/in again in App to refresh token/session context.
- Device API defaults: `GET /api/v1/devices` now returns `view=deduped` and `active_within_days=30` by default.
  - Full sessions: `GET /api/v1/devices?view=sessions&active_within_days=0`
  - Deduped devices keep `session_count` for readability.

## Self-host member management

- Web collaboration page supports direct member management by email (`add/update/remove`) without requiring invite-code flow.
- Recommended operation path for self-hosting: manage shared ledger members in Web/admin, keep App as collaboration read surface.

## Minimal self-host troubleshooting procedure

- If App role shows "Permission not ready", copy diagnostics from App ledger collaboration page and verify:
  - `role_resolve_status`
  - `scope_hint`
  - `deviceId`
- Verify `ALLOW_APP_RW_SCOPES` is enabled (`true`), restart backend, then sign out/in in App.
- If device list looks too large, keep default deduped view first, then switch to all sessions only for revocation.
- If a user has local default ledger `id=1` and remote shared ledger like `ledger_1.json`, the latest App build auto-reconciles identity on startup:
  - personal ledger is remapped to a namespaced local sync id,
  - `sync_queue`/`sync_state` references are migrated automatically,
  - old snapshot path is copied to the new path best-effort when target path is empty.

## Experimental collaboration policy

- Current collaboration capability is treated as **experimental** for self-host deployments.
- Keep backend API compatibility stable; avoid destructive API removal while App/UI continues to iterate.
- Recommended user-facing policy:
  - App keeps collaboration entry visible with beta warnings.
  - Shared member operations remain managed in Web/admin first.

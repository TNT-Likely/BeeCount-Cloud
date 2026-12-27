# BeeCount Cloud sidecar

The sidecar is the existing FastAPI Cloud application wrapped by
`entrypoint.py`. The wrapper prepares the Desktop data directory, runs Alembic,
and starts `src.main:app` on a loopback address.

## Source checkout

```bash
cd BeeCount-Cloud
.venv/bin/python desktop/sidecar/entrypoint.py \
  --data-dir /tmp/beecount-desktop-data \
  --web-static-dir frontend/apps/web/dist \
  --port 18080
```

The process exposes the existing Cloud health endpoint at
`http://127.0.0.1:18080/healthz`.

## Runtime contract

The Desktop launcher provides these options.

- `--host` defaults to `127.0.0.1`
- `--port` accepts a selected free port
- `--data-dir` is required and must be an OS application-data directory
- `--web-static-dir` points to the bundled React dist
- `--project-root` points to bundled `alembic.ini`, `alembic/`, and `src/`
- `--check` prepares directories and prints a JSON configuration without
  starting Uvicorn

The sidecar writes no user data to its installation directory.

## PyInstaller spike

Build on each target operating system and architecture.

```bash
python -m pip install -r desktop/sidecar/requirements-desktop.txt
python -m PyInstaller desktop/sidecar/beecount_cloud.spec --clean
```

The spec intentionally uses an `onedir` bundle during R1. The Tauri bundle
staging step still needs to copy the React dist and verify `alembic.ini` and
`alembic/` before producing an installer.

On macOS arm64, the R1 bundle is approximately 87 MB before the React dist and
Tauri wrapper are added. The packaged executable has been started against a
temporary data directory and passed Alembic migration, `/healthz`, and
`/api/v1/version` checks.

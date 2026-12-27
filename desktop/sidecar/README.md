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

When `BECOUNT_DESKTOP_MODE=local` is set, the wrapper creates
`<data-dir>/.desktop-bootstrap.json` on a new database. The generated owner
credentials are consumed by the Desktop setup page and removed after the first
successful login. Existing databases are marked complete automatically.

The Desktop supervisor also holds `<data-dir>/.desktop-instance.lock` while the
sidecar is running, which prevents two local Cloud processes from opening the
same SQLite data directory concurrently.

## PyInstaller bundle

Build on each target operating system and architecture.

```bash
python -m pip install -r desktop/sidecar/requirements-desktop.txt
python desktop/scripts/build_sidecar.py --clean \
  --distpath /tmp/beecount-sidecar-dist \
  --workpath /tmp/beecount-sidecar-build
```

The spec uses an `onedir` bundle so a failed import or missing native resource
can be diagnosed from the installed files. `stage_bundle.py` copies this
directory under `desktop/bundle/sidecar` and emits a manifest and checksums
before Tauri builds an installer.

On macOS arm64, the R1 bundle is approximately 87 MB before the React dist and
Tauri wrapper are added. The packaged executable has been started against a
temporary data directory and passed Alembic migration, `/healthz`, and
`/api/v1/version` checks.

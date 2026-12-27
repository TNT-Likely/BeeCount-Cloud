#!/usr/bin/env python3
"""Start BeeCount Cloud as a desktop-managed local sidecar.

This wrapper prepares the OS application-data directory, runs Alembic, and
starts the existing FastAPI app. It intentionally keeps business logic in
``src.main`` so Docker and Desktop use the same Cloud implementation.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path


def _source_root() -> Path:
    # Source checkout: desktop/sidecar/entrypoint.py -> repository root.
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        return Path(meipass).resolve()
    return Path(__file__).resolve().parents[2]


def _ensure_import_path(project_root: Path) -> None:
    value = str(project_root)
    if value not in sys.path:
        sys.path.insert(0, value)


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run BeeCount Cloud for BeeCount Desktop")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--data-dir", required=True, help="Persistent OS application-data directory")
    parser.add_argument("--web-static-dir", help="React dist directory")
    parser.add_argument("--project-root", help="Cloud source/resource root")
    parser.add_argument("--alembic-config", help="Reserved for packaged launchers")
    parser.add_argument("--skip-migration", action="store_true")
    parser.add_argument("--check", action="store_true", help="Prepare paths and print runtime JSON")
    parser.add_argument("--log-level", default="INFO", choices=("DEBUG", "INFO", "WARNING", "ERROR"))
    return parser.parse_args(argv)


def _configure_logging(level: str) -> None:
    logging.basicConfig(
        level=getattr(logging, level),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
        stream=sys.stderr,
        force=True,
    )


def _runtime_json(paths, *, host: str, port: int) -> dict[str, object]:
    return {
        "host": host,
        "port": port,
        "project_root": str(paths.project_root),
        "data_dir": str(paths.data_dir),
        "database_file": str(paths.database_file),
        "web_static_dir": str(paths.web_static_dir),
        "attachments_dir": str(paths.attachments_dir),
        "backups_dir": str(paths.backups_dir),
        "alembic_config": str(paths.alembic_config),
    }


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    _configure_logging(args.log_level)

    project_root = Path(args.project_root).expanduser().resolve() if args.project_root else _source_root()
    _ensure_import_path(project_root)

    from src.desktop_runtime.migration import run_migrations
    from src.desktop_runtime.runtime_paths import (
        RuntimePaths,
        configure_environment,
        ensure_runtime_directories,
    )

    paths = RuntimePaths.resolve(
        data_dir=args.data_dir,
        web_static_dir=args.web_static_dir,
        project_root=project_root,
    )
    ensure_runtime_directories(paths)
    configure_environment(paths)

    if not paths.web_static_dir.is_dir():
        logging.getLogger(__name__).warning("Web static directory does not exist: %s", paths.web_static_dir)

    if args.check:
        print(json.dumps(_runtime_json(paths, host=args.host, port=args.port), ensure_ascii=False, indent=2))
        return 0

    if not args.skip_migration:
        logging.getLogger(__name__).info("Running Alembic migration for %s", paths.database_file)
        run_migrations(paths, config_path=args.alembic_config)

    # Import the FastAPI app only after environment setup and migration. The
    # existing module initializes settings and the database at import time.
    import uvicorn

    from src.main import app

    logging.getLogger(__name__).info("Starting BeeCount Cloud on %s:%d", args.host, args.port)
    uvicorn.run(app, host=args.host, port=args.port, log_level=args.log_level.lower())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Run Cloud schema migrations for the local desktop instance."""

from __future__ import annotations

import os
from pathlib import Path

from alembic.config import Config

from alembic import command

from .runtime_paths import RuntimePaths


def run_migrations(paths: RuntimePaths, *, config_path: str | None = None) -> None:
    """Upgrade the local SQLite database to the latest schema."""

    resolved_config_path = (paths.alembic_config if config_path is None else Path(config_path)).expanduser().resolve()
    if not resolved_config_path.is_file():
        raise FileNotFoundError(f"Alembic config not found: {resolved_config_path}")
    if not paths.alembic_script_location.is_dir():
        raise FileNotFoundError(
            f"Alembic script directory not found: {paths.alembic_script_location}"
        )

    config = Config(str(resolved_config_path))
    config.set_main_option("script_location", str(paths.alembic_script_location))
    config.set_main_option("sqlalchemy.url", os.environ["DATABASE_URL"])
    command.upgrade(config, "head")

"""Resolve and prepare paths for the desktop Cloud sidecar.

The desktop launcher owns the application-data directory. The Cloud process
receives absolute paths through environment variables so the same FastAPI code
can run from a source checkout and from a packaged sidecar.
"""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path


def _bundle_root() -> Path:
    """Return the directory containing packaged resources or the repository."""

    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        return Path(meipass).resolve()
    # runtime_paths.py is under src/desktop_runtime in the source checkout.
    return Path(__file__).resolve().parents[2]


@dataclass(frozen=True)
class RuntimePaths:
    """Absolute paths required by a local Cloud process."""

    project_root: Path
    data_dir: Path
    database_file: Path
    web_static_dir: Path
    attachments_dir: Path
    backups_dir: Path
    backup_staging_dir: Path
    restore_dir: Path
    rag_index_dir: Path
    rclone_config: Path
    logs_dir: Path

    @classmethod
    def resolve(
        cls,
        *,
        data_dir: str | Path,
        web_static_dir: str | Path | None = None,
        project_root: str | Path | None = None,
    ) -> RuntimePaths:
        root = Path(project_root).expanduser().resolve() if project_root else _bundle_root()
        data = Path(data_dir).expanduser().resolve()
        web = (
            Path(web_static_dir).expanduser().resolve()
            if web_static_dir
            else root / "frontend" / "apps" / "web" / "dist"
        )
        return cls(
            project_root=root,
            data_dir=data,
            database_file=data / "beecount.db",
            web_static_dir=web,
            attachments_dir=data / "attachments",
            backups_dir=data / "backups",
            backup_staging_dir=data / "backup-staging",
            restore_dir=data / "restore",
            rag_index_dir=data / "rag-index",
            rclone_config=data / "rclone.conf",
            logs_dir=data / "logs",
        )

    @property
    def alembic_config(self) -> Path:
        return self.project_root / "alembic.ini"

    @property
    def alembic_script_location(self) -> Path:
        return self.project_root / "alembic"


def ensure_runtime_directories(paths: RuntimePaths) -> None:
    """Create only directories needed by the local process."""

    for directory in (
        paths.data_dir,
        paths.attachments_dir,
        paths.backups_dir,
        paths.backup_staging_dir,
        paths.restore_dir,
        paths.rag_index_dir,
        paths.logs_dir,
    ):
        directory.mkdir(parents=True, exist_ok=True)


def configure_environment(paths: RuntimePaths) -> None:
    """Inject desktop paths into the existing Cloud configuration contract."""

    os.environ.setdefault("APP_ENV", "production")
    os.environ["DATA_DIR"] = str(paths.data_dir)
    os.environ["DATABASE_URL"] = f"sqlite:///{paths.database_file}"
    os.environ["WEB_STATIC_DIR"] = str(paths.web_static_dir)
    os.environ["ATTACHMENT_STORAGE_DIR"] = str(paths.attachments_dir)
    os.environ["BACKUP_STORAGE_DIR"] = str(paths.backups_dir)
    os.environ["BACKUP_STAGING_DIR"] = str(paths.backup_staging_dir)
    os.environ["RESTORE_DIR"] = str(paths.restore_dir)
    os.environ["RAG_INDEX_CACHE_DIR"] = str(paths.rag_index_dir)
    os.environ["RCLONE_CONFIG_PATH"] = str(paths.rclone_config)

    # The source checkout normally relies on the working directory for imports.
    # A packaged executable needs the source root on sys.path before Alembic and
    # FastAPI import `src.*` modules.
    project_root = str(paths.project_root)
    if project_root not in sys.path:
        sys.path.insert(0, project_root)

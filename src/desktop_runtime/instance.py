"""Persistent Desktop instance metadata and local backup helpers.

The desktop shell owns instance selection while Cloud owns business data. This
module keeps the small amount of filesystem state that belongs to the shell in
the same OS application-data directory as the SQLite database.
"""

from __future__ import annotations

import json
import os
import shutil
import tempfile
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any
from zipfile import ZIP_DEFLATED, ZipFile

from .runtime_paths import RuntimePaths

INSTANCE_FILE = "desktop-instance.json"
BOOTSTRAP_FILE = ".desktop-bootstrap.json"


@dataclass(frozen=True)
class InstanceMetadata:
    instance_id: str
    name: str
    mode: str
    target_url: str
    created_at: str
    bundled_cloud_version: str | None = None


def instance_file(data_dir: str | Path) -> Path:
    return Path(data_dir).expanduser().resolve() / INSTANCE_FILE


def load_instance(data_dir: str | Path) -> InstanceMetadata | None:
    target = instance_file(data_dir)
    if not target.is_file():
        return None
    try:
        value = json.loads(target.read_text(encoding="utf-8"))
        return InstanceMetadata(
            instance_id=str(value["instance_id"]),
            name=str(value.get("name") or "BeeCount"),
            mode=str(value["mode"]),
            target_url=str(value["target_url"]),
            created_at=str(value.get("created_at") or ""),
            bundled_cloud_version=value.get("bundled_cloud_version"),
        )
    except (OSError, KeyError, TypeError, ValueError, json.JSONDecodeError):
        return None


def save_instance(data_dir: str | Path, metadata: InstanceMetadata) -> Path:
    target = instance_file(data_dir)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_suffix(".tmp")
    temporary.write_text(
        json.dumps(asdict(metadata), ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    os.replace(temporary, target)
    return target


def mark_bootstrap_complete(data_dir: str | Path) -> Path:
    target = Path(data_dir).expanduser().resolve() / BOOTSTRAP_FILE
    target.parent.mkdir(parents=True, exist_ok=True)
    payload: dict[str, Any] = {"status": "complete", "mode": "local"}
    temporary = target.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, target)
    try:
        target.chmod(0o600)
    except OSError:
        pass
    return target


def _iter_backup_files(paths: RuntimePaths) -> list[tuple[Path, str]]:
    files: list[tuple[Path, str]] = []
    if paths.database_file.is_file():
        files.append((paths.database_file, "beecount.db"))
    jwt_secret = paths.data_dir / ".jwt_secret"
    if jwt_secret.is_file():
        files.append((jwt_secret, ".jwt_secret"))
    for directory, prefix in ((paths.attachments_dir, "attachments"), (paths.backups_dir, "backups")):
        if directory.is_dir():
            for item in sorted(directory.rglob("*")):
                if item.is_file():
                    files.append((item, str(Path(prefix) / item.relative_to(directory))))
    return files


def create_instance_backup(paths: RuntimePaths, destination: str | Path) -> Path:
    """Create an atomic zip backup containing SQLite, attachments and secret."""

    target = Path(destination).expanduser().resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.suffix.lower() != ".zip":
        target = target.with_suffix(target.suffix + ".zip" if target.suffix else ".zip")
    descriptor, temporary_name = tempfile.mkstemp(
        prefix="beecount-backup-", suffix=".zip", dir=target.parent
    )
    os.close(descriptor)
    temporary = Path(temporary_name)
    try:
        with ZipFile(temporary, "w", compression=ZIP_DEFLATED) as archive:
            manifest = {
                "format": 1,
                "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "files": [name for _, name in _iter_backup_files(paths)],
            }
            archive.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
            for source, name in _iter_backup_files(paths):
                archive.write(source, name)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    return target


def restore_instance_backup(paths: RuntimePaths, source: str | Path) -> Path:
    """Restore a backup into a staging directory and atomically replace files.

    The live directory is copied to a timestamped sibling before replacement.
    A failed archive validation leaves the live instance untouched.
    """

    archive_path = Path(source).expanduser().resolve()
    if not archive_path.is_file():
        raise FileNotFoundError(archive_path)
    staging = paths.restore_dir / f"import-{int(time.time())}"
    staging.mkdir(parents=True, exist_ok=False)
    with ZipFile(archive_path) as archive:
        names = set(archive.namelist())
        if "manifest.json" not in names or "beecount.db" not in names:
            raise ValueError("backup is missing manifest.json or beecount.db")
        for name in names:
            candidate = Path(name)
            if candidate.is_absolute() or ".." in candidate.parts:
                raise ValueError(f"unsafe backup path: {name}")
        archive.extractall(staging)

    snapshot = paths.data_dir.parent / f"{paths.data_dir.name}.before-restore-{int(time.time())}"
    shutil.copytree(paths.data_dir, snapshot, dirs_exist_ok=True)
    for relative in ("beecount.db", ".jwt_secret", "attachments", "backups"):
        incoming = staging / relative
        if not incoming.exists():
            continue
        destination = paths.data_dir / relative
        if incoming.is_dir():
            destination.mkdir(parents=True, exist_ok=True)
            for item in incoming.rglob("*"):
                relative_item = item.relative_to(incoming)
                target = destination / relative_item
                if item.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(item, target)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(incoming, destination)
    return snapshot

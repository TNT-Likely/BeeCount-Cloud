#!/usr/bin/env python3
"""Create an upgrade-safe snapshot of a Local Cloud data directory.

SQLite's online backup API is used when the database exists, so the snapshot
can be taken while the sidecar is still serving requests. Attachments and
runtime secrets are copied into a temporary directory and atomically renamed
into the final snapshot location.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import tempfile
from datetime import UTC, datetime
from pathlib import Path


def _copy_sqlite(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    source_connection = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    target_connection = sqlite3.connect(target)
    try:
        source_connection.backup(target_connection)
    finally:
        target_connection.close()
        source_connection.close()


def _copy_optional(source: Path, target: Path) -> None:
    if source.is_file():
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Snapshot BeeCount Desktop Local Cloud data")
    parser.add_argument("data_dir", type=Path)
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--label", default="upgrade")
    args = parser.parse_args(argv)
    data_dir = args.data_dir.expanduser().resolve()
    if not data_dir.is_dir():
        raise FileNotFoundError(data_dir)
    snapshot_root = (args.output_dir or data_dir / "snapshots").expanduser().resolve()
    snapshot_root.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    final_dir = snapshot_root / f"{stamp}-{args.label}"
    temporary_dir = Path(tempfile.mkdtemp(prefix=f".{final_dir.name}-", dir=snapshot_root))
    try:
        database = data_dir / "beecount.db"
        if database.is_file():
            _copy_sqlite(database, temporary_dir / "beecount.db")
        for relative in ("attachments", "rclone.conf", ".jwt_secret"):
            source = data_dir / relative
            target = temporary_dir / relative
            if source.is_dir():
                shutil.copytree(source, target, dirs_exist_ok=True)
            else:
                _copy_optional(source, target)
        metadata = {
            "created_at": datetime.now(UTC).isoformat(),
            "source_data_dir": str(data_dir),
            "database_present": database.is_file(),
            "included": ["beecount.db", "attachments", "rclone.conf", ".jwt_secret"],
        }
        (temporary_dir / "snapshot.json").write_text(
            json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        os.replace(temporary_dir, final_dir)
    except Exception:
        shutil.rmtree(temporary_dir, ignore_errors=True)
        raise
    print(final_dir)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

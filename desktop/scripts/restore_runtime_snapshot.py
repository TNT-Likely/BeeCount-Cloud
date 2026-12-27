#!/usr/bin/env python3
"""Restore a Local Cloud snapshot while preserving the current data directory."""

from __future__ import annotations

import argparse
import json
import shutil
from datetime import UTC, datetime
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Restore BeeCount Desktop Local Cloud data")
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("data_dir", type=Path)
    parser.add_argument("--force", action="store_true", help="Move the current data directory aside before restore")
    args = parser.parse_args(argv)
    snapshot = args.snapshot.expanduser().resolve()
    data_dir = args.data_dir.expanduser().resolve()
    metadata_path = snapshot / "snapshot.json"
    if not metadata_path.is_file():
        raise RuntimeError(f"missing snapshot metadata: {metadata_path}")
    json.loads(metadata_path.read_text(encoding="utf-8"))
    if not (snapshot / "beecount.db").is_file():
        raise RuntimeError(f"snapshot has no SQLite database: {snapshot}")
    if data_dir.exists() and any(data_dir.iterdir()) and not args.force:
        raise RuntimeError("data directory is not empty, rerun with --force to preserve and replace it")

    recovery_dir: Path | None = None
    if data_dir.exists() and any(data_dir.iterdir()):
        recovery_dir = data_dir.with_name(
            f"{data_dir.name}-recovery-before-restore-"
            f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}"
        )
        data_dir.rename(recovery_dir)
    data_dir.mkdir(parents=True, exist_ok=True)
    for child in snapshot.iterdir():
        if child.name == "snapshot.json":
            continue
        target = data_dir / child.name
        if child.is_dir():
            shutil.copytree(child, target, dirs_exist_ok=True)
        else:
            shutil.copy2(child, target)
    result = {"data_dir": str(data_dir), "recovery_dir": str(recovery_dir) if recovery_dir else None}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

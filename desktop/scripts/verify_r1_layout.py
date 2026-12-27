#!/usr/bin/env python3
"""Verify the files required by the BeeCount Desktop R1 spike.

This check intentionally does not require Rust or a packaged Python binary. It
is useful on a developer machine before the platform-specific build toolchain
is installed and in CI as an early, readable failure.
"""

from __future__ import annotations

import argparse
import compileall
import sys
from pathlib import Path

REQUIRED_FILES = (
    Path("desktop/src-tauri/Cargo.toml"),
    Path("desktop/src-tauri/src/main.rs"),
    Path("desktop/sidecar/entrypoint.py"),
    Path("desktop/scripts/smoke_sidecar.py"),
    Path("desktop/scripts/smoke_packaged_sidecar.py"),
)


def verify_layout(repo_root: Path) -> list[str]:
    errors: list[str] = []

    for relative_path in REQUIRED_FILES:
        path = repo_root / relative_path
        if not path.is_file():
            errors.append(f"missing required R1 file: {relative_path}")

    python_roots = [repo_root / "desktop/sidecar", repo_root / "src/desktop_runtime"]
    for root in python_roots:
        if root.is_dir() and not compileall.compile_dir(
            str(root), quiet=1, force=True, maxlevels=10
        ):
            errors.append(f"Python compile check failed: {root.relative_to(repo_root)}")

    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="BeeCount-Cloud repository root",
    )
    args = parser.parse_args()

    repo_root = args.repo_root.resolve()
    errors = verify_layout(repo_root)
    if errors:
        for error in errors:
            print(f"ERROR: {error}", file=sys.stderr)
        return 1

    print("R1 layout and Python compile checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

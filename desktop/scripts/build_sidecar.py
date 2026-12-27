#!/usr/bin/env python3
"""Build the Python Cloud sidecar with PyInstaller."""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--clean", action="store_true")
    parser.add_argument("--distpath", type=Path)
    parser.add_argument("--workpath", type=Path)
    parser.add_argument(
        "--bundle-dir",
        type=Path,
        help="Copy the generated onedir output into this Desktop bundle directory",
    )
    parser.add_argument(
        "--target-name",
        help="Rename the generated executable for a Tauri target-specific externalBin",
    )
    args = parser.parse_args()

    repo = Path(__file__).resolve().parents[2]
    spec = repo / "desktop" / "sidecar" / "beecount_cloud.spec"
    command = [sys.executable, "-m", "PyInstaller", str(spec)]
    if args.clean:
        command.append("--clean")
    if args.distpath:
        command.extend(["--distpath", str(args.distpath.resolve())])
    if args.workpath:
        command.extend(["--workpath", str(args.workpath.resolve())])

    result = subprocess.run(command, cwd=repo, check=False)
    if result.returncode != 0 or not args.bundle_dir:
        return result.returncode

    dist_root = (args.distpath or repo / "desktop" / "sidecar" / "dist").resolve()
    source_dir = dist_root / "beecount-cloud-sidecar"
    if not source_dir.is_dir():
        raise FileNotFoundError(f"PyInstaller output directory does not exist: {source_dir}")
    bundle_dir = args.bundle_dir.expanduser().resolve()
    if bundle_dir.exists():
        import shutil

        shutil.rmtree(bundle_dir)
    import shutil

    shutil.copytree(source_dir, bundle_dir)
    if args.target_name:
        executable = bundle_dir / "beecount-cloud-sidecar"
        if not executable.is_file():
            raise FileNotFoundError(f"PyInstaller executable does not exist: {executable}")
        executable.rename(bundle_dir / args.target_name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

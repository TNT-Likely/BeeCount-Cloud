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

    return subprocess.run(command, cwd=repo, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Run the sidecar path checks without starting a long-lived server."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from pathlib import Path


def main() -> int:
    repo = Path(__file__).resolve().parents[2]
    entrypoint = repo / "desktop" / "sidecar" / "entrypoint.py"
    web_dir = repo / "frontend" / "apps" / "web" / "dist"

    with tempfile.TemporaryDirectory(prefix="beecount-desktop-sidecar-") as tmp:
        result = subprocess.run(
            [
                sys.executable,
                str(entrypoint),
                "--data-dir",
                tmp,
                "--web-static-dir",
                str(web_dir),
                "--check",
            ],
            cwd=repo,
            check=False,
            capture_output=True,
            text=True,
        )
        if result.returncode != 0:
            print(result.stderr, file=sys.stderr)
            return result.returncode
        payload = json.loads(result.stdout)
        data_dir = Path(payload["data_dir"])
        expected = (data_dir / "attachments", data_dir / "backups", data_dir / "restore")
        missing = [str(path) for path in expected if not path.is_dir()]
        if missing:
            print(f"missing runtime directories: {missing}", file=sys.stderr)
            return 1
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())

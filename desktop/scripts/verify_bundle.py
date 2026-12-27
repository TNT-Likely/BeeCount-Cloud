#!/usr/bin/env python3
"""Validate the minimum contents of a staged BeeCount Desktop bundle."""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify a staged Desktop bundle")
    parser.add_argument("root", type=Path)
    parser.add_argument("--require-sidecar", action="store_true")
    args = parser.parse_args(argv)
    root = args.root.expanduser().resolve()
    manifest_path = root / "bundle-manifest.json"
    if not manifest_path.is_file():
        raise RuntimeError(f"missing bundle manifest: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("product") != "BeeCount Desktop":
        raise RuntimeError("bundle manifest has an unexpected product")
    if not (root / "web").is_dir():
        raise RuntimeError("missing staged web UI")
    for filename in ("LICENSE", "THIRD-PARTY-NOTICES.md"):
        if not (root / filename).is_file():
            raise RuntimeError(f"missing legal notice: {filename}")
    sidecar_path = manifest.get("sidecar_path")
    if args.require_sidecar and not sidecar_path:
        raise RuntimeError("bundle manifest has no sidecar_path")
    if sidecar_path and not (root / sidecar_path).is_file():
        raise RuntimeError(f"sidecar executable is missing: {sidecar_path}")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

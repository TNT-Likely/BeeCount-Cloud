#!/usr/bin/env python3
"""Generate a Tauri-compatible update manifest from release assets."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate a Desktop updater manifest")
    parser.add_argument("--version", required=True)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--platform", required=True)
    parser.add_argument("--asset", action="append", type=Path, default=[])
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)

    assets = []
    for asset in args.asset:
        path = asset.expanduser().resolve()
        if not path.is_file():
            raise FileNotFoundError(path)
        assets.append(
            {
                "url": f"{args.base_url.rstrip('/')}/{path.name}",
                "signature": "",
                "sha256": sha256(path),
                "size": path.stat().st_size,
            }
        )
    if len(assets) != 1:
        raise ValueError("one updater asset is required for each platform manifest")
    manifest = {
        "version": args.version,
        "notes": "BeeCount Desktop update",
        "pub_date": None,
        "platforms": {args.platform: assets[0]},
    }
    output = args.output.expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

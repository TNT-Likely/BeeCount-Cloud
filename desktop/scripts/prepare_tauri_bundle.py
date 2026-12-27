#!/usr/bin/env python3
"""Create a Tauri config with a target-specific external sidecar binary."""

from __future__ import annotations

import argparse
import json
import os
import shutil
from pathlib import Path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prepare Tauri config for a staged Desktop bundle")
    parser.add_argument("--config", type=Path, default=Path("desktop/src-tauri/tauri.conf.json"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--sidecar", type=Path, required=True)
    parser.add_argument("--target-triple", required=True)
    parser.add_argument("--desktop-version")
    args = parser.parse_args(argv)
    config_path = args.config.expanduser().resolve()
    output_path = args.output.expanduser().resolve()
    sidecar = args.sidecar.expanduser().resolve()
    if not sidecar.is_file():
        raise FileNotFoundError(sidecar)
    config = json.loads(config_path.read_text(encoding="utf-8"))
    if args.desktop_version:
        config["version"] = args.desktop_version
    bundle = config.setdefault("bundle", {})
    target_suffix = ".exe" if os.name == "nt" or sidecar.suffix.lower() == ".exe" else ""
    target_name = f"beecount-cloud-sidecar-{args.target_triple}{target_suffix}"
    target_path = sidecar.parent / target_name
    if target_path != sidecar:
        shutil.copy2(sidecar, target_path)
    target_path.chmod(target_path.stat().st_mode | 0o111)
    # Tauri appends the target triple to each externalBin base path. The
    # complete onedir sidecar remains under resources, while this entry gives
    # the bundle a target-specific executable for the supervisor to discover.
    bundle["externalBin"] = ["../bundle/sidecar/beecount-cloud-sidecar"]
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(output_path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

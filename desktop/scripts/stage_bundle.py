#!/usr/bin/env python3
"""Stage the web UI and Python sidecar for a Tauri Desktop bundle.

The Tauri project keeps a small checked-in ``desktop/bundle`` directory so
``cargo tauri build`` remains inspectable from a source checkout. Release
builds replace that directory with the output of this script before invoking
the Tauri bundler.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
from datetime import UTC, datetime
from pathlib import Path


def _copy_tree(source: Path, target: Path) -> None:
    if not source.is_dir():
        raise FileNotFoundError(f"directory does not exist: {source}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(source, target, dirs_exist_ok=True)


def _copy_file(source: Path, target: Path) -> None:
    if not source.is_file():
        raise FileNotFoundError(f"file does not exist: {source}")
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)


def _git_revision(repo: Path) -> str | None:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=repo,
            check=True,
            capture_output=True,
            text=True,
        )
    except (OSError, subprocess.CalledProcessError):
        return None
    return result.stdout.strip() or None


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    repo = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description="Stage BeeCount Desktop bundle resources")
    parser.add_argument("--web-dist", type=Path, default=repo / "frontend/apps/web/dist")
    parser.add_argument(
        "--sidecar-dist",
        type=Path,
        help="PyInstaller onedir output directory containing beecount-cloud-sidecar",
    )
    parser.add_argument("--output", type=Path, default=repo / "desktop/bundle")
    parser.add_argument("--desktop-version", default=os.environ.get("BECOUNT_DESKTOP_VERSION", "1.0.0"))
    parser.add_argument(
        "--bundled-cloud-version",
        default=os.environ.get("BECOUNT_BUNDLED_CLOUD_VERSION", "unknown"),
    )
    parser.add_argument("--target", default=os.environ.get("BECOUNT_DESKTOP_TARGET", "source"))
    parser.add_argument("--allow-missing-sidecar", action="store_true")
    parser.add_argument("--clean", action="store_true")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    repo = Path(__file__).resolve().parents[2]
    output = args.output.expanduser().resolve()
    web_dist = args.web_dist.expanduser().resolve()
    sidecar_dist = args.sidecar_dist.expanduser().resolve() if args.sidecar_dist else None

    if args.clean and output.exists():
        for child in output.iterdir():
            if child.name in {"README.md"}:
                continue
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink()
    output.mkdir(parents=True, exist_ok=True)

    _copy_tree(web_dist, output / "web")

    sidecar_target: str | None = None
    if sidecar_dist is not None:
        if not sidecar_dist.is_dir():
            raise FileNotFoundError(f"sidecar directory does not exist: {sidecar_dist}")
        _copy_tree(sidecar_dist, output / "sidecar")
        candidates = sorted(
            path
            for path in (output / "sidecar").iterdir()
            if path.is_file() and path.name.startswith("beecount-cloud-sidecar")
        )
        if candidates:
            sidecar_target = str(candidates[0].relative_to(output))
    elif not args.allow_missing_sidecar:
        raise ValueError("--sidecar-dist is required unless --allow-missing-sidecar is set")

    for filename in ("LICENSE", "THIRD-PARTY-NOTICES.md"):
        _copy_file(repo / filename, output / filename)

    manifest = {
        "product": "BeeCount Desktop",
        "desktop_version": args.desktop_version,
        "bundled_cloud_version": args.bundled_cloud_version,
        "target": args.target,
        "api_contract": os.environ.get("BECOUNT_API_CONTRACT", "2026-12"),
        "web_ui_path": "web",
        "sidecar_path": sidecar_target,
        "source_revision": _git_revision(repo),
        "staged_at": datetime.now(UTC).isoformat(),
    }
    (output / "bundle-manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

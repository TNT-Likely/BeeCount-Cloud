#!/usr/bin/env python3
"""Exercise the R1 local Cloud lifecycle in an isolated temporary directory.

The test starts the same Python entrypoint that the future Tauri supervisor
will use. It checks migration, health, the static SPA root, the public version
endpoint, shutdown, and a second start against the same database.
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _request(url: str) -> tuple[int, bytes]:
    request = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(request, timeout=2) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def _wait_for_health(base_url: str, process: subprocess.Popen[str], timeout: float) -> None:
    deadline = time.monotonic() + timeout
    last_error = "service has not answered yet"
    while time.monotonic() < deadline:
        if process.poll() is not None:
            stderr = process.stderr.read() if process.stderr else ""
            raise RuntimeError(f"sidecar exited with {process.returncode}: {stderr[-2000:]}")
        try:
            status, body = _request(f"{base_url}/healthz")
            if status == 200 and b'"status":"ok"' in body.replace(b" ", b""):
                return
            last_error = f"health returned {status}: {body[:200]!r}"
        except OSError as error:
            last_error = str(error)
        time.sleep(0.15)
    raise TimeoutError(f"timed out waiting for sidecar health: {last_error}")


def _run_once(repo_root: Path, data_dir: Path, web_dir: Path, python: str, timeout: float) -> None:
    port = _free_port()
    command = [
        python,
        str(repo_root / "desktop/sidecar/entrypoint.py"),
        "--project-root",
        str(repo_root),
        "--data-dir",
        str(data_dir),
        "--web-static-dir",
        str(web_dir),
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
    ]
    environment = os.environ.copy()
    environment["PYTHONUNBUFFERED"] = "1"
    process = subprocess.Popen(
        command,
        cwd=repo_root,
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    base_url = f"http://127.0.0.1:{port}"
    try:
        _wait_for_health(base_url, process, timeout)

        status, body = _request(f"{base_url}/")
        if status != 200 or b"R1 smoke shell" not in body:
            raise RuntimeError(f"SPA root check failed: {status} {body[:300]!r}")

        status, body = _request(f"{base_url}/api/v1/version")
        if status != 200:
            raise RuntimeError(f"version endpoint failed: {status} {body[:300]!r}")
        payload = json.loads(body.decode("utf-8"))
        if not payload.get("version"):
            raise RuntimeError(f"version endpoint has no version: {payload!r}")
    finally:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--python", default=None, help="Python executable used for the sidecar")
    parser.add_argument("--timeout", type=float, default=30.0)
    args = parser.parse_args()

    repo_root = args.repo_root.resolve()
    python = args.python or str(repo_root / ".venv/bin/python")
    if not Path(python).is_file():
        python = sys.executable

    with tempfile.TemporaryDirectory(prefix="beecount-desktop-r1-") as temporary:
        temporary_root = Path(temporary)
        data_dir = temporary_root / "data"
        web_dir = temporary_root / "web"
        web_dir.mkdir(parents=True)
        (web_dir / "index.html").write_text(
            "<!doctype html><title>R1 smoke shell</title>R1 smoke shell",
            encoding="utf-8",
        )

        _run_once(repo_root, data_dir, web_dir, python, args.timeout)
        database = data_dir / "beecount.db"
        if not database.is_file():
            raise RuntimeError(f"migration did not create database: {database}")
        for directory in ("attachments", "backups", "restore"):
            if not (data_dir / directory).is_dir():
                raise RuntimeError(f"missing runtime directory: {data_dir / directory}")

        _run_once(repo_root, data_dir, web_dir, python, args.timeout)

    print("R1 local Cloud lifecycle smoke test passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

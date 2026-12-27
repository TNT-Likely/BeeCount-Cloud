#!/usr/bin/env python3
"""Run a packaged PyInstaller sidecar through migration and health checks."""

from __future__ import annotations

import argparse
import json
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _get(url: str) -> tuple[int, bytes]:
    with urllib.request.urlopen(url, timeout=2) as response:
        return response.status, response.read()


def _wait_for_health(base_url: str, process: subprocess.Popen[str], timeout: float) -> None:
    deadline = time.monotonic() + timeout
    last_error = "sidecar has not answered yet"
    while time.monotonic() < deadline:
        if process.poll() is not None:
            stderr = process.stderr.read() if process.stderr else ""
            raise RuntimeError(f"packaged sidecar exited with {process.returncode}: {stderr[-2000:]}")
        try:
            status, body = _get(f"{base_url}/healthz")
            if status == 200 and b'"status":"ok"' in body.replace(b" ", b""):
                return
            last_error = f"health returned {status}: {body[:200]!r}"
        except OSError as error:
            last_error = str(error)
        time.sleep(0.15)
    raise TimeoutError(f"timed out waiting for packaged sidecar health: {last_error}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--timeout", type=float, default=45.0)
    args = parser.parse_args()

    binary = args.binary.expanduser().resolve()
    if not binary.is_file():
        raise FileNotFoundError(binary)

    with tempfile.TemporaryDirectory(prefix="beecount-desktop-packaged-") as temporary:
        root = Path(temporary)
        data_dir = root / "data"
        web_dir = root / "web"
        web_dir.mkdir()
        (web_dir / "index.html").write_text(
            "<!doctype html><title>packaged sidecar</title>", encoding="utf-8"
        )
        port = _free_port()
        process = subprocess.Popen(
            [
                str(binary),
                "--data-dir",
                str(data_dir),
                "--web-static-dir",
                str(web_dir),
                "--port",
                str(port),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        base_url = f"http://127.0.0.1:{port}"
        try:
            _wait_for_health(base_url, process, args.timeout)
            status, body = _get(f"{base_url}/api/v1/version")
            if status != 200:
                raise RuntimeError(f"version endpoint returned {status}: {body[:300]!r}")
            payload = json.loads(body.decode("utf-8"))
            if not payload.get("version"):
                raise RuntimeError(f"version endpoint has no version: {payload!r}")
            if not (data_dir / "beecount.db").is_file():
                raise RuntimeError("packaged sidecar did not create SQLite database")
        finally:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)

    print("R1 packaged sidecar lifecycle smoke test passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

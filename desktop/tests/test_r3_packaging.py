from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from desktop.scripts.create_runtime_snapshot import main as snapshot_main
from desktop.scripts.generate_checksums import main as checksum_main
from desktop.scripts.restore_runtime_snapshot import main as restore_main
from desktop.scripts.stage_bundle import main as stage_main
from desktop.scripts.verify_bundle import main as verify_main


def test_stage_and_verify_bundle(tmp_path: Path) -> None:
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<html></html>", encoding="utf-8")
    sidecar = tmp_path / "sidecar"
    sidecar.mkdir()
    executable = sidecar / "beecount-cloud-sidecar"
    executable.write_text("#!/bin/sh\n", encoding="utf-8")
    output = tmp_path / "bundle"

    assert stage_main(
        [
            "--web-dist",
            str(web),
            "--sidecar-dist",
            str(sidecar),
            "--output",
            str(output),
            "--desktop-version",
            "1.2.3",
            "--bundled-cloud-version",
            "4.5.6",
        ]
    ) == 0
    assert verify_main([str(output), "--require-sidecar"]) == 0
    assert checksum_main([str(output)]) == 0
    manifest = json.loads((output / "bundle-manifest.json").read_text(encoding="utf-8"))
    assert manifest["desktop_version"] == "1.2.3"
    assert (output / "SHA256SUMS").is_file()


def test_runtime_snapshot_uses_sqlite_backup_and_copies_attachments(tmp_path: Path) -> None:
    data = tmp_path / "data"
    data.mkdir()
    database = data / "beecount.db"
    connection = sqlite3.connect(database)
    connection.execute("CREATE TABLE sample (value TEXT)")
    connection.execute("INSERT INTO sample VALUES ('ok')")
    connection.commit()
    connection.close()
    attachment = data / "attachments" / "hello.txt"
    attachment.parent.mkdir()
    attachment.write_text("attachment", encoding="utf-8")

    assert snapshot_main([str(data), "--label", "test"]) == 0
    snapshots = list((data / "snapshots").iterdir())
    assert len(snapshots) == 1
    snapshot = snapshots[0]
    restored = sqlite3.connect(snapshot / "beecount.db")
    assert restored.execute("SELECT value FROM sample").fetchone() == ("ok",)
    restored.close()
    assert (snapshot / "attachments" / "hello.txt").read_text(encoding="utf-8") == "attachment"

    restored_data = tmp_path / "restored"
    assert restore_main([str(snapshot), str(restored_data)]) == 0
    assert (restored_data / "attachments" / "hello.txt").read_text(encoding="utf-8") == "attachment"

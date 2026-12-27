from pathlib import Path

from src.desktop_runtime.instance import (
    InstanceMetadata,
    create_instance_backup,
    load_instance,
    restore_instance_backup,
    save_instance,
)
from src.desktop_runtime.runtime_paths import RuntimePaths, ensure_runtime_directories


def test_instance_metadata_is_atomic_and_round_trips(tmp_path: Path):
    metadata = InstanceMetadata(
        instance_id="local-1",
        name="本机账本",
        mode="local",
        target_url="http://127.0.0.1:1234",
        created_at="2026-12-27T00:00:00Z",
        bundled_cloud_version="1.15.0",
    )
    save_instance(tmp_path, metadata)
    assert load_instance(tmp_path) == metadata
    assert not (tmp_path / "desktop-instance.tmp").exists()


def test_backup_contains_database_attachments_and_restore_snapshot(tmp_path: Path):
    data_dir = tmp_path / "data"
    paths = RuntimePaths.resolve(data_dir=data_dir, project_root=tmp_path)
    ensure_runtime_directories(paths)
    paths.database_file.write_bytes(b"database-v1")
    (paths.attachments_dir / "invoice.txt").write_text("attachment", encoding="utf-8")
    (paths.data_dir / ".jwt_secret").write_text("secret", encoding="utf-8")

    backup = create_instance_backup(paths, tmp_path / "exports" / "instance")
    assert backup.is_file()

    paths.database_file.write_bytes(b"database-v2")
    snapshot = restore_instance_backup(paths, backup)
    assert paths.database_file.read_bytes() == b"database-v1"
    assert (paths.attachments_dir / "invoice.txt").read_text(encoding="utf-8") == "attachment"
    assert snapshot.is_dir()

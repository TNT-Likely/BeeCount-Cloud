import json
from pathlib import Path

from desktop.scripts.generate_update_manifest import main


def test_update_manifest_contains_sha256_and_asset_metadata(tmp_path: Path):
    asset = tmp_path / "BeeCount-Desktop.dmg"
    asset.write_bytes(b"installer")
    output = tmp_path / "latest.json"
    assert main(
        [
            "--version",
            "1.2.3",
            "--base-url",
            "https://downloads.example.test",
            "--platform",
            "darwin-aarch64",
            "--asset",
            str(asset),
            "--output",
            str(output),
        ]
    ) == 0
    payload = json.loads(output.read_text(encoding="utf-8"))
    assert payload["version"] == "1.2.3"
    assert payload["platforms"]["darwin-aarch64"]["url"].endswith("BeeCount-Desktop.dmg")
    assert payload["platforms"]["darwin-aarch64"]["sha256"]

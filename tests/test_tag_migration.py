"""Both independently tested 0032 schemas must upgrade without losing data."""

from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.config import Config

from alembic import command
from src.config import get_settings


@pytest.mark.parametrize("start", ["0032_reconciliation", "0032_tag_workflow"])
def test_upgrade_keeps_existing_receipts_and_pins(tmp_path, monkeypatch, start):
    root = Path(__file__).resolve().parents[1]
    url = f"sqlite:///{tmp_path / 'migration.db'}"
    monkeypatch.setattr(get_settings(), "database_url", url)
    config = Config()
    config.set_main_option("script_location", str(root / "alembic"))
    command.upgrade(config, start)
    engine = sa.create_engine(url)
    try:
        with engine.begin() as db:
            db.execute(
                sa.text(
                    "INSERT INTO users (id, email, password_hash, is_admin, is_enabled, "
                    "totp_enabled, created_at) VALUES ('u','u@example.test','test',0,1,0,CURRENT_TIMESTAMP)"
                )
            )
            if start == "0032_tag_workflow":
                db.execute(
                    sa.text("INSERT INTO tag_pins(user_id,owner_id,tag_id) VALUES ('u','u','tag')")
                )
                check = "SELECT tag_id FROM tag_pins WHERE user_id='u'"
                expected = "tag"
            else:
                db.execute(
                    sa.text(
                        "INSERT INTO reconciliation_receipts(user_id,key,digest,result,created_at) "
                        "VALUES ('u','test-key','receipt','{}',CURRENT_TIMESTAMP)"
                    )
                )
                check = "SELECT digest FROM reconciliation_receipts WHERE user_id='u'"
                expected = "receipt"
        command.upgrade(config, "head")
        with engine.connect() as db:
            assert db.scalar(sa.text(check)) == expected
            assert db.execute(
                sa.text("SELECT version_num FROM alembic_version")
            ).scalars().all() == ["0033_tags_and_reconciliation"]
            assert {"tag_pins", "reconciliation_receipts"} <= set(sa.inspect(db).get_table_names())
        command.downgrade(config, "0031_github_community")
        with engine.connect() as db:
            assert not {"tag_pins", "reconciliation_receipts"} & set(
                sa.inspect(db).get_table_names()
            )
        command.upgrade(config, "head")
    finally:
        engine.dispose()

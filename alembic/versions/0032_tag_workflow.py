"""Tag order, private pins, durable redirects and idempotent commands."""

import sqlalchemy as sa
from alembic import op

revision = "0032_tag_workflow"
down_revision = "0031_github_community"
branch_labels = None
depends_on = None


def owner(name):
    return sa.Column(
        name, sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )


def upgrade():
    op.add_column(
        "user_tag_projection",
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column("sync_operation_receipts", sa.Column("payload_hash", sa.String(64)))
    op.create_table(
        "tag_pins",
        owner("user_id"),
        owner("owner_id"),
        sa.Column("tag_id", sa.String(255), primary_key=True),
    )
    retired = op.create_table(
        "retired_tags",
        owner("owner_id"),
        sa.Column("tag_id", sa.String(255), primary_key=True),
        sa.Column("target_id", sa.String(255)),
    )
    op.create_table(
        "tag_receipts",
        owner("user_id"),
        sa.Column("operation_id", sa.String(64), primary_key=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
    )
    # A legacy rename may have omitted sortOrder. Take the last explicit value.
    changes = sa.table(
        "sync_changes",
        sa.column("user_id"),
        sa.column("entity_type"),
        sa.column("entity_sync_id"),
        sa.column("scope"),
        sa.column("action"),
        sa.column("payload_json", sa.JSON),
        sa.column("change_id"),
    )
    tags = sa.table(
        "user_tag_projection", sa.column("user_id"), sa.column("sync_id"), sa.column("sort_order")
    )
    latest = {}
    db = op.get_bind()
    rows = db.execute(
        sa.select(
            changes.c.user_id, changes.c.entity_sync_id, changes.c.action, changes.c.payload_json
        )
        .where(changes.c.entity_type == "tag", changes.c.scope == "user")
        .order_by(changes.c.change_id)
    )
    for user, key, action, body in rows:
        if action == "delete":
            latest[user, key] = None
        elif isinstance(body, dict) and type(body.get("sortOrder")) is int:
            latest[user, key] = body["sortOrder"]
        elif latest.get((user, key)) is None:
            latest[user, key] = 0
    for (user, key), order in latest.items():
        condition = sa.and_(tags.c.user_id == user, tags.c.sync_id == key)
        if order is None:
            if not db.scalar(sa.select(sa.func.count()).select_from(tags).where(condition)):
                db.execute(retired.insert().values(owner_id=user, tag_id=key))
        elif order:
            db.execute(tags.update().where(condition).values(sort_order=order))


def downgrade():
    for table in ["tag_receipts", "retired_tags", "tag_pins"]:
        op.drop_table(table)
    op.drop_column("sync_operation_receipts", "payload_hash")
    op.drop_column("user_tag_projection", "sort_order")

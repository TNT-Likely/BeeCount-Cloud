"""User-private account reconciliation, evidence reservations and operation receipts."""

from alembic import op
import sqlalchemy as sa

revision = "0032_reconciliation"
down_revision = "0031_github_community"
branch_labels = None
depends_on = None


def _owner(*, primary_key: bool = False) -> sa.Column:
    return sa.Column(
        "user_id",
        sa.String(36),
        sa.ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=primary_key,
        nullable=False,
    )


def upgrade() -> None:
    op.create_table(
        "reconciliations",
        sa.Column("id", sa.String(36), primary_key=True),
        _owner(),
        sa.Column("account_id", sa.String(255), nullable=False),
        sa.Column("month", sa.String(7), nullable=False),
        sa.Column("slot", sa.String(10)),
        sa.Column("state", sa.String(16), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", "account_id", "month", "slot", name="uq_recon_slot"),
    )
    op.create_index("ix_recon_history", "reconciliations", ["user_id", "account_id", "updated_at"])
    op.create_table(
        "reconciliation_links",
        _owner(primary_key=True),
        sa.Column("source", sa.String(64), primary_key=True),
        sa.Column(
            "report_id",
            sa.String(36),
            sa.ForeignKey("reconciliations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("primary_leg", sa.String(64)),
        sa.Column("leg", sa.String(64), nullable=False),
        sa.UniqueConstraint("user_id", "primary_leg", name="uq_recon_primary_leg"),
    )
    op.create_index("ix_recon_report_links", "reconciliation_links", ["report_id"])
    op.create_table(
        "reconciliation_receipts",
        _owner(primary_key=True),
        sa.Column("key", sa.String(96), primary_key=True),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("reconciliation_receipts")
    op.drop_table("reconciliation_links")
    op.drop_table("reconciliations")

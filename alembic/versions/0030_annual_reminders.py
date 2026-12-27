"""One annual invitation per account, shared across App and Web."""

import sqlalchemy as sa
from alembic import op

revision = "0030_annual_reminders"
down_revision = "0029_account_exclude_from_total"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "annual_reminders",
        sa.Column(
            "user_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("muted", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("shown_year", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("shown_at", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("viewed_year", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("hidden_year", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_table("annual_reminders")

"""Join the independent tag and reconciliation migrations without restamping either database."""

revision = "0033_tags_and_reconciliation"
down_revision = ("0032_reconciliation", "0032_tag_workflow")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass

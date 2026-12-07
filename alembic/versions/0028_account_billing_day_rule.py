"""user_account_projection: billing_day_rule — 信用卡账单日当天消费归属偏好

与 App 端 CreditBillingDayRule（'next_cycle' | 'current_cycle'）保持一致。
账户为 user-global 实体，未同步或未设置时为 NULL，Web 端回退默认 'next_cycle'（计入下期）。

Revision ID: 0028_account_billing_day_rule
Revises: 0027_tx_attachment_gc
Create Date: 2026-12-06
"""

import sqlalchemy as sa
from alembic import op


revision = "0028_account_billing_day_rule"
down_revision = "0027_tx_attachment_gc"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user_account_projection",
        sa.Column("billing_day_rule", sa.String(length=32), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("user_account_projection", "billing_day_rule")

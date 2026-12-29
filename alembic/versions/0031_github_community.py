"""user_profiles: github_community_json — GitHub 社区荣誉档案与展示偏好

存储用户只读 GitHub Token（敏感）、社区荣誉档案与展示偏好 JSON blob，
通过 `/profile/me` 在 App / Cloud / Web 之间双向同步。

Revision ID: 0031_github_community
Revises: 0030_annual_reminders
Create Date: 2026-12-29
"""

import sqlalchemy as sa
from alembic import op


revision = "0031_github_community"
down_revision = "0030_annual_reminders"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "user_profiles",
        sa.Column("github_community_json", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("user_profiles", "github_community_json")

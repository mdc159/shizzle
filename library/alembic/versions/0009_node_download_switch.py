"""Per-node download switch for the administrator page.

Revision ID: 0009_node_download_switch
Revises: 0008_job_dismissal
Create Date: 2026-12-23
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0009_node_download_switch"
down_revision = "0008_job_dismissal"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "nodes",
        sa.Column("download_disabled_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("nodes", "download_disabled_at")

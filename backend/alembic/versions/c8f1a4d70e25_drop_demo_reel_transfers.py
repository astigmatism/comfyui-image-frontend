"""Retire the Demo Reel transfer receipts: copying a reel image is a gallery copy.

Revision ID: c8f1a4d70e25
Revises: b5d1e8a3c092
"""

import sqlalchemy as sa
from alembic import op

revision = "c8f1a4d70e25"
down_revision = "b5d1e8a3c092"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The receipts existed because copying out of the reel's own dialog went through a
    # reel-specific endpoint of its own. A reel is now a collection the gallery reads, so a copy
    # is an ordinary gallery copy with the gallery's own retry behaviour, and a receipt nobody
    # writes would only keep remembering an act that can no longer happen.
    op.drop_table("demo_reel_transfers")


def downgrade() -> None:
    op.create_table(
        "demo_reel_transfers",
        sa.Column(
            "actor_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("key", sa.String(36), primary_key=True),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("generation_ids", sa.JSON(), nullable=False),
    )

"""Household-shared checkpoint tags and the identities each tag covers.

Tags are presentation-only curation over opaque checkpoint identities, like
LoRA groups are over LoRA identities: no executable catalog lives here. The
single revision row guards concurrent writers the way lora_grouping_revisions
guards group edits.
"""

import sqlalchemy as sa
from alembic import op

revision = "a3c7e9b1d542"
down_revision = "b6d2f8a4c917"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "checkpoint_tag_revisions",
        sa.Column("id", sa.String(16), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
    )
    op.create_table(
        "checkpoint_tags",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(24), nullable=False),
        sa.Column("name_normalized", sa.String(24), nullable=False),
        sa.UniqueConstraint("name_normalized", name="uq_checkpoint_tag_name"),
    )
    op.create_table(
        "checkpoint_tag_memberships",
        sa.Column("tag_id", sa.String(36), primary_key=True),
        sa.Column("checkpoint_identity", sa.String(68), primary_key=True),
        sa.ForeignKeyConstraint(["tag_id"], ["checkpoint_tags.id"], ondelete="CASCADE"),
    )
    # No membership means untagged; the vocabulary is exactly the tags in use.


def downgrade() -> None:
    op.drop_table("checkpoint_tag_memberships")
    op.drop_table("checkpoint_tags")
    op.drop_table("checkpoint_tag_revisions")

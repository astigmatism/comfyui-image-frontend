"""Collection review bookmark: remember which folders an owner marked as for review.

Revision ID: b6d2f8a4c917
Revises: f2a9c4d7e615
"""

import sqlalchemy as sa
from alembic import op

revision = "b6d2f8a4c917"
down_revision = "f2a9c4d7e615"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The flag belongs to the folder and to its owner alone: it is a bookmark that says
    # "come back and pick favorites here later", it is independent per folder, and it
    # disappears with the folder row. Every existing collection starts unmarked, so no
    # row is rewritten and no image is touched here.
    with op.batch_alter_table("collections") as batch:
        batch.add_column(
            sa.Column("for_review", sa.Boolean(), nullable=False, server_default=sa.false())
        )


def downgrade() -> None:
    # Every collection is back in the ordinary gallery: a downgrade has nowhere to record
    # a review bookmark, so the flag simply stops existing.
    with op.batch_alter_table("collections") as batch:
        batch.drop_column("for_review")
"""Move "generate now" from the appliance onto the collection it was asked for.

Revision ID: d9e4f6a8b315
Revises: d4e8f2a6b193
"""

import sqlalchemy as sa
from alembic import op

revision = "d9e4f6a8b315"
down_revision = "d4e8f2a6b193"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # "Generate now" was one appliance-wide flag, so pressing it on any reel only skipped the
    # quiet period and the idle worker then filled the globally-ordered queue — which could be
    # another LoRA's images. The intent it stands for is per collection: make *this* reel's
    # missing pictures now. The flag therefore moves onto the reel it was asked for.
    #
    # FALSE is every installation's current behaviour, so no row is rewritten and nothing starts
    # generating until an administrator chooses it. The flag stays durable across a restart, for
    # the reason the appliance-wide one was: a decision to generate now does not expire with the
    # process. An in-progress appliance-wide "generate now" is not carried over — its images stay,
    # and the worker waits for the quiet period again, which is what "back to automatic" did.
    with op.batch_alter_table("demo_reels") as batch:
        batch.add_column(sa.Column("on_demand", sa.Boolean(), nullable=False, server_default=sa.false()))
    with op.batch_alter_table("demo_reel_config") as batch:
        batch.drop_column("generate_now")


def downgrade() -> None:
    # Forgetting the per-collection flag returns every reel to the appliance-wide one. An
    # installation that had asked for one collection to be made at once simply waits for its quiet
    # period again; the images it already made are untouched either way.
    with op.batch_alter_table("demo_reel_config") as batch:
        batch.add_column(
            sa.Column("generate_now", sa.Boolean(), nullable=False, server_default=sa.false())
        )
    with op.batch_alter_table("demo_reels") as batch:
        batch.drop_column("on_demand")
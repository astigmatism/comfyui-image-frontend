"""An administrator can start Demo Reel generation immediately, without the quiet period.

Revision ID: d4e8f2a6b193
Revises: a3c7e9b1d542
"""

import sqlalchemy as sa
from alembic import op

revision = "d4e8f2a6b193"
down_revision = "a3c7e9b1d542"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Until this column exists the only way to make Demo Reel images is to wait out five quiet
    # minutes across every account. The flag belongs to the shared configuration for the same
    # reason the pause switch does: the idle worker is one appliance-wide switch, not a per-LoRA
    # one, and "generate now" governs the whole worker at once. FALSE is every installation's
    # current behaviour, so no row is rewritten and nothing starts generating until an
    # administrator chooses it. The flag is durable: a restart keeps it, because a decision to
    # generate now is not a decision that expires with the process.
    with op.batch_alter_table("demo_reel_config") as batch:
        batch.add_column(
            sa.Column("generate_now", sa.Boolean(), nullable=False, server_default=sa.false())
        )


def downgrade() -> None:
    # Forgetting the flag returns every installation to waiting out the quiet period, which is
    # what it did before this column existed. An in-progress "generate now" is not undone by the
    # downgrade itself: its images stay, and the worker simply waits for the timer again.
    with op.batch_alter_table("demo_reel_config") as batch:
        batch.drop_column("generate_now")

"""Give every Demo Reel entry the display order its reel already produces in.

Revision ID: f2a9c4d7e615
Revises: c8f1a4d70e25
"""

import json

import sqlalchemy as sa
from alembic import op

revision = "f2a9c4d7e615"
down_revision = "c8f1a4d70e25"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # A reel's wall is read in one fixed order - prompt slot first, then the reel's checkpoint
    # order - and never in acceptance order, so adding, removing, or re-ranking a checkpoint
    # re-sequences the wall by rank position rather than putting new images at the top. The
    # idle reconciliation rewrites this column on every pass it runs, so the backfill below only
    # has to be slot-major and deterministic; the first reconciliation replaces any placeholder
    # checkpoint order with the rating account's real A/B order.
    with op.batch_alter_table("demo_reel_entries") as batch:
        batch.add_column(sa.Column("display_order", sa.Integer(), nullable=True))
    connection = op.get_bind()
    row = connection.execute(sa.text("SELECT slots FROM demo_reel_config WHERE id = 1")).first()
    slot_positions: dict[str, int] = {}
    if row is not None and row[0]:
        slots = row[0] if isinstance(row[0], list) else json.loads(row[0])
        slot_positions = {
            str(slot.get("id")): position for position, slot in enumerate(slots)
        }
    entries = connection.execute(
        sa.text("SELECT id, reel_id, slot_id, checkpoint_id FROM demo_reel_entries")
    ).all()
    ranked: dict[str, list[tuple[int, str, str]]] = {}
    for entry in entries:
        ranked.setdefault(entry.reel_id, []).append(
            (slot_positions.get(entry.slot_id, len(slot_positions)), entry.checkpoint_id, entry.id)
        )
    updates = []
    for reel_id, members in ranked.items():
        members.sort(key=lambda member: member[:2])
        for position, (_slot_rank, _checkpoint_id, entry_id) in enumerate(members):
            updates.append({"order": position, "id": entry_id})
    while updates:
        connection.execute(
            sa.text("UPDATE demo_reel_entries SET display_order = :order WHERE id = :id"),
            updates[:500],
        )
        updates = updates[500:]


def downgrade() -> None:
    # A downgrade forgets the order: the reel's wall returns to the gallery's acceptance order
    # and the next reconciliation simply stops maintaining a column that no longer exists.
    with op.batch_alter_table("demo_reel_entries") as batch:
        batch.drop_column("display_order")

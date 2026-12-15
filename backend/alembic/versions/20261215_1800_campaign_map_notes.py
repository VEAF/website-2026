"""tactical notes of a server's live map, and a side for the zones drawn there

Revision ID: 7c2e9a4f6b18
Revises: 5b8d3f1a7e24
Create Date: 2026-12-15 18:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "7c2e9a4f6b18"
down_revision: Union[str, None] = "5b8d3f1a7e24"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "campaign_map_note",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("campaign_key", sa.String(length=255), nullable=False),
        sa.Column("theatre", sa.String(length=64), nullable=False),
        sa.Column("side", sa.String(length=8), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("lat", sa.Float(), nullable=False),
        sa.Column("lon", sa.Float(), nullable=False),
        sa.Column("text", sa.String(length=200), nullable=False),
        sa.Column("author_nickname", sa.String(length=255), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_campaign_map_note_campaign_key", "campaign_map_note", ["campaign_key"])
    op.add_column("campaign_zone", sa.Column("side", sa.String(length=8), nullable=True))
    # a server map showed the blue side only until now
    op.execute("UPDATE campaign_zone SET side = 'blue' WHERE campaign_key LIKE 'server:%'")


def downgrade() -> None:
    op.drop_column("campaign_zone", "side")
    op.drop_index("ix_campaign_map_note_campaign_key", table_name="campaign_map_note")
    op.drop_table("campaign_map_note")

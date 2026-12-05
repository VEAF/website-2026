"""discord role mapping

Revision ID: 5a9d1c4e8b27
Revises: 3e8b5d2c7a41
Create Date: 2026-12-05 15:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '5a9d1c4e8b27'
down_revision: Union[str, None] = '3e8b5d2c7a41'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'discord_role_mapping',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('discord_role_id', sa.String(length=32), nullable=False),
        sa.Column('label', sa.String(length=100), nullable=False),
        sa.Column('role', sa.String(length=64), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('discord_role_id'),
    )


def downgrade() -> None:
    op.drop_table('discord_role_mapping')

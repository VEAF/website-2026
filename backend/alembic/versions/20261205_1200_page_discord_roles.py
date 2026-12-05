"""page discord roles

Revision ID: 3e8b5d2c7a41
Revises: 7c2f4a9e1b3d
Create Date: 2026-12-05 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '3e8b5d2c7a41'
down_revision: Union[str, None] = '7c2f4a9e1b3d'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('page', sa.Column('discord_roles', sa.JSON(), server_default='[]', nullable=False))


def downgrade() -> None:
    op.drop_column('page', 'discord_roles')

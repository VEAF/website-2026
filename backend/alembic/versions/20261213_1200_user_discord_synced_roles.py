"""user: the roles the Discord role sync gave (discord_synced_roles)

Revision ID: 8e1f4a7c2d90
Revises: 6c2e9a4d1b53
Create Date: 2026-12-13 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = '8e1f4a7c2d90'
down_revision: Union[str, None] = '6c2e9a4d1b53'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Empty for everyone: the first sync records what it gives from then on
    op.add_column('user', sa.Column('discord_synced_roles', sa.String(length=255), nullable=False, server_default=''))


def downgrade() -> None:
    op.drop_column('user', 'discord_synced_roles')

"""discord role mapping: unique on the (discord role, role) pair

Revision ID: 6c2e9a4d1b53
Revises: 3d7b9e2c4f81
Create Date: 2026-12-12 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = '6c2e9a4d1b53'
down_revision: Union[str, None] = '3d7b9e2c4f81'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# PostgreSQL names the inline UniqueConstraint of the first migration <table>_<column>_key
OLD_NAME = 'discord_role_mapping_discord_role_id_key'
NEW_NAME = 'uq_discord_role_mapping_role_pair'


def upgrade() -> None:
    op.drop_constraint(OLD_NAME, 'discord_role_mapping', type_='unique')
    op.create_unique_constraint(NEW_NAME, 'discord_role_mapping', ['discord_role_id', 'role'])


def downgrade() -> None:
    # Rows sharing a Discord role cannot satisfy the old constraint: keep the oldest one
    op.execute(
        "DELETE FROM discord_role_mapping WHERE id NOT IN "
        "(SELECT MIN(id) FROM discord_role_mapping GROUP BY discord_role_id)"
    )
    op.drop_constraint(NEW_NAME, 'discord_role_mapping', type_='unique')
    op.create_unique_constraint(OLD_NAME, 'discord_role_mapping', ['discord_role_id'])

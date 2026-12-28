"""user: the version its tokens carry (token_version)

Revision ID: 3b7d9e2f6a14
Revises: 5e8b3c1d7a92
Create Date: 2026-12-28 14:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = '3b7d9e2f6a14'
down_revision: Union[str, None] = '5e8b3c1d7a92'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 0 for everyone: the tokens already issued, which carry no version, stay valid
    op.add_column('user', sa.Column('token_version', sa.Integer(), nullable=False, server_default='0'))


def downgrade() -> None:
    op.drop_column('user', 'token_version')

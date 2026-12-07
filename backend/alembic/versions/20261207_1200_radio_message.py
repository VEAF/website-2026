"""radio message log

Revision ID: 8f3c2a7d5e19
Revises: 5a9d1c4e8b27
Create Date: 2026-12-07 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '8f3c2a7d5e19'
down_revision: Union[str, None] = '5a9d1c4e8b27'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'radio_message',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=True),
        sa.Column('author_nickname', sa.String(length=255), nullable=False),
        sa.Column('server_name', sa.String(length=255), nullable=False),
        sa.Column('srs_port', sa.Integer(), nullable=False),
        sa.Column('frequencies', sa.String(length=255), nullable=False),
        sa.Column('coalition', sa.Integer(), nullable=False),
        sa.Column('text', sa.Text(), nullable=False),
        sa.Column('voice', sa.String(length=64), nullable=True),
        sa.Column('status_code', sa.Integer(), nullable=True),
        sa.Column('gateway_id', sa.String(length=64), nullable=True),
        sa.Column('error', sa.String(length=255), nullable=True),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_radio_message_created_at', 'radio_message', ['created_at'])


def downgrade() -> None:
    op.drop_index('ix_radio_message_created_at', table_name='radio_message')
    op.drop_table('radio_message')

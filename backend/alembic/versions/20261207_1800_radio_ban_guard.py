"""radio bans, guard flag on radio messages

Revision ID: 3d7b9e2c4f81
Revises: 8f3c2a7d5e19
Create Date: 2026-12-07 18:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '3d7b9e2c4f81'
down_revision: Union[str, None] = '8f3c2a7d5e19'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'radio_message',
        sa.Column('on_guard', sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_table(
        'radio_ban',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('reason', sa.Text(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('created_by_id', sa.Integer(), nullable=True),
        sa.Column('created_by_nickname', sa.String(length=255), nullable=False),
        sa.Column('ends_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('lifted_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('lifted_by_nickname', sa.String(length=255), nullable=True),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['created_by_id'], ['user.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_radio_ban_user_id', 'radio_ban', ['user_id'])


def downgrade() -> None:
    op.drop_index('ix_radio_ban_user_id', table_name='radio_ban')
    op.drop_table('radio_ban')
    op.drop_column('radio_message', 'on_guard')

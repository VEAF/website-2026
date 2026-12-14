"""campaign control: VEAF flights list, campaign zones, contact cards and their private notes

Revision ID: 5b8d3f1a7e24
Revises: 8e1f4a7c2d90
Create Date: 2026-12-14 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = '5b8d3f1a7e24'
down_revision: Union[str, None] = '8e1f4a7c2d90'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'veaf_flight',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('name', sa.String(length=64), nullable=False),
        sa.Column('position', sa.Integer(), server_default='0', nullable=False),
        sa.Column('aircraft_types', sa.JSON(), server_default='[]', nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('name'),
    )
    op.create_table(
        'campaign_zone',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('campaign_key', sa.String(length=255), nullable=False),
        sa.Column('name', sa.String(length=64), nullable=False),
        sa.Column('shape', sa.String(length=16), nullable=False),
        sa.Column('geometry', sa.JSON(), nullable=False),
        sa.Column('created_by_nickname', sa.String(length=255), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_campaign_zone_campaign_key', 'campaign_zone', ['campaign_key'])
    op.create_table(
        'campaign_contact_card',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('campaign_key', sa.String(length=255), nullable=False),
        sa.Column('started', sa.Integer(), nullable=False),
        sa.Column('player_name', sa.String(length=255), nullable=False),
        sa.Column('spawned_at', sa.Integer(), nullable=False),
        sa.Column('callsign', sa.String(length=64), nullable=True),
        sa.Column('mission', sa.String(length=64), nullable=True),
        sa.Column('zone', sa.String(length=64), nullable=True),
        sa.Column('report_distance', sa.Integer(), nullable=True),
        sa.Column('coord_format', sa.String(length=8), nullable=True),
        sa.Column('show_circle', sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column('superseded', sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column('updated_by_nickname', sa.String(length=255), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('campaign_key', 'started', 'player_name', 'spawned_at'),
    )
    op.create_index('ix_campaign_contact_card_campaign_key', 'campaign_contact_card', ['campaign_key'])
    op.create_table(
        'campaign_contact_note',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('card_id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('text', sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(['card_id'], ['campaign_contact_card.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['user_id'], ['user.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('card_id', 'user_id'),
    )
    op.create_index('ix_campaign_contact_note_card_id', 'campaign_contact_note', ['card_id'])


def downgrade() -> None:
    op.drop_index('ix_campaign_contact_note_card_id', table_name='campaign_contact_note')
    op.drop_table('campaign_contact_note')
    op.drop_index('ix_campaign_contact_card_campaign_key', table_name='campaign_contact_card')
    op.drop_table('campaign_contact_card')
    op.drop_index('ix_campaign_zone_campaign_key', table_name='campaign_zone')
    op.drop_table('campaign_zone')
    op.drop_table('veaf_flight')

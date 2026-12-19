"""the SITAC's recordings: the per-server setting and switch, the index, the schedules, the log
(VMCT FEAT-SITAC-FLIGHT-RECORDING 02)

Revision ID: 9a4c2e7f1b35
Revises: 3d7f1b9e5c40
Create Date: 2026-12-19 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "9a4c2e7f1b35"
down_revision: Union[str, None] = "3d7f1b9e5c40"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("server") as batch:
        batch.add_column(sa.Column("sitac_recording", sa.Boolean(), nullable=False, server_default=sa.false()))
        batch.add_column(sa.Column("sitac_recording_off", sa.Boolean(), nullable=False, server_default=sa.false()))
        batch.add_column(sa.Column("sitac_schedule_skip_until", sa.DateTime(timezone=True), nullable=True))

    op.create_table(
        "sitac_recording_schedule",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("server_id", sa.Integer(), nullable=False),
        sa.Column("days", sa.JSON(), nullable=False),
        sa.Column("start_minute", sa.Integer(), nullable=False),
        sa.Column("end_minute", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=64), nullable=True),
        sa.Column("created_by_nickname", sa.String(length=255), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["server_id"], ["server.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_sitac_recording_schedule_server_id", "sitac_recording_schedule", ["server_id"])

    op.create_table(
        "sitac_recording",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("folder", sa.String(length=64), nullable=False),
        sa.Column("server_id", sa.Integer(), nullable=True),
        sa.Column("server_name", sa.String(length=255), nullable=False),
        sa.Column("origin", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("format_version", sa.Integer(), nullable=False),
        sa.Column("mission", sa.String(length=255), nullable=True),
        sa.Column("theatre", sa.String(length=64), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("user_nickname", sa.String(length=255), nullable=True),
        sa.Column("schedule_id", sa.Integer(), nullable=True),
        sa.Column("starter_ucid", sa.String(length=64), nullable=True),
        sa.Column("starter_seen_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stop_reason", sa.String(length=16), nullable=True),
        sa.Column("ucids", sa.JSON(), server_default="[]", nullable=False),
        sa.Column("stats", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), server_default="0", nullable=False),
        sa.Column("radio_status", sa.String(length=16), nullable=True),
        sa.Column("radio_note", sa.String(length=255), nullable=True),
        sa.Column("keep", sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["server_id"], ["server.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["schedule_id"], ["sitac_recording_schedule.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("folder"),
    )
    op.create_index("ix_sitac_recording_server_id", "sitac_recording", ["server_id"])
    op.create_index("ix_sitac_recording_status", "sitac_recording", ["status"])

    op.create_table(
        "sitac_recording_log",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("server_id", sa.Integer(), nullable=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("user_nickname", sa.String(length=255), nullable=True),
        sa.Column("action", sa.String(length=32), nullable=False),
        sa.Column("detail", sa.String(length=255), nullable=True),
        sa.Column("duration_s", sa.Float(), nullable=True),
        sa.ForeignKeyConstraint(["server_id"], ["server.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["user_id"], ["user.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_sitac_recording_log_server_id", "sitac_recording_log", ["server_id"])


def downgrade() -> None:
    op.drop_index("ix_sitac_recording_log_server_id", table_name="sitac_recording_log")
    op.drop_table("sitac_recording_log")
    op.drop_index("ix_sitac_recording_status", table_name="sitac_recording")
    op.drop_index("ix_sitac_recording_server_id", table_name="sitac_recording")
    op.drop_table("sitac_recording")
    op.drop_index("ix_sitac_recording_schedule_server_id", table_name="sitac_recording_schedule")
    op.drop_table("sitac_recording_schedule")
    with op.batch_alter_table("server") as batch:
        batch.drop_column("sitac_schedule_skip_until")
        batch.drop_column("sitac_recording_off")
        batch.drop_column("sitac_recording")

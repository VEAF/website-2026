"""missions sent from the site: the servers that take them, and who sent what

Revision ID: 3b8e5d1c9f72
Revises: 7d3f9e2b6c14
Create Date: 2027-01-01 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "3b8e5d1c9f72"
down_revision: Union[str, None] = "7d3f9e2b6c14"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("server") as batch:
        batch.add_column(sa.Column("mission_upload", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table(
        "mission_upload",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("server_id", sa.Integer(), sa.ForeignKey("server.id", ondelete="SET NULL"), nullable=True),
        sa.Column("server_name", sa.String(64), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("user.id", ondelete="SET NULL"), nullable=True),
        sa.Column("user_nickname", sa.String(255), nullable=False),
        sa.Column("path", sa.String(512), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("confirmed", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.create_index("ix_mission_upload_server_id", "mission_upload", ["server_id"])


def downgrade() -> None:
    op.drop_table("mission_upload")
    with op.batch_alter_table("server") as batch:
        batch.drop_column("mission_upload")

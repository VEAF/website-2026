"""the « Serveur de campagne » flag goes: the mission says itself that it is a campaign (#356)

Revision ID: 7d3f9e2b6c14
Revises: 5e2c7b9a1d48
Create Date: 2026-12-30 22:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "7d3f9e2b6c14"
down_revision: Union[str, None] = "5e2c7b9a1d48"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("server") as batch:
        batch.drop_column("campaign_server")


def downgrade() -> None:
    # the boxes ticked are gone: every server comes back unticked
    with op.batch_alter_table("server") as batch:
        batch.add_column(sa.Column("campaign_server", sa.Boolean(), nullable=False, server_default=sa.false()))

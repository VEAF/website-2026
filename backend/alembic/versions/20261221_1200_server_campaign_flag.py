"""a server's « Serveur de campagne » flag replaces its old Foothold SITAC link (#355)

The old Foothold SITAC was stopped on 2026-12-21; its link only served as the mark of a campaign server on the
Servers page. A server that had a link becomes a campaign server.

Revision ID: 5e8b3c1d7a92
Revises: 9a4c2e7f1b35
Create Date: 2026-12-21 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "5e8b3c1d7a92"
down_revision: Union[str, None] = "9a4c2e7f1b35"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("server") as batch:
        batch.add_column(sa.Column("campaign_server", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.execute("UPDATE server SET campaign_server = true WHERE sitac_url IS NOT NULL AND TRIM(sitac_url) <> ''")
    with op.batch_alter_table("server") as batch:
        batch.drop_column("sitac_url")


def downgrade() -> None:
    # the links themselves are gone: the column comes back empty
    with op.batch_alter_table("server") as batch:
        batch.add_column(sa.Column("sitac_url", sa.String(length=255), nullable=True))
        batch.drop_column("campaign_server")

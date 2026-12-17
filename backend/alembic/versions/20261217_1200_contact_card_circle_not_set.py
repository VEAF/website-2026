"""the circle of a contact card can be « not set », apart from « off »

Revision ID: 3d7f1b9e5c40
Revises: 7c2e9a4f6b18
Create Date: 2026-12-17 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op


# revision identifiers, used by Alembic.
revision: str = "3d7f1b9e5c40"
down_revision: Union[str, None] = "7c2e9a4f6b18"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # batch: plain ALTERs on PostgreSQL, a table rebuilt on the tests' SQLite
    with op.batch_alter_table("campaign_contact_card") as batch:
        batch.alter_column("show_circle", existing_type=sa.Boolean(), nullable=True, server_default=None)
    # every save wrote the box as it stood: an « off » was nobody's choice
    op.execute("UPDATE campaign_contact_card SET show_circle = NULL WHERE show_circle = false")


def downgrade() -> None:
    op.execute("UPDATE campaign_contact_card SET show_circle = false WHERE show_circle IS NULL")
    with op.batch_alter_table("campaign_contact_card") as batch:
        batch.alter_column("show_circle", existing_type=sa.Boolean(), nullable=False, server_default=sa.false())

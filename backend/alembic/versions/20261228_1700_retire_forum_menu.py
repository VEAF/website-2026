"""menu: the link to the VEAF forum is no longer shown

VEAF no longer uses its forum. The menu lives in the database, so the item is disabled here; it stays listed, unticked,
in Administration > Menu.

Revision ID: 8c1f4a6d2e95
Revises: 3b7d9e2f6a14
Create Date: 2026-12-28 17:00:00.000000

"""

from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "8c1f4a6d2e95"
down_revision: Union[str, None] = "3b7d9e2f6a14"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 2 = MenuItem.TYPE_LINK. Only the forum's home page: a link to one of its topics is left as it is
    op.execute(
        "UPDATE menu_item SET enabled = false WHERE type = 2 AND link IN ("
        "'https://community.veaf.org', 'https://community.veaf.org/', "
        "'http://community.veaf.org', 'http://community.veaf.org/')"
    )


def downgrade() -> None:
    # Nothing to undo: an item disabled above cannot be told from one an admin had disabled before
    pass

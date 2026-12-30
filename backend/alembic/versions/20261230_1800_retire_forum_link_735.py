"""pages: the page of the 735th no longer sends to the VEAF forum

VEAF no longer uses its forum. The page lives in the database, so its one sentence that links to a topic is replaced here
by a link to the Discord; a page whose sentence was changed since is left as it is.

Revision ID: 5e2c7b9a1d48
Revises: 8c1f4a6d2e95
Create Date: 2026-12-30 18:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op


# revision identifiers, used by Alembic.
revision: str = "5e2c7b9a1d48"
down_revision: Union[str, None] = "8c1f4a6d2e95"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

FORUM = (
    "Pour lire les règles liées à l’utilisation du serveur, veuillez vous référer à [cet article]"
    "(https://community.veaf.org/topic/16/documentation-et-r%C3%A9glement-du-serveur-public)."
)
DISCORD = "Pour toute question sur les règles du serveur, demandez sur le [Discord VEAF](https://www.veaf.org/discord)."

page_block = sa.table("page_block", sa.column("content", sa.Text))


def _replace(old: str, new: str) -> None:
    op.execute(
        page_block.update()
        .where(page_block.c.content.contains(old, autoescape=True))
        .values(content=sa.func.replace(page_block.c.content, old, new))
    )


def upgrade() -> None:
    _replace(FORUM, DISCORD)


def downgrade() -> None:
    _replace(DISCORD, FORUM)

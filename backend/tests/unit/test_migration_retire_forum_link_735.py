"""The migration that takes the link to the VEAF forum out of the page of the 735th."""

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.models.content import PageBlock

FILE = Path(__file__).parents[2] / "alembic" / "versions" / "20261230_1800_retire_forum_link_735.py"


@pytest.fixture
def migration():
    spec = importlib.util.spec_from_file_location("retire_forum_link_735", FILE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def connection():
    engine = sa.create_engine("sqlite://")
    PageBlock.__table__.create(engine)
    with engine.connect() as conn:
        yield conn
    engine.dispose()


def test_only_the_sentence_that_links_to_the_forum_changes(migration, connection):
    # GIVEN the sentence as the site serves it, between two others, and a page without it
    before = (
        "à condition de respecter les règles.\r\n\r\nPour lire les règles liées à l’utilisation du serveur, veuillez vous "
        "référer à [cet article](https://community.veaf.org/topic/16/documentation-et-r%C3%A9glement-du-serveur-public)."
        "\r\n\r\nUn [site de référence dynamique](http://dcs.veaf.org:2727/)"
    )
    other = "Une autre page, 100% sans lien."
    connection.execute(
        sa.insert(PageBlock.__table__),
        [{"type": 1, "content": c, "number": i, "enabled": True, "page_id": 1} for i, c in enumerate([before, other])],
    )

    def contents() -> list[str]:
        return list(connection.execute(sa.select(PageBlock.content).order_by(PageBlock.number)).scalars())

    # WHEN
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()

    # THEN
    assert contents() == [
        "à condition de respecter les règles.\r\n\r\nPour toute question sur les règles du serveur, demandez sur le "
        "[Discord VEAF](https://www.veaf.org/discord).\r\n\r\nUn [site de référence dynamique](http://dcs.veaf.org:2727/)",
        other,
    ]

    # WHEN
    with Operations.context(MigrationContext.configure(connection)):
        migration.downgrade()

    # THEN
    assert contents() == [before, other]

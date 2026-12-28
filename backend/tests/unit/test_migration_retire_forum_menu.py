"""The migration that hides the link to the VEAF forum from the menu."""

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from app.models.content import MenuItem

FILE = Path(__file__).parents[2] / "alembic" / "versions" / "20261228_1700_retire_forum_menu.py"


@pytest.fixture
def migration():
    spec = importlib.util.spec_from_file_location("retire_forum_menu", FILE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def connection():
    engine = sa.create_engine("sqlite://")
    MenuItem.__table__.create(engine)
    with engine.connect() as conn:
        yield conn
    engine.dispose()


def test_only_the_link_to_the_forum_is_disabled(migration, connection):
    # GIVEN
    links = {
        "Forum": "https://community.veaf.org/",
        "Forum http": "http://community.veaf.org",
        "Topic": "https://community.veaf.org/topic/21/nous-rejoindre",
        "Académie": "https://academy.veaf.org/",
    }
    connection.execute(
        sa.insert(MenuItem.__table__),
        [{"label": label, "type": MenuItem.TYPE_LINK, "enabled": True, "link": link} for label, link in links.items()],
    )

    # WHEN
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()

    # THEN
    enabled = connection.execute(sa.select(MenuItem.label).where(MenuItem.enabled.is_(True))).scalars().all()
    assert sorted(enabled) == ["Académie", "Topic"]

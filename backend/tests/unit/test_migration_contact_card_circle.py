"""The migration that lets a contact card's circle be « not set » (VMCT FEAT-SITAC-CARD-COMMON-SETTINGS)."""

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

FILE = Path(__file__).parents[2] / "alembic" / "versions" / "20261217_1200_contact_card_circle_not_set.py"


@pytest.fixture
def migration():
    spec = importlib.util.spec_from_file_location("contact_card_circle_not_set", FILE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def connection():
    """A database as the previous revision left the column, one card with its circle and one without."""
    engine = sa.create_engine("sqlite://")
    with engine.connect() as conn:
        conn.execute(
            sa.text(
                "CREATE TABLE campaign_contact_card (id INTEGER PRIMARY KEY, report_distance INTEGER, "
                "show_circle BOOLEAN DEFAULT 0 NOT NULL)"
            )
        )
        conn.execute(sa.text("INSERT INTO campaign_contact_card VALUES (1, 20, 0), (2, 40, 1)"))
        yield conn
    engine.dispose()


def _rows(conn) -> list[tuple]:
    query = "SELECT id, report_distance, show_circle FROM campaign_contact_card ORDER BY id"
    return [tuple(row) for row in conn.execute(sa.text(query))]


def test_a_circle_off_becomes_not_set_and_the_rest_stays(migration, connection):
    # WHEN
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()

    # THEN, and a new card has no circle set
    assert _rows(connection) == [(1, 20, None), (2, 40, 1)]
    connection.execute(sa.text("INSERT INTO campaign_contact_card (id) VALUES (3)"))
    assert _rows(connection)[2] == (3, None, None)


def test_the_downgrade_puts_not_set_back_to_off(migration, connection):
    # GIVEN
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()

        # WHEN
        migration.downgrade()

    # THEN
    assert _rows(connection) == [(1, 20, 0), (2, 40, 1)]
    with pytest.raises(sa.exc.IntegrityError):
        connection.execute(sa.text("INSERT INTO campaign_contact_card (id, show_circle) VALUES (3, NULL)"))

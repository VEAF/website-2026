"""The migration that replaces a server's old Foothold SITAC link by the « Serveur de campagne » flag (#355)."""

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

FILE = Path(__file__).parents[2] / "alembic" / "versions" / "20261221_1200_server_campaign_flag.py"


@pytest.fixture
def migration():
    spec = importlib.util.spec_from_file_location("server_campaign_flag", FILE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def connection():
    """The server table as the previous revision left it: a link, a blank link, no link."""
    engine = sa.create_engine("sqlite://")
    with engine.connect() as conn:
        conn.execute(
            sa.text("CREATE TABLE server (id INTEGER PRIMARY KEY, code VARCHAR(64) NOT NULL, sitac_url VARCHAR(255))")
        )
        conn.execute(
            sa.text(
                "INSERT INTO server VALUES (1, 'private', 'http://dcs.example.org:8080'), (2, 'blank', '  '), (3, 'ot', NULL)"
            )
        )
        yield conn
    engine.dispose()


def _columns(conn) -> set[str]:
    return {column["name"] for column in sa.inspect(conn).get_columns("server")}


def test_a_server_with_a_link_becomes_a_campaign_server_and_the_link_goes(migration, connection):
    # WHEN
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()

    # THEN
    rows = [tuple(row) for row in connection.execute(sa.text("SELECT id, campaign_server FROM server ORDER BY id"))]
    assert rows == [(1, 1), (2, 0), (3, 0)]
    assert "sitac_url" not in _columns(connection)
    connection.execute(sa.text("INSERT INTO server (id, code) VALUES (4, 'new')"))
    assert connection.execute(sa.text("SELECT campaign_server FROM server WHERE id = 4")).scalar() == 0


def test_the_downgrade_brings_back_an_empty_link_column(migration, connection):
    # GIVEN
    with Operations.context(MigrationContext.configure(connection)):
        migration.upgrade()

        # WHEN
        migration.downgrade()

    # THEN, the old links are gone for good: the flag cannot tell them
    assert "campaign_server" not in _columns(connection)
    assert connection.execute(sa.text("SELECT COUNT(*) FROM server WHERE sitac_url IS NOT NULL")).scalar() == 0

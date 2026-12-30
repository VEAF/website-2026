"""The migration that drops the « Serveur de campagne » flag: the mission says it itself (#356)."""

import importlib.util
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

FILE = Path(__file__).parents[2] / "alembic" / "versions" / "20261230_2200_drop_server_campaign_flag.py"


@pytest.fixture
def migration():
    spec = importlib.util.spec_from_file_location("drop_server_campaign_flag", FILE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_flag_goes_and_the_downgrade_brings_it_back_unticked(migration):
    engine = sa.create_engine("sqlite://")
    with engine.connect() as conn:
        # GIVEN a server ticked by hand
        conn.execute(
            sa.text("CREATE TABLE server (id INTEGER PRIMARY KEY, code VARCHAR(64), campaign_server BOOLEAN NOT NULL)")
        )
        conn.execute(sa.text("INSERT INTO server VALUES (1, 'campagne', 1)"))

        with Operations.context(MigrationContext.configure(conn)):
            # WHEN
            migration.upgrade()

            # THEN
            assert {c["name"] for c in sa.inspect(conn).get_columns("server")} == {"id", "code"}

            migration.downgrade()

        assert conn.execute(sa.text("SELECT id, code, campaign_server FROM server")).one() == (1, "campagne", 0)
    engine.dispose()

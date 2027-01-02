"""Integration tests of the Mission Maker matrix and its CSV."""

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.factories import UserFactory


@pytest.mark.asyncio
async def test_the_matrix_leaves_closed_accounts_out(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    db_session.add_all([UserFactory.build(nickname="Flying"), UserFactory.build(nickname="Closed", disabled=True)])
    await db_session.commit()

    # WHEN
    matrix = (await client.get("/api/mission-maker/matrix")).json()["matrix"]
    csv = (await client.post("/api/mission-maker/export")).text

    # THEN
    assert [row["nickname"] for row in matrix] == ["Flying"]
    assert "Flying" in csv and "Closed" not in csv


@pytest.mark.asyncio
@pytest.mark.parametrize("name", ["=1+1", "+1", "-1", "@SUM(A1)"])
async def test_the_csv_gives_a_name_as_text(client: AsyncClient, db_session: AsyncSession, name: str):
    # GIVEN a name a spreadsheet would read as a formula
    db_session.add(UserFactory.build(nickname=name))
    await db_session.commit()

    # WHEN
    lines = (await client.post("/api/mission-maker/export")).text.splitlines()

    # THEN
    assert lines[1].startswith(f"'{name}")

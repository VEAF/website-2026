"""Integration tests for the public list of the modules (aircraft, maps...)."""

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.module import Module
from tests.factories import FileFactory, ModuleFactory, ModuleRoleFactory, ModuleSystemFactory


@pytest.mark.asyncio
async def test_modules_with_their_roles_systems_and_images(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    image, header = FileFactory.build(), FileFactory.build()
    second, first = ModuleRoleFactory.build(position=2), ModuleRoleFactory.build(position=1)
    system = ModuleSystemFactory.build()
    aircraft = ModuleFactory.build(name="B", period=Module.PERIOD_MODERN, roles=[second, first], systems=[system])
    aircraft.image, aircraft.image_header = image, header
    theatre = ModuleFactory.build(name="A", type=Module.TYPE_MAP)
    db_session.add_all([aircraft, theatre])
    await db_session.commit()
    db_session.expire(aircraft, ["roles"])

    # WHEN
    everything = (await client.get("/api/modules")).json()
    maps = (await client.get("/api/modules", params={"type": Module.TYPE_MAP})).json()
    alone = (await client.get(f"/api/modules/{aircraft.id}")).json()

    # THEN
    assert [m["name"] for m in everything] == ["A", "B"]
    assert [m["name"] for m in maps] == ["A"]
    assert everything[1] == alone
    assert alone == {
        "id": aircraft.id,
        "type": Module.TYPE_AIRCRAFT,
        "type_as_string": "Avion",
        "name": "B",
        "long_name": aircraft.long_name,
        "code": aircraft.code,
        "landing_page": False,
        "landing_page_number": 0,
        "period": Module.PERIOD_MODERN,
        "period_as_string": "MODERN",
        "image_uuid": image.uuid,
        "image_header_uuid": header.uuid,
        "roles": [{"id": r.id, "name": r.name, "code": r.code, "position": r.position} for r in (first, second)],
        "systems": [{"id": system.id, "name": system.name, "code": system.code, "position": system.position}],
    }


@pytest.mark.asyncio
async def test_roles_and_systems_come_in_their_order(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    db_session.add_all([ModuleRoleFactory.build(name="R2", position=2), ModuleRoleFactory.build(name="R1", position=1)])
    db_session.add_all(
        [ModuleSystemFactory.build(name="S2", position=2), ModuleSystemFactory.build(name="S1", position=1)]
    )
    await db_session.commit()

    # THEN
    assert [r["name"] for r in (await client.get("/api/modules/roles")).json()] == ["R1", "R2"]
    assert [s["name"] for s in (await client.get("/api/modules/systems")).json()] == ["S1", "S2"]


@pytest.mark.asyncio
async def test_unknown_module(client: AsyncClient):
    assert (await client.get("/api/modules/999999")).status_code == 404

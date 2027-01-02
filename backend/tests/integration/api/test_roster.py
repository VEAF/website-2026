"""Integration tests for roster endpoints."""

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.module import Module
from app.models.user import User, UserModule
from tests.factories import FileFactory, ModuleFactory, UserFactory


async def _create_user_with_modules(
    db: AsyncSession,
    *,
    modules_active_with_level: int = 0,
    modules_active_without_level: int = 0,
    modules_inactive: int = 0,
    user_kwargs: dict | None = None,
) -> User:
    """Create a user with various module configurations.

    - modules_active_with_level: active=True, level>0 (ROOKIE)
    - modules_active_without_level: active=True, level=0 (UNKNOWN)
    - modules_inactive: active=False
    """
    user = UserFactory.build(**(user_kwargs or {}))
    db.add(user)
    await db.flush()

    for i in range(modules_active_with_level + modules_active_without_level + modules_inactive):
        module = ModuleFactory.build()
        db.add(module)
        await db.flush()

        if i < modules_active_with_level:
            um = UserModule(user_id=user.id, module_id=module.id, active=True, level=UserModule.LEVEL_ROOKIE)
        elif i < modules_active_with_level + modules_active_without_level:
            um = UserModule(user_id=user.id, module_id=module.id, active=True, level=UserModule.LEVEL_UNKNOWN)
        else:
            um = UserModule(user_id=user.id, module_id=module.id, active=False, level=UserModule.LEVEL_UNKNOWN)
        db.add(um)

    await db.commit()
    await db.refresh(user)
    return user


# =============================================================================
# GET /api/roster/pilots — active_module_count
# =============================================================================


@pytest.mark.asyncio
async def test_roster_pilots_counts_all_active_modules(client: AsyncClient, db_session: AsyncSession):
    """active_module_count should include active modules regardless of level."""
    # GIVEN — a pilot with 9 active+leveled, 3 active+level_unknown, 1 inactive
    user = await _create_user_with_modules(
        db_session,
        modules_active_with_level=9,
        modules_active_without_level=3,
        modules_inactive=1,
    )

    # WHEN
    response = await client.get("/api/roster/pilots")

    # THEN
    assert response.status_code == 200
    pilots = response.json()
    pilot = next(p for p in pilots if p["id"] == user.id)
    # 9 + 3 = 12 active modules (inactive not counted)
    assert pilot["active_module_count"] == 12


@pytest.mark.asyncio
async def test_roster_pilots_counts_active_level_unknown_modules(client: AsyncClient, db_session: AsyncSession):
    """Modules with active=True and level=LEVEL_UNKNOWN (0) must be counted."""
    # GIVEN — a pilot with only level_unknown active modules
    user = await _create_user_with_modules(
        db_session,
        modules_active_with_level=0,
        modules_active_without_level=5,
    )

    # WHEN
    response = await client.get("/api/roster/pilots")

    # THEN
    assert response.status_code == 200
    pilots = response.json()
    pilot = next(p for p in pilots if p["id"] == user.id)
    assert pilot["active_module_count"] == 5


@pytest.mark.asyncio
async def test_roster_pilots_excludes_inactive_modules(client: AsyncClient, db_session: AsyncSession):
    """Inactive modules should never be counted, even with a level set."""
    # GIVEN — a pilot with only inactive modules
    user = await _create_user_with_modules(
        db_session,
        modules_active_with_level=0,
        modules_active_without_level=0,
        modules_inactive=4,
    )

    # WHEN
    response = await client.get("/api/roster/pilots")

    # THEN
    assert response.status_code == 200
    pilots = response.json()
    pilot = next(p for p in pilots if p["id"] == user.id)
    assert pilot["active_module_count"] == 0


@pytest.mark.asyncio
async def test_roster_pilots_zero_modules(client: AsyncClient, db_session: AsyncSession):
    """A pilot with no modules should show count 0."""
    # GIVEN
    user = await _create_user_with_modules(db_session)

    # WHEN
    response = await client.get("/api/roster/pilots")

    # THEN
    assert response.status_code == 200
    pilots = response.json()
    pilot = next(p for p in pilots if p["id"] == user.id)
    assert pilot["active_module_count"] == 0


@pytest.mark.asyncio
async def test_roster_pilots_group_filter(client: AsyncClient, db_session: AsyncSession):
    """Group filter should restrict which pilots are returned."""
    # GIVEN
    cadet = await _create_user_with_modules(
        db_session,
        modules_active_with_level=2,
        user_kwargs={"status": User.STATUS_CADET},
    )
    member = await _create_user_with_modules(
        db_session,
        modules_active_with_level=3,
        user_kwargs={"status": User.STATUS_MEMBER},
    )

    # WHEN — cadets only
    response = await client.get("/api/roster/pilots?group=cadets")

    # THEN
    assert response.status_code == 200
    pilots = response.json()
    ids = [p["id"] for p in pilots]
    assert cadet.id in ids
    assert member.id not in ids


# =============================================================================
# The other lists of the roster
# =============================================================================


@pytest.mark.asyncio
async def test_roster_bms_lists_only_the_pilots_who_have_it(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    await _create_user_with_modules(
        db_session, modules_active_with_level=2, user_kwargs={"nickname": "Falcon", "sim_bms": True}
    )
    await _create_user_with_modules(
        db_session, user_kwargs={"nickname": "Cadet", "sim_bms": True, "status": User.STATUS_CADET}
    )
    await _create_user_with_modules(db_session, user_kwargs={"nickname": "SansBms"})
    await _create_user_with_modules(db_session, user_kwargs={"nickname": "Parti", "sim_bms": True, "disabled": True})

    # WHEN
    everybody = (await client.get("/api/roster/bms")).json()
    members = (await client.get("/api/roster/bms", params={"group": "members"})).json()

    # THEN
    assert [(u["nickname"], u["active_module_count"]) for u in everybody] == [("Cadet", 0), ("Falcon", 2)]
    assert [u["nickname"] for u in members] == ["Falcon"]


@pytest.mark.asyncio
async def test_roster_stats(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    cadet = {"status": User.STATUS_CADET}
    for fields in (
        {"status": User.STATUS_MEMBER},
        {"status": User.STATUS_PRESIDENT},
        {"status": User.STATUS_GUEST},
        {**cadet, "need_presentation": True},
        {**cadet, "need_presentation": False, "cadet_flights": User.CADET_MIN_FLIGHTS},
        {**cadet, "need_presentation": False, "cadet_flights": User.CADET_MIN_FLIGHTS - 1},
        {**cadet, "need_presentation": True, "disabled": True},
    ):
        db_session.add(UserFactory.build(**fields))
    await db_session.commit()

    # WHEN
    stats = (await client.get("/api/roster/stats")).json()

    # THEN
    assert stats == {
        "all": 6,
        "cadets": 3,
        "members": 2,
        "cadets_need_presentation": 1,
        "cadets_ready_to_promote": 1,
    }


@pytest.mark.asyncio
async def test_roster_office(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    db_session.add(UserFactory.build(nickname="Chef", status=User.STATUS_PRESIDENT))
    db_session.add(UserFactory.build(nickname="Ancien", status=User.STATUS_TREASURER, disabled=True))
    await db_session.commit()

    # WHEN
    office = (await client.get("/api/roster/office")).json()

    # THEN
    assert office["president"] == {
        "nickname": "Chef",
        "status": User.STATUS_PRESIDENT,
        "status_as_string": User.STATUSES[User.STATUS_PRESIDENT],
    }
    assert [role for role, member in office.items() if member] == ["president"]


@pytest.mark.asyncio
async def test_roster_modules_and_their_pilots(client: AsyncClient, db_session: AsyncSession):
    # GIVEN two aircraft of different times, one with two pilots, and a map
    header = FileFactory.build()
    modern = ModuleFactory.build(name="Modern", period=Module.PERIOD_MODERN)
    modern.image_header = header
    old = ModuleFactory.build(name="Ancien", period=Module.PERIOD_WW2)
    theatre = ModuleFactory.build(name="Carte", type=Module.TYPE_MAP)
    member = UserFactory.build(nickname="Membre")
    cadet = UserFactory.build(nickname="Cadet", status=User.STATUS_CADET)
    gone = UserFactory.build(nickname="Parti", disabled=True)
    db_session.add_all([modern, old, theatre, member, cadet, gone])
    await db_session.flush()
    for user in (member, cadet, gone):
        db_session.add(UserModule(user_id=user.id, module_id=modern.id, active=True, level=UserModule.LEVEL_ROOKIE))
    await db_session.commit()

    # WHEN
    aircraft = (await client.get("/api/roster/modules", params={"type": Module.TYPE_AIRCRAFT})).json()
    cadets = (await client.get("/api/roster/modules", params={"type": Module.TYPE_AIRCRAFT, "group": "cadets"})).json()
    maps = (await client.get("/api/roster/modules", params={"type": Module.TYPE_MAP})).json()
    detail = (await client.get(f"/api/roster/modules/{modern.id}")).json()

    # THEN
    assert [(m["name"], m["user_count"], m["total_group_count"]) for m in aircraft] == [
        ("Modern", 2, 2),
        ("Ancien", 0, 2),
    ]
    assert [(m["name"], m["user_count"], m["total_group_count"]) for m in cadets] == [
        ("Modern", 1, 1),
        ("Ancien", 0, 1),
    ]
    assert [m["name"] for m in maps] == ["Carte"]
    assert aircraft[0]["image_header_uuid"] == detail["module"]["image_header_uuid"] == header.uuid
    assert detail["module"]["user_count"] == 2
    assert [(u["nickname"], u["active"], u["level"]) for u in detail["users"]] == [
        ("Cadet", True, UserModule.LEVEL_ROOKIE),
        ("Membre", True, UserModule.LEVEL_ROOKIE),
    ]
    assert (await client.get("/api/roster/modules/999999")).status_code == 404

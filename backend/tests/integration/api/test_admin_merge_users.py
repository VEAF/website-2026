"""Merging two accounts of the same person (Administration > Utilisateurs)."""

from datetime import UTC, datetime

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.calendar import CalendarEvent, Notification
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.user import User, UserModule
from app.services import discord_role_sync, discord_status_sync
from app.services.discord_roles import DiscordUnavailableError
from tests.factories import AdminFactory, EventFactory, ModuleFactory, PlayerFactory, UserFactory

DISCORD_ID = "123456789012345678"


async def _add(db: AsyncSession, *rows):
    for row in rows:
        db.add(row)
        await db.flush()
    await db.commit()
    return rows if len(rows) > 1 else rows[0]


async def _admin(db: AsyncSession) -> tuple[User, dict]:
    admin = await _add(db, AdminFactory.build())
    token = create_access_token(admin.id, admin.get_roles_list())
    return admin, {"Authorization": f"Bearer {token}"}


async def _pair(db: AsyncSession) -> tuple[User, User]:
    """An office member's old account, and the one a Discord login made beside it."""
    player = await _add(db, PlayerFactory.build())
    return await _add(
        db,
        UserFactory.build(
            nickname="Old",
            password="hash",
            status=User.STATUS_TREASURER,
            roles="ROLE_USER,ROLE_ADMIN",
            player_id=player.id,
            cadet_flights=3,
        ),
        UserFactory.build(
            nickname="New",
            password=None,
            status=User.STATUS_MEMBER,
            roles="ROLE_USER,ROLE_RADIO,ROLE_REPLAYS_ALL",
            discord_synced_roles="ROLE_RADIO",
            discord="new_discord",
            discord_id=DISCORD_ID,
            cadet_flights=1,
        ),
    )


@pytest.mark.asyncio
async def test_preview_changes_nothing(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _admin(db_session)
    old, new = await _pair(db_session)
    await _add(db_session, EventFactory.build(owner_id=new.id))

    # WHEN
    response = await client.get(f"/api/admin/users/{old.id}/merge/{new.id}", headers=headers)

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["keep"]["nickname"] == "Old"
    assert data["close"]["nickname"] == "New"
    assert data["keep"]["discord_linked"] is False
    assert data["close"]["discord_linked"] is True
    assert data["status_after"] == User.STATUSES[User.STATUS_TREASURER]
    assert data["discord_moves"] is True
    assert data["player_moves"] is False
    assert data["roles_added"] == ["ROLE_REPLAYS_ALL"]
    assert data["roles_gained"] == []
    assert data["roles_lost"] == []
    assert data["discord_unread"] is False
    assert data["moved"] == {"calendar_event": 1}
    assert data["left"] == {}
    await db_session.refresh(new)
    assert new.disabled is False
    assert new.discord_id == DISCORD_ID


@pytest.mark.asyncio
async def test_merge_keeps_the_old_account_and_closes_the_new_one(client: AsyncClient, db_session: AsyncSession):
    # GIVEN modules on both sides, one of them shared
    admin, headers = await _admin(db_session)
    old, new = await _pair(db_session)
    shared, own = await _add(db_session, ModuleFactory.build(), ModuleFactory.build())
    event = await _add(db_session, EventFactory.build(owner_id=new.id))
    await _add(
        db_session,
        UserModule(user_id=old.id, module_id=shared.id, active=False, level=1),
        UserModule(user_id=new.id, module_id=shared.id, active=True, level=3),
        UserModule(user_id=new.id, module_id=own.id, active=True, level=2),
    )
    old_id, new_id, player_id = old.id, new.id, old.player_id

    # WHEN
    preview = await client.get(f"/api/admin/users/{old_id}/merge/{new_id}", headers=headers)
    response = await client.post(f"/api/admin/users/{old_id}/merge/{new_id}", headers=headers)

    # THEN
    assert response.status_code == 200
    data = preview.json()
    assert data["modules_raised"] == 1
    assert data["moved"] == {"calendar_event": 1, "user_module": 1}
    assert data["left"] == {"user_module": 1}

    await db_session.refresh(old)
    await db_session.refresh(new)
    assert old.status == User.STATUS_TREASURER
    assert old.roles.split(",") == ["ROLE_USER", "ROLE_ADMIN", "ROLE_REPLAYS_ALL"]
    assert (old.discord_id, old.discord) == (DISCORD_ID, "new_discord")
    assert old.password == "hash"
    assert old.player_id == player_id
    assert old.cadet_flights == 4
    assert new.disabled is True
    assert new.discord_id is None
    assert new.roles == ""
    assert f"n° {old_id}" in new.admin_comment
    assert f"n° {new_id}" in old.admin_comment

    modules = (await db_session.execute(select(UserModule).where(UserModule.user_id == old_id))).scalars().all()
    for module in modules:
        await db_session.refresh(module)
    assert {m.module_id: (m.level, m.active) for m in modules} == {shared.id: (3, True), own.id: (2, True)}
    owner = await db_session.scalar(select(CalendarEvent.owner_id).where(CalendarEvent.id == event.id))
    assert owner == old_id


@pytest.mark.asyncio
async def test_merge_takes_the_player_and_the_status_a_guest_has_not(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _admin(db_session)
    player = await _add(db_session, PlayerFactory.build())
    keep, close = await _add(
        db_session,
        UserFactory.build(status=User.STATUS_UNKNOWN),
        UserFactory.build(status=User.STATUS_CADET, player_id=player.id),
    )

    # WHEN
    response = await client.post(f"/api/admin/users/{keep.id}/merge/{close.id}", headers=headers)

    # THEN
    assert response.status_code == 200
    await db_session.refresh(keep)
    await db_session.refresh(close)
    assert keep.status == User.STATUS_CADET
    assert keep.player_id == player.id
    assert close.player_id is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("keep", "close", "expected"),
    [
        ((User.STATUS_CADET, True), (User.STATUS_MEMBER, False), (User.STATUS_MEMBER, False)),
        ((User.STATUS_MEMBER, False), (User.STATUS_TREASURER, False), (User.STATUS_TREASURER, False)),
        ((User.STATUS_SECRETARY, False), (User.STATUS_PRESIDENT, False), (User.STATUS_SECRETARY, False)),
        ((User.STATUS_MEMBER, False), (User.STATUS_CADET, True), (User.STATUS_MEMBER, False)),
        ((User.STATUS_CADET, True), (User.STATUS_CADET, False), (User.STATUS_CADET, False)),
    ],
)
async def test_merge_never_lowers_the_status(client: AsyncClient, db_session: AsyncSession, keep, close, expected):
    # GIVEN
    _, headers = await _admin(db_session)
    kept, closed = await _add(
        db_session,
        UserFactory.build(status=keep[0], need_presentation=keep[1]),
        UserFactory.build(status=close[0], need_presentation=close[1]),
    )

    # WHEN
    response = await client.post(f"/api/admin/users/{kept.id}/merge/{closed.id}", headers=headers)

    # THEN
    assert response.status_code == 200
    await db_session.refresh(kept)
    assert (kept.status, kept.need_presentation) == expected


@pytest.mark.asyncio
async def test_a_role_given_by_hand_to_the_closed_account_stays_given_by_hand(
    client: AsyncClient, db_session: AsyncSession
):
    # GIVEN a role the kept account only has from the Discord sync
    _, headers = await _admin(db_session)
    keep, close = await _add(
        db_session,
        UserFactory.build(roles="ROLE_USER,ROLE_RADIO", discord_synced_roles="ROLE_RADIO"),
        UserFactory.build(roles="ROLE_USER,ROLE_RADIO"),
    )

    # WHEN
    response = await client.post(f"/api/admin/users/{keep.id}/merge/{close.id}", headers=headers)

    # THEN no mapping gives it any more, and the sync leaves it
    assert response.json()["roles"] == ["ROLE_USER", "ROLE_RADIO"]
    await db_session.refresh(keep)
    assert keep.discord_synced_roles == ""


@pytest.mark.asyncio
async def test_preview_says_what_discord_takes_back(client: AsyncClient, db_session: AsyncSession, monkeypatch):
    # GIVEN roles and a status that follow Discord, where this person only holds the one of ROLE_RADIO
    async def held(discord_id):
        assert discord_id == DISCORD_ID
        return {"1"}

    async def guild_roles():
        return [{"id": str(i)} for i in range(1, 5)]

    monkeypatch.setattr(discord_role_sync, "get_member_role_ids", held)
    monkeypatch.setattr(discord_status_sync, "get_member_role_ids", held)
    monkeypatch.setattr(discord_status_sync, "get_guild_roles", guild_roles)
    _, headers = await _admin(db_session)
    await _add(
        db_session,
        DiscordRoleMapping(discord_role_id="1", role="ROLE_RADIO"),
        DiscordRoleMapping(discord_role_id="2", role="ROLE_CAMPAIGN_GAMEMASTER"),
        DiscordRoleMapping(discord_role_id="3", role="STATUS_CADET"),
        DiscordRoleMapping(discord_role_id="4", role="STATUS_MEMBER"),
    )
    keep, close = await _add(
        db_session,
        UserFactory.build(roles="ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER"),
        UserFactory.build(discord_id=DISCORD_ID),
    )
    url = f"/api/admin/users/{keep.id}/merge/{close.id}"

    # WHEN
    preview = (await client.get(url, headers=headers)).json()
    merged = (await client.post(url, headers=headers)).json()

    # THEN the preview says what the merge does
    assert preview["roles_gained"] == ["ROLE_RADIO"]
    assert preview["roles_lost"] == ["ROLE_CAMPAIGN_GAMEMASTER"]
    assert preview["status_after"] == merged["status_as_string"] == User.STATUSES[User.STATUS_GUEST]
    assert merged["roles"] == ["ROLE_USER", "ROLE_RADIO"]


@pytest.mark.asyncio
async def test_preview_says_discord_did_not_answer(client: AsyncClient, db_session: AsyncSession, monkeypatch):
    # GIVEN
    async def silent(discord_id):
        raise DiscordUnavailableError("down")

    monkeypatch.setattr(discord_role_sync, "get_member_role_ids", silent)
    _, headers = await _admin(db_session)
    await _add(db_session, DiscordRoleMapping(discord_role_id="1", role="ROLE_RADIO"))
    old, new = await _pair(db_session)

    # WHEN
    response = await client.get(f"/api/admin/users/{old.id}/merge/{new.id}", headers=headers)

    # THEN
    assert response.json()["discord_unread"] is True


@pytest.mark.asyncio
async def test_merge_keeps_one_notification_per_event(client: AsyncClient, db_session: AsyncSession):
    # GIVEN both accounts read the same event, and the closed one read another
    _, headers = await _admin(db_session)
    old, new = await _pair(db_session)
    both, one = await _add(db_session, EventFactory.build(owner_id=old.id), EventFactory.build(owner_id=old.id))
    now = datetime.now(UTC)
    await _add(
        db_session,
        Notification(user_id=old.id, event_id=both.id, read_at=now),
        Notification(user_id=new.id, event_id=both.id, read_at=now),
        Notification(user_id=new.id, event_id=one.id, read_at=now),
    )

    # WHEN
    response = await client.post(f"/api/admin/users/{old.id}/merge/{new.id}", headers=headers)

    # THEN
    assert response.status_code == 200
    events = await db_session.scalars(select(Notification.event_id).where(Notification.user_id == old.id))
    assert sorted(events) == sorted([both.id, one.id])


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["GET", "POST"])
@pytest.mark.parametrize(
    ("keep", "close"),
    [
        ({"discord_id": "1"}, {"discord_id": "2"}),
        ({"disabled": True}, {}),
        ({}, {"disabled": True}),
        ({"roles": ",".join(f"ROLE_{i:020d}" for i in range(9))}, {"roles": "ROLE_" + "X" * 30}),
    ],
)
async def test_merge_refused(client: AsyncClient, db_session: AsyncSession, method, keep, close):
    # GIVEN
    _, headers = await _admin(db_session)
    kept, closed = await _add(db_session, UserFactory.build(**keep), UserFactory.build(**close))

    # WHEN
    response = await client.request(method, f"/api/admin/users/{kept.id}/merge/{closed.id}", headers=headers)

    # THEN
    assert response.status_code == 409
    await db_session.refresh(closed)
    assert closed.disabled is close.get("disabled", False)


@pytest.mark.asyncio
async def test_merge_refused_between_two_players(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _admin(db_session)
    one, two = await _add(db_session, PlayerFactory.build(), PlayerFactory.build())
    keep, close = await _add(db_session, UserFactory.build(player_id=one.id), UserFactory.build(player_id=two.id))

    # WHEN
    response = await client.post(f"/api/admin/users/{keep.id}/merge/{close.id}", headers=headers)

    # THEN
    assert response.status_code == 409


@pytest.mark.asyncio
async def test_merge_never_closes_the_admins_own_account(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin, headers = await _admin(db_session)
    keep = await _add(db_session, UserFactory.build())

    # WHEN
    own = await client.post(f"/api/admin/users/{keep.id}/merge/{admin.id}", headers=headers)
    same = await client.post(f"/api/admin/users/{keep.id}/merge/{keep.id}", headers=headers)
    missing = await client.post(f"/api/admin/users/{keep.id}/merge/99999", headers=headers)

    # THEN
    assert own.status_code == 409
    assert same.status_code == 409
    assert missing.status_code == 404


@pytest.mark.asyncio
async def test_merge_is_for_admins(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    member, keep, close = await _add(db_session, UserFactory.build(), UserFactory.build(), UserFactory.build())
    headers = {"Authorization": f"Bearer {create_access_token(member.id, member.get_roles_list())}"}

    # WHEN
    response = await client.post(f"/api/admin/users/{keep.id}/merge/{close.id}", headers=headers)

    # THEN
    assert response.status_code == 403

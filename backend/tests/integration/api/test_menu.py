import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.content import MenuItem
from app.models.radio import RadioBan
from app.models.user import User
from tests.factories import AdminFactory, MenuItemFactory, UserFactory


async def _create_menu_item(db: AsyncSession, **overrides) -> MenuItem:
    item = MenuItemFactory.build(**overrides)
    db.add(item)
    await db.commit()
    await db.refresh(item)
    return item


@pytest.mark.asyncio
async def test_menu_hides_retired_teamspeak_item(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    await _create_menu_item(db_session, label="Discord", type=MenuItem.TYPE_DISCORD_VOICE, link=None)
    await _create_menu_item(db_session, label="Teamspeak", type=MenuItem.TYPE_TEAMSPEAK, link=None)

    # WHEN
    response = await client.get("/api/menu")

    # THEN
    assert response.status_code == 200
    labels = [item["label"] for item in response.json()]
    assert labels == ["Discord"]


@pytest.mark.asyncio
async def test_menu_hides_retired_child_item(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    parent = await _create_menu_item(db_session, label="Communauté", type=MenuItem.TYPE_MENU, link=None)
    await _create_menu_item(db_session, label="Discord", type=MenuItem.TYPE_DISCORD_VOICE, link=None, menu_id=parent.id)
    await _create_menu_item(db_session, label="Teamspeak", type=MenuItem.TYPE_TEAMSPEAK, link=None, menu_id=parent.id)

    # WHEN
    response = await client.get("/api/menu")

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert [item["label"] for item in data] == ["Communauté"]
    assert [child["label"] for child in data[0]["items"]] == ["Discord"]


def test_teamspeak_type_not_offered_in_admin():
    # GIVEN / WHEN / THEN
    assert MenuItem.TYPE_TEAMSPEAK not in MenuItem.TYPES


async def _user(db: AsyncSession, factory=UserFactory, **fields):
    user = factory.build(**fields)
    db.add(user)
    await db.commit()
    return user


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _labels(client: AsyncClient, user=None) -> list[str]:
    response = await client.get("/api/menu", headers=_auth(user) if user else None)
    assert response.status_code == 200
    return [item["label"] for item in response.json()]


async def _radio_menu(db: AsyncSession) -> None:
    await _create_menu_item(db, label="Serveurs", type=MenuItem.TYPE_SERVERS, link=None)
    await _create_menu_item(db, label="Radio", type=MenuItem.TYPE_RADIO, link=None, restriction=MenuItem.LEVEL_ALL)


@pytest.mark.asyncio
async def test_radio_item_is_shown_to_whoever_may_listen_on_a_public_server(
    client: AsyncClient, db_session: AsyncSession
):
    # GIVEN: a public server takes every logged-in account (VMCT FEAT-CAMPAIGN-SITAC-ACCESS)
    await _radio_menu(db_session)
    guest = await _user(db_session, roles="ROLE_USER", status=User.STATUS_GUEST)
    radio_user = await _user(db_session, roles="ROLE_USER,ROLE_RADIO")
    admin = await _user(db_session, AdminFactory)

    # WHEN / THEN
    assert await _labels(client, guest) == ["Serveurs", "Radio"]
    assert await _labels(client, radio_user) == ["Serveurs", "Radio"]
    assert await _labels(client, admin) == ["Serveurs", "Radio"]


@pytest.mark.asyncio
async def test_radio_item_is_hidden_from_visitors_even_at_level_all(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    await _radio_menu(db_session)

    # WHEN / THEN
    assert await _labels(client) == ["Serveurs"]


@pytest.mark.asyncio
async def test_radio_item_is_shown_to_the_banned_who_may_still_listen(client: AsyncClient, db_session: AsyncSession):
    # GIVEN: a radio ban takes sending away, not listening (FIX-SITE-DOC-REVIEW-6-44 01)
    await _radio_menu(db_session)
    banned = await _user(db_session, roles="ROLE_USER,ROLE_RADIO")
    db_session.add(RadioBan(user_id=banned.id, reason="Spam radio", created_by_nickname="admin"))
    await db_session.commit()

    # WHEN / THEN
    assert await _labels(client, banned) == ["Serveurs", "Radio"]


@pytest.mark.asyncio
async def test_radio_item_ignores_the_restriction_level(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a radio item restricted to members, and a guest holding the radio role
    await _create_menu_item(
        db_session, label="Radio", type=MenuItem.TYPE_RADIO, link=None, restriction=MenuItem.LEVEL_MEMBER
    )
    guest = await _user(db_session, roles="ROLE_USER,ROLE_RADIO", status=User.STATUS_GUEST)

    # WHEN / THEN
    assert await _labels(client, guest) == ["Radio"]


@pytest.mark.asyncio
async def test_radio_child_item_follows_the_same_rule(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    parent = await _create_menu_item(db_session, label="Serveurs", type=MenuItem.TYPE_MENU, link=None)
    await _create_menu_item(db_session, label="Radio", type=MenuItem.TYPE_RADIO, link=None, menu_id=parent.id)
    member = await _user(db_session)

    # WHEN
    shown = (await client.get("/api/menu", headers=_auth(member))).json()
    hidden = (await client.get("/api/menu")).json()

    # THEN
    assert [child["label"] for child in shown[0]["items"]] == ["Radio"]
    assert hidden[0]["items"] == []


def test_radio_type_is_offered_in_admin():
    # GIVEN / WHEN / THEN
    assert MenuItem.TYPE_RADIO == 14
    assert MenuItem.TYPES[MenuItem.TYPE_RADIO] == "Message radio"
    assert MenuItem.TYPE_RADIO not in MenuItem.RETIRED_TYPES


@pytest.mark.asyncio
async def test_replays_item_follows_the_page_rule_whatever_the_level(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a replays item left at level "all"
    await _create_menu_item(db_session, label="Serveurs", type=MenuItem.TYPE_SERVERS, link=None)
    await _create_menu_item(
        db_session, label="Replays", type=MenuItem.TYPE_REPLAYS, link=None, restriction=MenuItem.LEVEL_ALL
    )
    member = await _user(db_session, roles="ROLE_USER", status=User.STATUS_MEMBER)
    cadet = await _user(db_session, roles="ROLE_USER", status=User.STATUS_CADET)
    guest = await _user(db_session, roles="ROLE_USER", status=User.STATUS_GUEST)
    guest_all = await _user(db_session, roles="ROLE_USER,ROLE_REPLAYS_ALL", status=User.STATUS_GUEST)
    # the SITAC tab of the page (VMCT FEAT-REPLAYS-ONE-PAGE): the buffers' role, the recordings admin
    guest_buffer = await _user(db_session, roles="ROLE_USER,ROLE_SITAC_BUFFER", status=User.STATUS_GUEST)
    guest_admin = await _user(db_session, roles="ROLE_USER,ROLE_SITAC_RECORDINGS_ADMIN", status=User.STATUS_GUEST)

    # WHEN / THEN
    assert await _labels(client, member) == ["Serveurs", "Replays"]
    assert await _labels(client, guest_all) == ["Serveurs", "Replays"]
    assert await _labels(client, guest_buffer) == ["Serveurs", "Replays"]
    assert await _labels(client, guest_admin) == ["Serveurs", "Replays"]
    assert await _labels(client, cadet) == ["Serveurs"]
    assert await _labels(client, guest) == ["Serveurs"]
    assert await _labels(client) == ["Serveurs"]


def test_replays_type_is_offered_in_admin():
    # THEN
    assert MenuItem.TYPE_REPLAYS == 15
    assert MenuItem.TYPES[MenuItem.TYPE_REPLAYS] == "Replays"

"""The sorts and filters of the admin lists: on the whole list, not on the page shown."""

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.calendar import CalendarEvent
from app.models.content import File, MenuItem, Page, Url
from app.models.dcs import Server
from app.models.radio import RadioBan, RadioMessage
from app.models.recruitment import RecruitmentEvent
from app.models.user import User
from tests.factories import AdminFactory, PlayerFactory, UserFactory

NOW = datetime(2027, 1, 2, 12, 0, tzinfo=UTC)


async def _admin(db: AsyncSession) -> tuple[User, dict]:
    admin = AdminFactory.build(nickname="mike", email="mike@test.com", status=User.STATUS_PRESIDENT)
    db.add(admin)
    await db.commit()
    await db.refresh(admin)
    return admin, {"Authorization": f"Bearer {create_access_token(admin.id, admin.get_roles_list())}"}


async def _add(db: AsyncSession, *rows) -> None:
    db.add_all(rows)
    await db.commit()


async def _column(client: AsyncClient, headers: dict, path: str, field: str, **params) -> list:
    response = await client.get(f"/api/admin/{path}", headers=headers, params=params)
    assert response.status_code == 200, response.text
    return [item[field] for item in response.json()["items"]]


@pytest.mark.asyncio
async def test_users_sorted_over_the_pages(client: AsyncClient, db_session: AsyncSession):
    # GIVEN names whose capitals would come first in the database's own order
    _, headers = await _admin(db_session)
    await _add(
        db_session,
        UserFactory.build(nickname="Zulu", status=User.STATUS_GUEST, discord="bbb"),
        UserFactory.build(nickname="alpha", status=User.STATUS_MEMBER, discord=None),
        UserFactory.build(nickname="Bravo", status=User.STATUS_CADET, discord="AAA"),
    )

    # WHEN / THEN
    assert await _column(client, headers, "users", "nickname") == ["alpha", "Bravo", "mike", "Zulu"]
    assert await _column(client, headers, "users", "nickname", sort="-nickname", limit=2) == ["Zulu", "mike"]
    assert await _column(client, headers, "users", "nickname", sort="-nickname", limit=2, skip=2) == ["Bravo", "alpha"]
    # a guest comes below a cadet, though their number is higher
    assert await _column(client, headers, "users", "nickname", sort="status") == ["Zulu", "Bravo", "alpha", "mike"]
    assert (await _column(client, headers, "users", "nickname", sort="discord"))[:2] == ["Bravo", "Zulu"]
    # no Discord name: last both ways
    assert (await _column(client, headers, "users", "nickname", sort="-discord"))[:2] == ["Zulu", "Bravo"]
    # an unknown column: the usual order
    assert await _column(client, headers, "users", "nickname", sort="password") == ["alpha", "Bravo", "mike", "Zulu"]


@pytest.mark.asyncio
async def test_users_filters(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _admin(db_session)
    await _add(
        db_session,
        UserFactory.build(nickname="a", roles="ROLE_USER,ROLE_RADIO", sim_dcs=True, sim_bms=False, discord_id="1"),
        UserFactory.build(nickname="b", roles="ROLE_RADIO_LISTEN, ROLE_CADETS", sim_dcs=False, sim_bms=True),
        UserFactory.build(nickname="c", roles="", sim_dcs=False, sim_bms=False, disabled=True),
    )

    async def names(**params):
        return [n for n in await _column(client, headers, "users", "nickname", **params) if n != "mike"]

    # WHEN / THEN
    assert await names(role="ROLE_RADIO") == ["a"]
    assert await names(role="ROLE_CADETS") == ["b"]
    assert await names(sim="dcs") == ["a"]
    assert await names(sim="bms") == ["b"]
    assert await names(discord_linked="true") == ["a"]
    assert await names(discord_linked="false") == ["b", "c"]
    assert await names(disabled="true") == ["c"]
    assert await names(disabled="false") == ["a", "b"]


@pytest.mark.asyncio
async def test_players_sort_and_link_filter(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _admin(db_session)
    first, second = PlayerFactory.build(nickname="one"), PlayerFactory.build(nickname="two")
    first.last_join_at, second.last_join_at = NOW, NOW - timedelta(days=1)
    await _add(db_session, first, second)
    await _add(db_session, UserFactory.build(nickname="linked", player_id=second.id))

    # WHEN / THEN
    assert await _column(client, headers, "players", "nickname", sort="last_join_at") == ["two", "one"]
    assert await _column(client, headers, "players", "nickname", sort="-user") == ["two", "one"]
    assert await _column(client, headers, "players", "nickname", linked="true") == ["two"]
    assert await _column(client, headers, "players", "nickname", linked="false") == ["one"]


@pytest.mark.asyncio
async def test_events_activities_and_files_sort_on_a_linked_name(client: AsyncClient, db_session: AsyncSession):
    # GIVEN rows that show the nickname of their owner
    admin, headers = await _admin(db_session)
    other = UserFactory.build(nickname="Alpha")
    await _add(db_session, other)
    dates = {"start_date": NOW, "end_date": NOW}
    await _add(
        db_session,
        CalendarEvent(title="by mike", type=1, owner_id=admin.id, **dates),
        CalendarEvent(title="by alpha", type=2, owner_id=other.id, **dates),
        RecruitmentEvent(type=1, user_id=admin.id, event_at=NOW, comment="b"),
        RecruitmentEvent(type=2, user_id=other.id, event_at=None, comment="a"),
        File(type=1, mime_type="image/png", extension="png", size=1, original_name="m", owner_id=admin.id),
        File(type=1, mime_type="image/png", extension="png", size=2, original_name="A", owner_id=other.id),
        File(type=1, mime_type="image/png", extension="png", size=3, original_name=None, owner_id=None),
    )

    # WHEN / THEN
    assert await _column(client, headers, "events", "title", sort="owner") == ["by alpha", "by mike"]
    assert await _column(client, headers, "events", "title", sort="-type") == ["by alpha", "by mike"]
    assert await _column(client, headers, "events", "title", sort="map") == ["by mike", "by alpha"]
    assert await _column(client, headers, "recruitment", "comment", sort="user") == ["a", "b"]
    assert await _column(client, headers, "recruitment", "comment", sort="comment") == ["a", "b"]
    # an activity without a date no longer comes before the latest
    assert await _column(client, headers, "recruitment", "comment") == ["b", "a"]
    assert await _column(client, headers, "files", "size", sort="owner") == [2, 1, 3]
    assert await _column(client, headers, "files", "size", sort="-original_name") == [1, 2, 3]


@pytest.mark.asyncio
async def test_site_lists_sort(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _admin(db_session)
    menu = MenuItem(label="menu", type=1, position=2, restriction=3)
    await _add(
        db_session,
        Url(slug="a", target="z", delay=5),
        Url(slug="b", target="Y", delay=0),
        Page(title="a", route="z", path="1", restriction=1),
        Page(title="b", route="y", path="2", restriction=0),
        Server(name="a", code="z"),
        Server(name="b", code="y"),
        menu,
        MenuItem(label="First", type=2, position=1, restriction=0),
    )
    await _add(db_session, MenuItem(label="child", type=2, position=1, menu_id=menu.id, restriction=0))

    # WHEN / THEN
    assert await _column(client, headers, "urls", "slug", sort="target") == ["b", "a"]
    assert await _column(client, headers, "urls", "slug", sort="-delay") == ["a", "b"]
    assert await _column(client, headers, "pages", "title", sort="restriction") == ["b", "a"]
    assert await _column(client, headers, "servers", "name", sort="code") == ["b", "a"]
    assert await _column(client, headers, "menu", "label") == ["First", "menu", "child"]
    assert await _column(client, headers, "menu", "label", sort="label") == ["child", "First", "menu"]
    assert await _column(client, headers, "menu", "label", restriction=3) == ["menu"]


@pytest.mark.asyncio
async def test_radio_lists_sort_and_filter(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a message sent, one refused and one the gateway never got
    admin, headers = await _admin(db_session)
    banned = UserFactory.build(nickname="Alpha")
    await _add(db_session, banned)
    common = {"srs_port": 5002, "frequencies": "251.000 AM"}
    await _add(
        db_session,
        RadioMessage(author_nickname="b", server_name="One", text="hello", status_code=202, created_at=NOW, **common),
        RadioMessage(
            author_nickname="A",
            server_name="Two",
            text="bye",
            status_code=429,
            created_at=NOW - timedelta(hours=1),
            **common,
        ),
        RadioMessage(
            author_nickname="c",
            server_name="Two",
            text="lost",
            status_code=None,
            created_at=NOW - timedelta(hours=2),
            **common,
        ),
        RadioBan(user_id=banned.id, reason="noise", created_by_nickname="mike", created_at=NOW),
        RadioBan(user_id=admin.id, reason="test", created_by_nickname="mike", created_at=NOW - timedelta(days=1)),
    )

    # WHEN / THEN
    assert await _column(client, headers, "radio-messages", "text") == ["hello", "bye", "lost"]
    assert await _column(client, headers, "radio-messages", "text", sort="author") == ["bye", "hello", "lost"]
    assert await _column(client, headers, "radio-messages", "text", search="two") == ["bye", "lost"]
    assert await _column(client, headers, "radio-messages", "text", accepted="true") == ["hello"]
    assert await _column(client, headers, "radio-messages", "text", accepted="false") == ["bye", "lost"]
    assert await _column(client, headers, "radio-bans", "reason", sort="-user") == ["test", "noise"]
    assert await _column(client, headers, "radio-bans", "reason", search="alph") == ["noise"]

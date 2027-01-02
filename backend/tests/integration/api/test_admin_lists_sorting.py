"""The sorts and filters of the admin lists: on the whole list, not on the page shown."""

import json
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.calendar import CalendarEvent
from app.models.content import File, MenuItem, Page, Url
from app.models.dcs import Player, Server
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


def _where(**filters) -> str:
    return json.dumps(filters)


async def _values(client: AsyncClient, headers: dict, path: str, column: str, **params) -> dict:
    response = await client.get(f"/api/admin/{path}/values", headers=headers, params={"column": column, **params})
    assert response.status_code == 200, response.text
    return {v["value"]: v["count"] for v in response.json()["values"]}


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
        UserFactory.build(nickname="d", roles="ROLE_USER", sim_dcs=False, sim_bms=False, discord_id="2", disabled=True),
    )

    async def names(**filters):
        found = await _column(client, headers, "users", "nickname", filters=_where(**filters))
        return [n for n in found if n != "mike"]

    # WHEN / THEN a role is a whole name of the list
    assert await names(roles={"in": ["ROLE_RADIO"]}) == ["a"]
    assert await names(roles={"in": ["ROLE_CADETS", None]}) == ["b", "c", "d"]
    assert await names(roles={"out": ["ROLE_RADIO"]}) == ["b", "c", "d"]
    assert await names(roles={"out": [None]}) == ["a", "b"]
    # one of its roles is still ticked: the account stays
    assert await names(roles={"out": ["ROLE_CADETS"]}) == ["a", "b", "c", "d"]
    assert await names(roles={"out": ["ROLE_CADETS", "ROLE_RADIO_LISTEN"]}) == ["a", "c", "d"]
    # every account has ROLE_USER, written down or not: nothing else is an empty cell
    assert await names(roles={"in": [None]}) == ["c", "d"]
    assert await names(sim_dcs={"in": [True]}) == ["a"]
    assert await names(discord_linked={"in": [False]}) == ["b", "c"]
    assert await names(disabled={"out": [True]}) == ["a", "b"]
    assert await names(nickname={"has": "B"}) == ["b"]
    assert await names(nickname={"has": "%"}) == []
    # several columns: all of them
    assert await names(sim_dcs={"in": [False]}, disabled={"in": [False]}) == ["b"]
    assert await names(nickname={"in": []}) == []


@pytest.mark.asyncio
async def test_values_of_a_column(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _admin(db_session)
    await _add(
        db_session,
        UserFactory.build(nickname="a", roles="ROLE_USER,ROLE_RADIO", status=1, discord="Zed", disabled=False),
        UserFactory.build(nickname="b", roles="ROLE_RADIO, ROLE_CADETS", status=1, discord="", disabled=True),
        UserFactory.build(nickname="c", roles="", status=9, discord=None, disabled=False),
    )
    mine = {"nickname": {"out": ["mike"]}}

    # WHEN / THEN the values with their count; an empty text is an empty cell
    assert await _values(client, headers, "users", "status", filters=_where(**mine)) == {1: 2, 9: 1}
    assert await _values(client, headers, "users", "discord", filters=_where(**mine)) == {"Zed": 1, None: 2}
    roles = await _values(client, headers, "users", "roles", filters=_where(**mine))
    assert roles == {"ROLE_CADETS": 1, "ROLE_RADIO": 2, None: 1}
    # the other filters count, the column's own does not
    both = _where(**mine, status={"in": [1]}, disabled={"in": [True]})
    assert await _values(client, headers, "users", "status", filters=both) == {1: 1}
    # the search narrows the values
    assert await _values(client, headers, "users", "nickname", find="MIK") == {"mike": 1}
    assert await _values(client, headers, "users", "roles", filters=_where(**mine), find="cadet") == {
        "ROLE_CADETS": 1,
        None: 1,
    }
    # a date has too many values: only the empty cells
    assert await _values(client, headers, "users", "created_at") == {}


@pytest.mark.asyncio
async def test_a_long_list_of_values_says_there_are_more(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _admin(db_session)
    await _add(db_session, *(Url(slug=f"s{i:03}", target="t") for i in range(201)))
    await _add(db_session, *(PlayerFactory.build(nickname=f"p{i:03}") for i in range(202)))
    players = (await db_session.execute(select(Player).order_by(Player.id))).scalars().all()
    await _add(db_session, *(UserFactory.build(nickname=f"u{p.id}", player_id=p.id) for p in players[1:]))

    # WHEN
    response = await client.get("/api/admin/urls/values", headers=headers, params={"column": "slug"})

    # THEN
    assert len(response.json()["values"]) == 200
    assert response.json()["more"] is True
    # the empty cells are never cut off, nor left out by the search: nothing else finds them
    linked = await client.get("/api/admin/players/values", headers=headers, params={"column": "user"})
    assert len(linked.json()["values"]) == 201
    assert linked.json()["more"] is True
    assert linked.json()["values"][-1] == {"value": None, "count": 1}
    assert (await _values(client, headers, "players", "user", find="nobody")) == {None: 1}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "filters",
    [
        "{",
        "[]",
        _where(password={"has": "x"}),
        _where(nickname={"like": "x"}),
        _where(nickname={"in": [1]}),
        _where(nickname={"has": "a\x00"}),
        _where(nickname={"from": "a"}),
        _where(status={"in": ["1"]}),
        _where(status={"in": [True]}),
        _where(status={"in": [1e300]}),
        _where(status={"has": "1"}),
        _where(created_at={"from": "yesterday"}),
        _where(sim_dcs={"in": [1]}),
    ],
)
async def test_a_wrong_filter_is_refused(client: AsyncClient, db_session: AsyncSession, filters: str):
    # GIVEN
    _, headers = await _admin(db_session)

    # WHEN
    response = await client.get("/api/admin/users", headers=headers, params={"filters": filters})

    # THEN never a list that ignores it
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_a_date_and_a_number_take_a_range(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin, headers = await _admin(db_session)
    await _add(
        db_session,
        *(
            CalendarEvent(
                title=f"d{day}", type=1, owner_id=admin.id, start_date=NOW + timedelta(days=day), end_date=NOW
            )
            for day in range(4)
        ),
        *(Url(slug=f"u{delay}", target="t", delay=delay) for delay in range(4)),
    )

    # WHEN / THEN both ends are kept, whatever the time zone they are written in
    dates = _where(start_date={"from": "2027-01-03T13:00:00+01:00", "to": "2027-01-04T12:00:00Z"})
    assert await _column(client, headers, "events", "title", filters=dates) == ["d2", "d1"]
    assert await _column(client, headers, "urls", "slug", filters=_where(delay={"from": 1, "to": 2.5})) == ["u1", "u2"]
    assert await _column(client, headers, "urls", "slug", filters=_where(delay={"from": 0, "to": 0})) == ["u0"]


COLUMNS = {
    "users": "id nickname email status roles discord discord_linked sim_dcs sim_bms created_at disabled",
    "events": "start_date end_date title type sim_dcs sim_bms map owner deleted",
    "files": "original_name uuid type size owner created_at",
    "menu": "position menu label type enabled restriction",
    "pages": "title route path enabled restriction updated_at",
    "players": "nickname ucid user join_at last_join_at",
    "recruitment": "user type event_at comment validator",
    "servers": "name code",
    "urls": "slug target delay status updated_at",
    "radio-messages": "created_at author server frequencies coalition text result",
    "radio-bans": "user reason created_at created_by ends_at",
}


@pytest.mark.asyncio
@pytest.mark.parametrize("path", COLUMNS)
async def test_every_column_sorts_filters_and_lists_its_values(
    client: AsyncClient, db_session: AsyncSession, path: str
):
    # GIVEN
    _, headers = await _admin(db_session)

    for column in COLUMNS[path].split():
        # WHEN / THEN
        await _column(client, headers, path, "id", sort=f"-{column}", filters=_where(**{column: {"in": [None]}}))
        await _column(client, headers, path, "id", sort=column, filters=_where(**{column: {"out": [None]}}))
        await _values(client, headers, path, column, find="a")
        # the values are as private as the list
        assert (await client.get(f"/api/admin/{path}/values", params={"column": column})).status_code == 401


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
    assert await _column(client, headers, "players", "nickname", filters=_where(user={"out": [None]})) == ["two"]
    assert await _column(client, headers, "players", "nickname", filters=_where(user={"in": [None]})) == ["one"]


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
    assert await _column(client, headers, "menu", "label", filters=_where(menu={"in": ["menu"]})) == ["child"]
    assert await _column(client, headers, "menu", "label", filters=_where(restriction={"in": [3]})) == ["menu"]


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
    assert await _column(client, headers, "radio-messages", "text", filters=_where(result={"in": [202]})) == ["hello"]
    assert await _column(client, headers, "radio-messages", "text", filters=_where(result={"out": [202]})) == [
        "bye",
        "lost",
    ]
    assert await _column(client, headers, "radio-bans", "reason", sort="-user") == ["test", "noise"]
    assert await _column(client, headers, "radio-bans", "reason", search="alph") == ["noise"]
    # a ban for good has no end
    assert await _values(client, headers, "radio-bans", "ends_at", active="true") == {None: 2}

"""A pilot sees a server's live map for the side of the slot he holds (VMCT FEAT-SITAC-PILOT-SIDE-BY-SLOT): the bot
gives the side of each slot by UCID, the backend picks the account's, and no UCID leaves for the browser."""

import asyncio
import json
from unittest.mock import patch

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.dcs import Player
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from app.utils.cache import dcsbot_cache
from tests.factories import UserFactory

SERVER = "VEAF Open Training"
KEY = f"server:{SERVER}"
LIVE = f"/api/dcsbot/campaigns/{KEY}/live"
NOTES = "/api/campaign-control/map-notes"
ZONES = "/api/campaign-control/zones"
UCID = "0123456789abcdef0123456789abcdef"
OTHER_UCID = "f" * 32


class Bot:
    """A bot that cuts its live table for the side asked, as VEAF/DCSServerBot does: `slots` by UCID when asked,
    `campaign_side` when the server's mission is a campaign's."""

    def __init__(self):
        self.slots: dict[str, str] = {}
        self.campaign_side: str | None = None
        self.knows_slots = True
        self.status = 200
        self.live_requests: list[dict] = []
        self.actions: list[dict] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        params = dict(request.url.params)
        if request.url.path == "/serverapi/servers":
            mission = {"name": "OT", "theatre": "Syria"}
            return httpx.Response(200, json=[{"name": SERVER, "status": "Running", "password": "", "mission": mission}])
        if request.url.path == "/serverapi/campaign/action":
            self.actions.append(json.loads(request.content))
            return httpx.Response(200, json={"ok": True, "drawn": True})
        self.live_requests.append(params)
        if self.status != 200:
            return httpx.Response(self.status, json={})
        side = self.campaign_side or params.get("side") or "blue"
        body = {
            "key": None,
            "server": SERVER,
            "view": params["view"],
            "side": side,
            "players": [],
            "units": [{"name": f"{side}-unit", "side": side}],
            "refresh": {"seq": 0},
        }
        if self.knows_slots and params.get("slots") == "true":
            body["slots"] = {} if self.campaign_side else self.slots
        return httpx.Response(200, json=body)


@pytest.fixture
def bot(campaign_privacy):
    campaign_privacy.private = False
    dcsbot_cache.clear()
    fake = Bot()
    with patch.object(
        dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    ):
        yield fake
    dcsbot_cache.clear()


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _user(db: AsyncSession, roles: str = "ROLE_USER", ucid: str | None = UCID) -> User:
    user = UserFactory.build(roles=roles, status=User.STATUS_GUEST)
    if ucid:
        user.player = Player(ucid=ucid, nickname="Zip")
    db.add(user)
    await db.commit()
    return user


def _next_second():
    """What the site keeps of the bot's answers is forgotten, as after `LIVE_SECONDS`."""
    dcsbot_service.campaign_live_shared.clear()


async def _write_notes(client: AsyncClient, db: AsyncSession) -> None:
    """A note and a zone for each side."""
    author = await _user(db, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER", ucid=None)
    for side in ("blue", "red"):
        note = {"key": KEY, "theatre": "Syria", "side": side, "kind": "attack", "text": side, "lat": 35, "lon": 36}
        assert (await client.post(NOTES, json=note, headers=_auth(author))).status_code == 201
        geometry = {"center": [35, 36], "radius_m": 10_000}
        zone = {"key": KEY, "side": side, "name": side, "shape": "circle", "geometry": geometry}
        assert (await client.post(ZONES, json=zone, headers=_auth(author))).status_code == 201


async def _read(client: AsyncClient, user: User) -> dict:
    """The side of each thing the backend gives a pilot who asks for none."""
    live = await client.get(LIVE, headers=_auth(user))
    notes = await client.get(NOTES, params={"key": KEY, "theatre": "Syria"}, headers=_auth(user))
    zones = await client.get(ZONES, params={"key": KEY}, headers=_auth(user))
    block = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(user))
    assert [r.status_code for r in (live, notes, zones, block)] == [200] * 4
    for answer in (live, notes, zones, block):
        assert UCID not in answer.text and OTHER_UCID not in answer.text and "slots" not in answer.json()
    return {
        "live": live.json()["side"],
        "units": [u["side"] for u in live.json()["units"]],
        "notes": [n["text"] for n in notes.json()["notes"]],
        "zones": [z["name"] for z in zones.json()["zones"]],
        "block": block.json()["sitac"]["player_side"],
    }


def _all(side: str) -> dict:
    return {"live": side, "units": [side], "notes": [side], "zones": [side], "block": side}


@pytest.mark.parametrize("side", ["red", "blue"])
async def test_a_pilot_gets_the_side_of_his_slot(client: AsyncClient, db_session: AsyncSession, bot, side):
    # GIVEN a pilot whose DCS player holds a slot of that side, and someone else in the other one
    await _write_notes(client, db_session)
    user = await _user(db_session)
    bot.slots = {UCID: side, OTHER_UCID: "blue" if side == "red" else "red"}

    # WHEN / THEN: the live table, the notes, the zones and the block are that side's, and no UCID is in them
    assert await _read(client, user) == _all(side)


@pytest.mark.parametrize("ucid", [None, UCID], ids=["no linked player", "not in a slot of that server"])
async def test_a_pilot_with_no_slot_gets_blue(client: AsyncClient, db_session: AsyncSession, bot, ucid):
    # GIVEN an account with no player, or whose player is absent or a spectator: the bot does not name him
    await _write_notes(client, db_session)
    user = await _user(db_session, ucid=ucid)
    bot.slots = {OTHER_UCID: "red"}

    # WHEN / THEN
    assert await _read(client, user) == _all("blue")


async def test_a_name_decides_nothing(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN an account that has the nickname of a pilot in a red slot, and no player
    user = await _user(db_session, ucid=None)
    user.nickname = "Zip"
    await db_session.commit()
    bot.slots = {UCID: "red"}

    # WHEN / THEN
    assert (await client.get(LIVE, headers=_auth(user))).json()["side"] == "blue"


async def test_a_slot_change_is_followed(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    await _write_notes(client, db_session)
    user = await _user(db_session)
    bot.slots = {UCID: "blue"}
    assert await _read(client, user) == _all("blue")

    # WHEN he changes slot, then goes back to the spectators
    bot.slots = {UCID: "red"}
    _next_second()
    red = await _read(client, user)
    bot.slots = {}
    _next_second()

    # THEN
    assert red == _all("red")
    assert await _read(client, user) == _all("blue")


@pytest.mark.parametrize(("slot", "other"), [("blue", "red"), ("red", "blue"), (None, "red")])
async def test_a_pilot_cannot_ask_for_the_other_side(client: AsyncClient, db_session: AsyncSession, bot, slot, other):
    # GIVEN
    user = await _user(db_session)
    bot.slots = {UCID: slot} if slot else {}
    marker = {"kind": "marker", "lat": 35, "lon": 36, "text": "-smoke", "side": other}

    # WHEN
    answers = [
        await client.get(LIVE, params={"side": other}, headers=_auth(user)),
        await client.get(NOTES, params={"key": KEY, "theatre": "Syria", "side": other}, headers=_auth(user)),
        await client.get(ZONES, params={"key": KEY, "side": other}, headers=_auth(user)),
        await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=marker, headers=_auth(user)),
    ]

    # THEN
    assert [(a.status_code, a.json()["detail"]["reason"]) for a in answers] == [(403, "side_forbidden")] * 4
    assert bot.actions == []


async def test_a_command_runs_for_the_side_of_the_slot(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN a pilot in a red slot
    user = await _user(db_session)
    bot.slots = {UCID: "red"}

    # WHEN he sends a smoke, naming no side
    marker = {"kind": "marker", "lat": 35, "lon": 36, "text": "-smoke"}
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=marker, headers=_auth(user))

    # THEN
    assert resp.status_code == 200 and bot.actions[0]["side"] == "red"


async def test_a_controller_keeps_his_choice_whatever_his_slot(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN a controller in a red slot
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER")
    bot.slots = {UCID: "red"}

    # WHEN / THEN
    for params, side in (({}, "blue"), ({"side": "blue"}, "blue"), ({"side": "red"}, "red")):
        resp = await client.get(LIVE, params=params, headers=_auth(user))
        assert resp.json()["side"] == side and "slots" not in resp.json()


async def test_an_old_bot_gives_blue_and_no_error(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN a bot that does not know `slots`
    await _write_notes(client, db_session)
    user = await _user(db_session)
    bot.knows_slots = False
    bot.slots = {UCID: "red"}

    # WHEN / THEN
    assert await _read(client, user) == _all("blue")


async def test_a_silent_bot_gives_the_blue_notes_and_never_red(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    await _write_notes(client, db_session)
    user = await _user(db_session)
    bot.slots, bot.status = {UCID: "red"}, 500

    # WHEN
    notes = await client.get(NOTES, params={"key": KEY, "theatre": "Syria"}, headers=_auth(user))
    block = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(user))
    red = await client.get(NOTES, params={"key": KEY, "theatre": "Syria", "side": "red"}, headers=_auth(user))
    bot.live_requests.clear()
    live = await client.get(LIVE, headers=_auth(user))

    # THEN blue, as before; the block does not say it, so a page open on red stays there; a page that shows red is told to try again, not that red is not his; the live table keeps
    # its own error, and asks once
    assert [n["text"] for n in notes.json()["notes"]] == ["blue"]
    assert block.status_code == 200 and "player_side" not in block.json()["sitac"]
    assert (red.status_code, red.json()["detail"]["reason"]) == (503, "bot_error")
    assert live.status_code == 503 and len(bot.live_requests) == 1


@pytest.mark.parametrize("side", ["red", "blue"])
async def test_a_campaign_on_the_server_keeps_its_players_side(
    client: AsyncClient, db_session: AsyncSession, bot, side
):
    # GIVEN a campaign's mission, and a pilot in the other side's slot
    await _write_notes(client, db_session)
    user = await _user(db_session)
    bot.campaign_side, bot.slots = side, {UCID: "blue" if side == "red" else "red"}

    # WHEN / THEN
    assert await _read(client, user) == _all(side)


async def test_a_campaign_asked_by_its_key_never_asks_for_the_slots(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = await _user(db_session)
    bot.slots = {UCID: "red"}

    # WHEN
    resp = await client.get("/api/dcsbot/campaigns/inst1@Oronte/live", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert bot.live_requests == [{"key": "inst1@Oronte", "view": "advanced"}]


async def test_an_anonymous_visitor_asks_nothing_of_the_bot(client: AsyncClient, db_session: AsyncSession, bot):
    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN
    assert resp.json()["sitac"]["player_side"] == "blue" and bot.live_requests == []


async def test_ten_pilots_cost_one_bot_read_a_side(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN five pilots in blue slots and five in red ones
    users = [await _user(db_session, ucid=f"{i:032x}") for i in range(10)]
    bot.slots = {f"{i:032x}": "red" if i % 2 else "blue" for i in range(10)}

    # WHEN they all read the live table within the same second
    answers = await asyncio.gather(*(client.get(LIVE, headers=_auth(u)) for u in users))

    # THEN the slots came with the blue read
    assert [a.json()["side"] for a in answers] == ["blue", "red"] * 5
    assert bot.live_requests == [
        {"server": SERVER, "view": "advanced", "side": "blue", "slots": "true"},
        {"server": SERVER, "view": "advanced", "side": "red"},
    ]

"""Campaign map, real time: the game master (`full`), the controller and the base pilots (`advanced`) open the bot's
lease and read its live positions; nobody else may. Viewers of one campaign share one bot read a second."""

import asyncio

from unittest.mock import patch

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.services import dcsbot as dcsbot_service
from app.utils.cache import campaign_sitac_cache
from app.models.user import User
from tests.factories import UserFactory

KEY = "foothold2_server@Bouclier de l_Oronte"
LIVE = {
    "key": KEY,
    "lease_seconds_left": 58.5,
    "players": [{"name": "Viper 1-1", "playerName": "Zip", "coalition": "blue", "latitude": 36.5, "longitude": 37}],
    "players_age_seconds": 0.4,
    "units": [{"name": "u1", "side": "red", "kind": "garrison", "lat": 36, "lon": 37, "detected": False}],
    "units_age_seconds": 1.2,
    "units_pass": 7,
    "refresh": {"seq": 0, "age_seconds": None, "captures": []},
}


@pytest.fixture(autouse=True)
def clean():
    campaign_sitac_cache.clear()
    dcsbot_service.campaign_refresh_seen.clear()
    yield
    campaign_sitac_cache.clear()
    dcsbot_service.campaign_refresh_seen.clear()


class Bot:
    """A bot that records the requests and answers `answers[(method, path)]` (status, body)."""

    def __init__(self):
        self.requests: list[tuple[str, str, dict]] = []
        self.answers: dict[tuple[str, str], tuple[int, dict]] = {
            ("POST", "/serverapi/campaign/live/lease"): (200, {"key": KEY, "lease_seconds": 60}),
            ("GET", "/serverapi/campaign/live"): (200, LIVE),
        }

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append((request.method, request.url.path, dict(request.url.params)))
        status_code, body = self.answers[(request.method, request.url.path)]
        return httpx.Response(status_code, json=body)


@pytest.fixture
def bot():
    fake = Bot()
    with patch.object(
        dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    ):
        yield fake


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _user(db: AsyncSession, roles: str, status: int = User.STATUS_GUEST):
    user = UserFactory.build(roles=roles, status=status)
    db.add(user)
    await db.commit()
    return user


async def test_the_game_master_opens_the_lease(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")

    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/live/lease", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json() == {"key": KEY, "lease_seconds": 60}
    assert bot.requests == [("POST", "/serverapi/campaign/live/lease", {"key": KEY, "view": "full"})]


async def test_the_game_master_reads_the_live_positions(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    body = resp.json()
    assert body["players"][0]["playerName"] == "Zip"
    assert body["units"][0]["name"] == "u1"
    assert body["units_pass"] == 7
    assert bot.requests == [("GET", "/serverapi/campaign/live", {"key": KEY, "view": "full"})]


@pytest.mark.parametrize(
    ("roles", "view"),
    [
        ("ROLE_USER,ROLE_CAMPAIGN_CONTROLLER", "advanced"),
        ("ROLE_USER,ROLE_CAMPAIGN_ADVANCED,ROLE_CAMPAIGN_CONTROLLER", "advanced"),
        ("ROLE_USER,ROLE_CAMPAIGN_CONTROLLER,ROLE_CAMPAIGN_GAMEMASTER", "full"),
    ],
)
@pytest.mark.parametrize("method", ["POST", "GET"])
async def test_the_controller_asks_the_bot_for_the_advanced_view(
    client: AsyncClient, db_session: AsyncSession, bot, roles, view, method
):
    # GIVEN a bot that says which cut it served
    user = await _user(db_session, roles)
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": view})

    # WHEN
    if method == "POST":
        resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/live/lease", headers=_auth(user))
    else:
        resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN: never `full` for a controller; a game master who is also a controller keeps `full`
    assert resp.status_code == 200
    assert [r[2]["view"] for r in bot.requests] == [view]


@pytest.mark.parametrize("served", [None, "full"])
async def test_a_bot_that_does_not_serve_the_advanced_cut_is_refused_for_the_controller(
    client: AsyncClient, db_session: AsyncSession, bot, served
):
    # GIVEN a bot too old to know `view` (no `view` in its answer: it served `full`), or one that answered `full`
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER")
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, **({"view": served} if served else {})})

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN: nothing of the live tables reaches the controller
    assert resp.status_code == 503
    assert resp.json()["detail"] == {"reason": "bot_outdated"}


@pytest.mark.parametrize("roles", [None, "ROLE_USER", "ROLE_USER,ROLE_CAMPAIGN_ADVANCED", "ROLE_USER,ROLE_ADMIN"])
@pytest.mark.parametrize("method", ["POST lease", "GET live"])
async def test_a_visitor_or_a_guest_is_refused_on_a_private_campaign(
    client: AsyncClient, db_session: AsyncSession, bot, roles, method
):
    # GIVEN
    headers = _auth(await _user(db_session, roles)) if roles else {}

    # WHEN
    if method == "POST lease":
        resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/live/lease", headers=headers)
    else:
        resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=headers)

    # THEN: refused, and the bot never asked
    assert resp.status_code == 403
    assert bot.requests == []


@pytest.mark.parametrize(
    ("status", "private"),
    [(User.STATUS_CADET, True), (User.STATUS_MEMBER, True), (User.STATUS_GUEST, False)],
)
@pytest.mark.parametrize("method", ["POST", "GET"])
async def test_a_base_pilot_reads_the_advanced_live_view(
    client: AsyncClient, db_session: AsyncSession, bot, campaign_privacy, status, private, method
):
    # GIVEN a cadet or a member on a private campaign, any logged-in user on a public one
    campaign_privacy.private = private
    user = await _user(db_session, "ROLE_USER", status=status)
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": "advanced"})

    # WHEN
    if method == "POST":
        resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/live/lease", headers=_auth(user))
    else:
        resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN: the cut of the pilots, never `full`
    assert resp.status_code == 200
    assert [r[2]["view"] for r in bot.requests] == ["advanced"]


async def test_ten_viewers_share_one_bot_read(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN ten members who watch the same campaign at the same time
    user = await _user(db_session, "ROLE_USER", status=User.STATUS_MEMBER)
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": "advanced"})

    # WHEN they all read the live positions at once, then once more within the second
    first = await asyncio.gather(
        *(client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user)) for _ in range(10))
    )
    again = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN: one bot read served the eleven answers
    assert [r.status_code for r in first] == [200] * 10
    assert again.status_code == 200
    assert bot.requests == [("GET", "/serverapi/campaign/live", {"key": KEY, "view": "advanced"})]


async def test_ten_viewers_forward_one_lease(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN ten members who open the map at the same time
    user = await _user(db_session, "ROLE_USER", status=User.STATUS_MEMBER)

    # WHEN they all open the lease
    resp = await asyncio.gather(
        *(client.post(f"/api/dcsbot/campaigns/{KEY}/live/lease", headers=_auth(user)) for _ in range(10))
    )

    # THEN: the bot got one lease
    assert [r.status_code for r in resp] == [200] * 10
    assert [r[:2] for r in bot.requests] == [("POST", "/serverapi/campaign/live/lease")]


async def test_a_failed_read_is_not_shared(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN a bot that fails once
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")
    bot.answers[("GET", "/serverapi/campaign/live")] = (409, {"reason": "server_not_running"})
    failed = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # WHEN it is back, within the same second
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, LIVE)
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN: the second read asks the bot again
    assert failed.status_code == 409
    assert resp.status_code == 200
    assert len(bot.requests) == 2


async def test_a_stopped_server_keeps_the_bots_reason(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")
    bot.answers[("POST", "/serverapi/campaign/live/lease")] = (409, {"reason": "server_not_running"})

    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/live/lease", headers=_auth(user))

    # THEN
    assert resp.status_code == 409
    assert resp.json()["detail"] == {"reason": "server_not_running"}


async def test_a_capture_pushed_drops_the_cached_sitac(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN: the sitac of both views in the cache, and a first live read that sets the refresh mark
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")
    await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))
    dcsbot_service.campaign_live_shared.clear()
    campaign_sitac_cache[(KEY, "full")] = {"sitac": {}}
    campaign_sitac_cache[(KEY, "public")] = {"sitac": {}}
    campaign_sitac_cache[("other@campaign", "full")] = {"sitac": {}}

    # WHEN: the same mark leaves the cache alone, a new one drops this campaign's entries
    await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))
    kept = len(campaign_sitac_cache)
    dcsbot_service.campaign_live_shared.clear()
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "refresh": {"seq": 1, "captures": []}})
    await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN
    assert kept == 3
    assert list(campaign_sitac_cache.keys()) == [("other@campaign", "full")]


async def test_the_sitac_route_still_answers_for_a_key(client: AsyncClient, bot):
    # GIVEN: the live routes take the suffix of a key; the sitac route must keep the whole key
    bot.answers[("GET", "/serverapi/campaign/sitac")] = (
        200,
        {"key": KEY, "view": "public", "sitac": {"zones": []}},
    )

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN
    assert resp.status_code == 200
    assert bot.requests[-1] == ("GET", "/serverapi/campaign/sitac", {"key": KEY, "view": "public"})


WEAPON = {"id": 1, "type": "AGM_88", "category": "missile", "side": "blue", "latitude": 36.5, "longitude": 37.0}


async def test_the_game_master_reads_the_weapons_in_flight(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN the missiles, bombs and rocket salvos in flight (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS)
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": "full", "weapons": [WEAPON]})

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json()["weapons"] == [WEAPON]


@pytest.mark.parametrize(
    "answered, kept",
    [
        # the side the bot cut the tables for: a campaign's is its players' side
        ({"side": "blue"}, [1]),
        ({"side": "red"}, [2]),
        # a bot that does not say it: no weapon, rather than an enemy's
        ({}, []),
        # a bot too old, or a mission outside a campaign, sends none
        ({"side": "blue", "weapons": []}, []),
        ({"side": "blue", "weapons": None}, []),
    ],
)
async def test_the_controller_reads_his_sides_weapons_alone(
    client: AsyncClient, db_session: AsyncSession, bot, answered, kept
):
    # GIVEN a bot that, wrongly, put every weapon in the advanced cut, one of them of no side
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER")
    nobody = {k: v for k, v in WEAPON.items() if k != "side"}
    weapons = [WEAPON, {**WEAPON, "id": 2, "side": "red"}, {**nobody, "id": 3}, "junk"]
    bot.answers[("GET", "/serverapi/campaign/live")] = (
        200,
        {**LIVE, "view": "advanced", "weapons": weapons, **answered},
    )

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN: an enemy shot would give away what he cannot see
    assert resp.status_code == 200
    assert [w["id"] for w in resp.json()["weapons"]] == kept


BULLSEYE = {"blue": {"latitude": 36.5, "longitude": 37.0}, "red": {"latitude": 35.0, "longitude": 38.0}}


async def test_the_game_master_reads_both_bullseyes_of_a_server(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN a mission outside a campaign that says where each side's bullseye is (VMCT FEAT-SITAC-LIVE-GAPS)
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": "full", "bullseye": BULLSEYE})

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json()["bullseye"] == BULLSEYE


@pytest.mark.parametrize(
    "answered, kept",
    [
        ({"side": "blue", "bullseye": BULLSEYE}, {"blue": BULLSEYE["blue"]}),
        ({"side": "red", "bullseye": BULLSEYE}, {"red": BULLSEYE["red"]}),
        # a side without one, a bot that does not say the side, a bot or a mission too old: none
        ({"side": "red", "bullseye": {"blue": BULLSEYE["blue"]}}, None),
        ({"bullseye": BULLSEYE}, None),
        ({"side": "blue", "bullseye": None}, None),
        ({"side": "blue"}, None),
    ],
)
async def test_the_controller_reads_his_sides_bullseye_alone(
    client: AsyncClient, db_session: AsyncSession, bot, answered, kept
):
    # GIVEN a bot that, wrongly, put both bullseyes in the advanced cut
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER")
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": "advanced", **answered})

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json().get("bullseye") == kept


WEATHER = {"qnh_hpa": 1013, "qnh_inhg": 29.92, "clouds": {"coverage": "BKN", "base_ft": 7500}}
AIRFIELDS_WEATHER = [{"id": 22, "weather": {"qnh_hpa": 1013, "runway": "31"}}, {"id": 18, "weather": {"qnh_hpa": 1012}}]


@pytest.mark.parametrize(
    "roles, view",
    [("ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER", "full"), ("ROLE_USER,ROLE_CAMPAIGN_CONTROLLER", "advanced")],
)
async def test_the_weather_of_a_server_reaches_every_reader(
    client: AsyncClient, db_session: AsyncSession, bot, roles, view
):
    # GIVEN a mission outside a campaign that sent its weather and each airfield's (VMCT FEAT-SITAC-LIVE-WEATHER)
    user = await _user(db_session, roles)
    bot.answers[("GET", "/serverapi/campaign/live")] = (
        200,
        {**LIVE, "view": view, "side": "blue", "weather": WEATHER, "airfields_weather": AIRFIELDS_WEATHER},
    )

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN every airfield's weather goes through, whatever its side
    assert resp.status_code == 200
    assert resp.json()["weather"] == WEATHER
    assert resp.json()["airfields_weather"] == AIRFIELDS_WEATHER


async def test_a_mission_without_weather_answers_null(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN a mission built before the weather, or a bot that does not send it yet
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER")
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": "advanced", "weather": None})

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json()["weather"] is None
    assert resp.json().get("airfields_weather") is None

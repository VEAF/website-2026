"""The live map of a server (VMCT FEAT-SITAC-LIVE-ANY-MISSION): any server running a VMCT mission, a campaign or not,
gets the campaign map's real time under the key `server:<bot server name>`; the site asks the bot by `server`, and
the server's privacy is its password in the bot's server list."""

from unittest.mock import patch

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from app.utils.cache import dcsbot_cache
from tests.factories import UserFactory

SERVER = "VEAF Open Training"
KEY = f"server:{SERVER}"
SERVERS = [
    {"name": SERVER, "status": "Running", "password": "", "mission": {"name": "OT Caucasus", "theatre": "Caucasus"}},
    {"name": "VEAF Private", "status": "Running", "password": "secret", "mission": {"name": "Op", "theatre": "Syria"}},
    {"name": "VEAF Stopped", "status": "Shutdown", "password": ""},
]
LIVE = {
    "key": None,
    "server": SERVER,
    "view": "full",
    "side": "blue",
    "lease_seconds_left": 58,
    "players": [{"name": "Viper 1-1", "playerName": "Zip", "coalition": "blue", "latitude": 42, "longitude": 41}],
    "players_age_seconds": 0.4,
    "units": [],
    "units_age_seconds": None,
    "units_pass": None,
    "refresh": {"seq": 0, "age_seconds": None, "captures": []},
    "started": 1765000000,
    "received": True,
}


@pytest.fixture(autouse=True)
def clean():
    dcsbot_cache.clear()
    yield
    dcsbot_cache.clear()


class Bot:
    """A bot that records the requests and answers `answers[(method, path)]` (status, body)."""

    def __init__(self):
        self.requests: list[tuple[str, str, dict]] = []
        self.answers: dict[tuple[str, str], tuple[int, object]] = {
            ("GET", "/serverapi/servers"): (200, SERVERS),
            ("POST", "/serverapi/campaign/live/lease"): (200, {"key": None, "server": SERVER, "lease_seconds": 60}),
            ("GET", "/serverapi/campaign/live"): (200, LIVE),
            ("POST", "/serverapi/campaign/action"): (200, {"key": None, "server": SERVER, "id": "a", "ok": True}),
            ("GET", "/serverapi/campaign/point"): (
                200,
                {"key": None, "server": SERVER, "elevation": 12, "mgrs": "37T", "latitude": 42, "longitude": 41},
            ),
        }

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append((request.method, request.url.path, dict(request.url.params)))
        status_code, body = self.answers[(request.method, request.url.path)]
        return httpx.Response(status_code, json=body)

    def campaign_requests(self) -> list[tuple[str, str, dict]]:
        return [r for r in self.requests if r[1] != "/serverapi/servers"]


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


async def test_a_server_map_is_a_live_only_block_on_the_server_s_map(
    client: AsyncClient, db_session: AsyncSession, bot, campaign_privacy
):
    # GIVEN a public server and a logged-in account, a base pilot there
    campaign_privacy.private = False
    user = await _user(db_session, "ROLE_USER")
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": "advanced"})

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(user))

    # THEN no zone, no front, no economy: the real time alone, on the server's map; the bot is asked for the slots only
    assert resp.status_code == 200
    body = resp.json()
    assert body["key"] == KEY and body["kind"] == "server"
    assert body["server_name"] == SERVER and body["campaign"] == "OT Caucasus" and body["theatre"] == "Caucasus"
    assert body["view"] == "advanced" and body["realtime"] is True and body["action_role"] == "pilot"
    assert body["server_status"] == "Running" and body["stale"] is False
    assert body["sitac"] == {"theatre": "Caucasus", "player_side": "blue", "live_only": True, "zones": []}
    assert [(path, params["slots"]) for _, path, params in bot.campaign_requests()] == [
        ("/serverapi/campaign/live", "true")
    ]


async def test_an_unknown_server_is_404(client: AsyncClient, db_session: AsyncSession, bot):
    # WHEN
    resp = await client.get("/api/dcsbot/campaigns/server:Nope")

    # THEN
    assert resp.status_code == 404
    assert resp.json()["detail"]["reason"] == "unknown_server"


async def test_a_bot_that_does_not_answer_is_503(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    bot.answers[("GET", "/serverapi/servers")] = (500, {})

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN
    assert resp.status_code == 503


async def test_the_lease_and_the_live_table_are_asked_by_server(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")

    # WHEN
    lease = await client.post(f"/api/dcsbot/campaigns/{KEY}/live/lease", headers=_auth(user))
    live = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", headers=_auth(user))

    # THEN
    assert lease.status_code == 200 and live.status_code == 200
    assert live.json()["started"] == 1765000000
    assert bot.campaign_requests() == [
        ("POST", "/serverapi/campaign/live/lease", {"server": SERVER, "view": "full"}),
        ("GET", "/serverapi/campaign/live", {"server": SERVER, "view": "full", "side": "blue"}),
    ]


async def test_an_action_and_a_point_are_asked_by_server(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")

    # WHEN
    action = await client.post(
        f"/api/dcsbot/campaigns/{KEY}/action",
        json={"kind": "marker", "lat": 42, "lon": 41, "text": "_spawn group, name sa6"},
        headers=_auth(user),
    )
    point = await client.get(f"/api/dcsbot/campaigns/{KEY}/point", params={"lat": 42, "lon": 41}, headers=_auth(user))

    # THEN
    assert action.status_code == 200 and point.status_code == 200
    (_, _, action_params), (_, _, point_params) = bot.campaign_requests()
    assert action_params == {"server": SERVER, "user": user.nickname, "role": "game_master"}
    assert point_params["server"] == SERVER and "key" not in point_params


@pytest.mark.parametrize(
    ("server", "private"),
    [(SERVER, False), ("VEAF Private", True), ("Nope", True)],
)
async def test_a_server_is_private_when_it_has_a_password_or_is_unknown(bot, monkeypatch, server, private):
    # GIVEN the real lookup, not the tests' stand-in
    monkeypatch.undo()

    # WHEN / THEN
    assert await dcsbot_service.campaign_is_private(f"server:{server}") is private


async def test_a_server_s_privacy_is_private_when_the_bot_does_not_answer(bot, monkeypatch):
    # GIVEN
    monkeypatch.undo()
    bot.answers[("GET", "/serverapi/servers")] = (500, {})

    # WHEN / THEN
    assert await dcsbot_service.campaign_is_private(KEY) is True

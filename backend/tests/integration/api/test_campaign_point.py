"""DCS's answer for a point of the campaign map (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION): the site relays the user's
campaign role to the bot, which asks the campaign's server for the terrain elevation, the MGRS and the lat/lon."""

from unittest.mock import patch

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from tests.factories import UserFactory

KEY = "foothold2_server@Bouclier de l_Oronte"
ANSWER = {
    "key": KEY,
    "elevation": 384,
    "mgrs": "37S BV 12345 67890",
    "latitude": 36.18066,
    "longitude": 37.22457,
    "theatre": "Syria",
}


class Bot:
    """A bot that records the point requests and answers (status, body)."""

    def __init__(self, status_code: int = 200, body: dict | None = None):
        self.requests: list[dict] = []
        self.status_code = status_code
        self.body = body if body is not None else ANSWER

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert (request.method, request.url.path) == ("GET", "/serverapi/campaign/point")
        self.requests.append(dict(request.url.params))
        return httpx.Response(self.status_code, json=self.body)


@pytest.fixture
def bot():
    fake = Bot()
    with patch.object(
        dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    ):
        yield fake


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _user(db: AsyncSession, roles: str, nickname: str = "Zip", status: int = User.STATUS_GUEST):
    # a guest by default: on a private campaign (the tests' default), only his roles let him act
    user = UserFactory.build(roles=roles, nickname=nickname, status=status)
    db.add(user)
    await db.commit()
    return user


@pytest.mark.parametrize(
    ("roles", "role"),
    [
        ("ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER", "game_master"),
        ("ROLE_USER,ROLE_CAMPAIGN_CONTROLLER", "controller"),
    ],
)
async def test_the_bot_gets_the_point_and_the_users_campaign_role(
    client: AsyncClient, db_session: AsyncSession, bot, roles: str, role: str
):
    # GIVEN
    user = await _user(db_session, roles)

    # WHEN
    resp = await client.get(
        f"/api/dcsbot/campaigns/{KEY}/point", params={"lat": 36.18, "lon": 37.22}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 200
    assert resp.json() == ANSWER
    assert bot.requests == [{"key": KEY, "user": "Zip", "role": role, "lat": "36.18", "lon": "37.22"}]


@pytest.mark.parametrize("status", [User.STATUS_CADET, User.STATUS_MEMBER])
async def test_a_base_pilot_gets_a_point(client: AsyncClient, db_session: AsyncSession, bot, status: int):
    # GIVEN: a cadet or a member, on a private campaign
    user = await _user(db_session, "ROLE_USER", status=status)

    # WHEN
    resp = await client.get(
        f"/api/dcsbot/campaigns/{KEY}/point", params={"lat": 36.18, "lon": 37.22}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 200
    assert bot.requests[0]["role"] == "pilot"


@pytest.mark.parametrize("roles", ["ROLE_USER", "ROLE_USER,ROLE_CAMPAIGN_MAP", "ROLE_USER,ROLE_CAMPAIGN_ADVANCED"])
async def test_a_visitor_gets_no_point_and_the_bot_is_not_asked(
    client: AsyncClient, db_session: AsyncSession, bot, roles: str
):
    # GIVEN
    user = await _user(db_session, roles)

    # WHEN
    resp = await client.get(
        f"/api/dcsbot/campaigns/{KEY}/point", params={"lat": 36.18, "lon": 37.22}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 403
    assert bot.requests == []


async def test_an_anonymous_visitor_gets_no_point(client: AsyncClient, bot):
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/point", params={"lat": 36.18, "lon": 37.22})
    assert resp.status_code == 403
    assert bot.requests == []


async def test_a_point_off_the_globe_is_422(client: AsyncClient, db_session: AsyncSession, bot):
    user = await _user(db_session, "ROLE_USER", status=User.STATUS_MEMBER)
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/point", params={"lat": 95, "lon": 37.22}, headers=_auth(user))
    assert resp.status_code == 422
    assert bot.requests == []


@pytest.mark.parametrize(
    ("status_code", "reason"),
    [
        (409, "server_not_running"),
        (409, "other_theatre"),
        (422, "outside_theatre"),
        (429, "rate_limited"),
        (502, "dcs_error"),
        (504, "no_answer"),
    ],
)
async def test_the_bots_refusal_keeps_its_status_and_reason(
    client: AsyncClient, db_session: AsyncSession, bot, status_code: int, reason: str
):
    # GIVEN
    user = await _user(db_session, "ROLE_USER", status=User.STATUS_MEMBER)
    bot.status_code, bot.body = status_code, {"reason": reason, "detail": "..."}

    # WHEN
    resp = await client.get(
        f"/api/dcsbot/campaigns/{KEY}/point", params={"lat": 36.18, "lon": 37.22}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == status_code
    assert resp.json()["detail"]["reason"] == reason


async def test_an_answer_without_elevation_is_503(client: AsyncClient, db_session: AsyncSession, bot):
    user = await _user(db_session, "ROLE_USER", status=User.STATUS_MEMBER)
    bot.body = {"key": KEY}
    resp = await client.get(
        f"/api/dcsbot/campaigns/{KEY}/point", params={"lat": 36.18, "lon": 37.22}, headers=_auth(user)
    )
    assert resp.status_code == 503

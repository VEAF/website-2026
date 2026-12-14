"""A website user's action in a running campaign (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): the site says whether the user
has the base level on that campaign (VMCT FEAT-CAMPAIGN-SITAC-ACCESS) and gives his Discord id, the bot computes his
level, and the mission decides everything else."""

import json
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
SMOKE = {"kind": "marker", "lat": 42.1, "lon": 41.7, "text": "-smoke, color red"}
ANSWER = {"key": KEY, "id": "abc", "ok": True, "reason": None, "message": "-smoke, color red"}


class Bot:
    """A bot that records the action requests and answers (status, body)."""

    def __init__(self, status_code: int = 200, body: dict | None = None):
        self.requests: list[tuple[dict, dict]] = []
        self.timeouts: list[float | None] = []
        self.status_code = status_code
        self.body = body if body is not None else ANSWER

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert (request.method, request.url.path) == ("POST", "/serverapi/campaign/action")
        self.requests.append((dict(request.url.params), json.loads(request.content)))
        self.timeouts.append(request.extensions.get("timeout", {}).get("read"))
        return httpx.Response(self.status_code, json=self.body)


def _patch(fake: Bot):
    return patch.object(
        dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    )


@pytest.fixture
def bot():
    fake = Bot()
    with _patch(fake):
        yield fake


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _user(
    db: AsyncSession,
    roles: str,
    nickname: str = "Zip",
    status: int = User.STATUS_MEMBER,
    discord_id: str | None = None,
):
    user = UserFactory.build(roles=roles, nickname=nickname, status=status, discord_id=discord_id)
    db.add(user)
    await db.commit()
    return user


@pytest.mark.parametrize(
    ("roles", "status", "role"),
    [
        ("ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER", User.STATUS_GUEST, "game_master"),
        ("ROLE_USER,ROLE_CAMPAIGN_CONTROLLER", User.STATUS_GUEST, "controller"),
        ("ROLE_USER", User.STATUS_MEMBER, "pilot"),
        ("ROLE_USER", User.STATUS_CADET, "pilot"),
        # the obsolete advanced pilot role decides nothing: a member is a pilot, his level comes from Discord
        ("ROLE_USER", User.STATUS_MEMBER, "pilot"),
        ("ROLE_USER,ROLE_CAMPAIGN_ADVANCED,ROLE_CAMPAIGN_GAMEMASTER", User.STATUS_MEMBER, "game_master"),
    ],
)
async def test_the_bot_gets_the_users_campaign_role(
    client: AsyncClient, db_session: AsyncSession, bot, roles: str, status: int, role: str
):
    # GIVEN: a private campaign (the default), a user with no Discord login
    user = await _user(db_session, roles, status=status)

    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=SMOKE, headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json() == ANSWER
    assert bot.requests == [({"key": KEY, "user": "Zip", "role": role}, SMOKE)]


async def test_the_site_waits_longer_than_the_bot_waits_for_the_mission(
    client: AsyncClient, db_session: AsyncSession, bot
):
    # GIVEN: the bot waits 10 s for the mission's answer; giving up first would hide an action already done
    user = await _user(db_session, "ROLE_USER")

    # WHEN
    await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=SMOKE, headers=_auth(user))

    # THEN
    assert bot.timeouts[0] is not None and bot.timeouts[0] > 10.0


@pytest.mark.parametrize("roles", ["ROLE_USER", "ROLE_USER,ROLE_CAMPAIGN_MAP", "ROLE_USER"])
async def test_a_guest_acts_on_nothing_on_a_private_campaign(
    client: AsyncClient, db_session: AsyncSession, bot, roles: str
):
    # GIVEN: neither cadet nor member, on a private campaign
    user = await _user(db_session, roles, status=User.STATUS_GUEST)

    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=SMOKE, headers=_auth(user))

    # THEN
    assert resp.status_code == 403
    assert resp.json()["detail"] == {"reason": "campaign_role_needed"}
    assert bot.requests == []


async def test_a_guest_is_a_pilot_on_a_public_campaign(
    client: AsyncClient, db_session: AsyncSession, bot, campaign_privacy
):
    # GIVEN: a public campaign (its server has no password)
    campaign_privacy.private = False
    user = await _user(db_session, "ROLE_USER", status=User.STATUS_GUEST)

    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=SMOKE, headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert bot.requests[0][0]["role"] == "pilot"
    assert campaign_privacy.asked == [KEY]


async def test_the_bot_gets_the_users_discord_id(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN: a member who logs in with Discord: the bot reads his level in the in-game table
    user = await _user(db_session, "ROLE_USER", discord_id="123456789012345678")

    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=SMOKE, headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert bot.requests[0][0] == {"key": KEY, "user": "Zip", "role": "pilot", "discord_id": "123456789012345678"}


async def test_an_anonymous_visitor_acts_on_nothing(client: AsyncClient, bot):
    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=SMOKE)

    # THEN
    assert resp.status_code == 403
    assert bot.requests == []


async def test_only_the_actions_fields_reach_the_bot(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN a body with a level and a role of its own
    user = await _user(db_session, "ROLE_USER")
    body = {"kind": "campaign", "action": "buy", "item": "cap", "target": "Kutaisi", "level": 90, "role": "game_master"}

    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=body, headers=_auth(user))

    # THEN the site's role stands, and the level never leaves the site
    assert resp.status_code == 200
    params, sent = bot.requests[0]
    assert params["role"] == "pilot"
    assert sent == {"kind": "campaign", "action": "buy", "item": "cap", "target": "Kutaisi"}


async def test_a_body_that_is_no_action_is_refused(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = await _user(db_session, "ROLE_USER")

    # WHEN
    resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json={"kind": "nuke"}, headers=_auth(user))

    # THEN
    assert resp.status_code == 422
    assert bot.requests == []


@pytest.mark.parametrize(
    ("status_code", "reason"),
    [
        (403, "forbidden"),
        (404, "unknown_campaign"),
        (409, "server_not_running"),
        (422, "bad_request"),
        (429, "rate_limited"),
        (504, "no_answer"),
    ],
)
async def test_the_bots_refusal_keeps_its_status_and_reason(
    client: AsyncClient, db_session: AsyncSession, status_code: int, reason: str
):
    # GIVEN
    user = await _user(db_session, "ROLE_USER")
    fake = Bot(status_code, {"reason": reason, "detail": "..."})

    # WHEN
    with _patch(fake):
        resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=SMOKE, headers=_auth(user))

    # THEN
    assert resp.status_code == status_code
    assert resp.json()["detail"] == {"reason": reason}


async def test_a_refusal_of_the_mission_is_an_answer(client: AsyncClient, db_session: AsyncSession):
    # GIVEN the mission refused: the bot answers 200 with ok false
    user = await _user(db_session, "ROLE_USER")
    refused = {**ANSWER, "ok": False, "reason": "level", "message": "Commande refusée : niveau insuffisant"}
    fake = Bot(200, refused)

    # WHEN
    with _patch(fake):
        resp = await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=SMOKE, headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json() == refused

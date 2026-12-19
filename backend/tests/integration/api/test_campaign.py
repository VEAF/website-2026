"""Campaign map: the view follows the highest campaign role, the bot's errors keep their reason, Discord roles map to the role ladder."""

from unittest.mock import patch

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from httpx import AsyncClient
from jose import jwt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.config import settings
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from app.services import discord_role_sync
from app.services.discord_roles import DiscordUnavailableError
from app.utils.cache import campaign_list_cache, campaign_sitac_cache
from tests.factories import AdminFactory, ServerFactory, UserFactory

KEY = "foothold2_server@Bouclier de l_Oronte"
PUBLIC = {"theatre": "Syria", "campaign": "Bouclier", "zones": [{"name": "Minakh", "owner": "blue"}]}
FULL = {**PUBLIC, "players": [{"playerName": "Zip"}], "support": []}


def _envelope(view: str, **extra) -> dict:
    return {
        "key": KEY,
        "server_name": "VEAF - Foothold 2",
        "campaign": "Bouclier",
        "theatre": "Syria",
        "kind": "veaf",
        "view": view,
        "updated_at": "2026-12-05T10:00:00+00:00",
        "age_seconds": 42.0,
        "stale": False,
        "server_status": "Running",
        "sitac": FULL if view == "full" else PUBLIC,
        **extra,
    }


@pytest.fixture(autouse=True)
def clean_caches():
    campaign_sitac_cache.clear()
    campaign_list_cache.clear()
    yield
    campaign_sitac_cache.clear()
    campaign_list_cache.clear()


@pytest.fixture
def bot():
    """The bot's /campaign/sitac: records the views asked and answers in that view."""
    asked: list[tuple[str, str]] = []

    async def fake(path: str, params: dict | None = None):
        if path == "sitac":
            asked.append((params["key"], params["view"]))
            return _envelope(params["view"])
        return [{"key": KEY, "server_name": "VEAF - Foothold 2", "campaign": "Bouclier", "kind": "veaf"}]

    with patch.object(dcsbot_service, "_campaign_get", new=fake):
        yield asked


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _save(db: AsyncSession, *objs):
    for obj in objs:
        db.add(obj)
    await db.commit()


async def test_anonymous_gets_the_public_view(client: AsyncClient, bot):
    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN
    assert resp.status_code == 200
    body = resp.json()
    assert body["view"] == "public"
    assert "players" not in body["sitac"]
    assert bot == [(KEY, "public")]


async def test_a_guest_gets_the_public_view_of_a_private_campaign(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN: a logged-in account that is neither cadet nor member, on a private campaign (the default)
    user = UserFactory.build(status=User.STATUS_GUEST)
    await _save(db_session, user)

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(user))

    # THEN
    assert resp.json()["view"] == "public"
    assert bot == [(KEY, "public")]


async def test_admin_without_the_role_gets_the_public_view(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN: the gate is the base level or the role itself, ROLE_ADMIN does not imply them
    admin = AdminFactory.build(status=User.STATUS_GUEST)
    await _save(db_session, admin)

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(admin))

    # THEN
    assert resp.json()["view"] == "public"


async def test_game_master_gets_the_full_view(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = UserFactory.build(roles="ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")
    await _save(db_session, user)

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(user))

    # THEN
    body = resp.json()
    assert body["view"] == "full"
    assert body["sitac"]["players"] == [{"playerName": "Zip"}]
    assert bot == [(KEY, "full")]


async def test_visitor_query_string_cannot_widen_the_view(client: AsyncClient, bot):
    # WHEN: an anonymous visitor asks for the full view
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}?view=full")

    # THEN
    assert resp.json()["view"] == "public"
    assert bot == [(KEY, "public")]


async def test_role_only_in_the_token_does_not_grant_the_full_view(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN: a token that claims the role while the account does not hold it
    user = UserFactory.build(status=User.STATUS_GUEST)
    await _save(db_session, user)
    headers = {"Authorization": f"Bearer {create_access_token(user.id, ['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'])}"}

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=headers)

    # THEN
    assert resp.json()["view"] == "public"


def _token(user_id: int, *, minutes: int, kind: str = "access") -> str:
    payload = {"sub": str(user_id), "roles": [], "exp": datetime.now(UTC) + timedelta(minutes=minutes), "type": kind}
    return jwt.encode(payload, settings.JWT_SECRET.get_secret_value(), algorithm=settings.JWT_ALGORITHM)


async def _game_master(db: AsyncSession):
    user = UserFactory.build(roles="ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")
    await _save(db, user)
    return user


@pytest.mark.parametrize("which", ["expired", "garbage", "refresh_token", "unknown_user"])
async def test_a_bad_token_is_a_401_not_a_silent_public_view(client: AsyncClient, db_session: AsyncSession, bot, which):
    # GIVEN: the full-screen tab of a game master, 15 minutes later (or any token the server cannot honour)
    user = await _game_master(db_session)
    token = {
        "expired": _token(user.id, minutes=-1),
        "garbage": "not-a-jwt",
        "refresh_token": _token(user.id, minutes=60, kind="refresh"),
        "unknown_user": _token(987654, minutes=15),
    }[which]

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers={"Authorization": f"Bearer {token}"})

    # THEN: a 401 the client's interceptor refreshes, and the bot was never asked for a lower view
    assert resp.status_code == 401
    assert bot == []


async def test_a_disabled_account_with_a_valid_token_is_a_401(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = UserFactory.build(roles="ROLE_CAMPAIGN_GAMEMASTER", disabled=True)
    await _save(db_session, user)

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(user))

    # THEN
    assert resp.status_code == 401


async def test_no_token_stays_anonymous_and_public(client: AsyncClient, bot):
    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN
    assert resp.status_code == 200
    assert resp.json()["view"] == "public"


async def test_a_fresh_token_after_refresh_gives_the_full_view_back(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN: the expired token is refused, then the refreshed one is sent
    user = await _game_master(db_session)
    stale = {"Authorization": f"Bearer {_token(user.id, minutes=-1)}"}
    expired = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=stale)

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(user))

    # THEN
    assert expired.status_code == 401
    assert resp.json()["view"] == "full"


async def test_the_campaign_list_keeps_answering_with_a_stale_token(client: AsyncClient, bot):
    # WHEN: the list needs no user at all
    resp = await client.get("/api/dcsbot/campaigns", headers={"Authorization": "Bearer not-a-jwt"})

    # THEN
    assert resp.status_code == 200


async def test_views_are_cached_apart(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    member = UserFactory.build(roles="ROLE_CAMPAIGN_GAMEMASTER")
    await _save(db_session, member)

    # WHEN: the member then a visitor ask, then the visitor again
    await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(member))
    anonymous = await client.get(f"/api/dcsbot/campaigns/{KEY}")
    await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN: one call per view, and the visitor never receives the cached full block
    assert bot == [(KEY, "full"), (KEY, "public")]
    assert "players" not in anonymous.json()["sitac"]


async def test_stale_fields_are_passed_through(client: AsyncClient):
    # GIVEN
    async def fake(path, params=None):
        return _envelope("public", stale=True, age_seconds=7200.0, server_status="Shutdown")

    # WHEN
    with patch.object(dcsbot_service, "_campaign_get", new=fake):
        body = (await client.get(f"/api/dcsbot/campaigns/{KEY}")).json()

    # THEN
    assert body["stale"] is True
    assert body["age_seconds"] == 7200.0
    assert body["server_status"] == "Shutdown"
    assert body["updated_at"] == "2026-12-05T10:00:00+00:00"


def _bot_answers(status_code: int, json=None):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, json=json)

    return patch.object(dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))


@pytest.mark.parametrize(
    ("bot_status", "bot_body", "status_code", "reason"),
    [
        (404, {"reason": "unknown_campaign"}, 404, "unknown_campaign"),
        (404, {"detail": {"reason": "no_sitac_block"}}, 404, "no_sitac_block"),
        (404, None, 404, "unknown_campaign"),
        (503, {"reason": "state_missing"}, 503, "state_missing"),
        (503, {"reason": "state_unreadable"}, 503, "state_unreadable"),
        (500, None, 503, "bot_error"),
        (403, None, 503, "bot_error"),
    ],
)
async def test_bot_errors_keep_their_status_and_reason(client: AsyncClient, bot_status, bot_body, status_code, reason):
    # WHEN
    with _bot_answers(bot_status, bot_body):
        resp = await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN
    assert resp.status_code == status_code
    assert resp.json()["detail"] == {"reason": reason}
    if status_code == 503:
        assert resp.headers["retry-after"] == "5"


async def test_unreachable_bot_is_a_503(client: AsyncClient):
    # GIVEN
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    # WHEN
    with patch.object(dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler))):
        resp = await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN
    assert resp.status_code == 503
    assert resp.json()["detail"] == {"reason": "bot_unreachable"}


async def test_errors_are_not_cached(client: AsyncClient):
    # GIVEN: a first call fails, the next one works
    with _bot_answers(503, {"reason": "state_missing"}):
        assert (await client.get(f"/api/dcsbot/campaigns/{KEY}")).status_code == 503

    # WHEN
    with _bot_answers(200, _envelope("public")):
        resp = await client.get(f"/api/dcsbot/campaigns/{KEY}")

    # THEN
    assert resp.status_code == 200


async def test_list_adds_the_website_server_label(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    await _save(db_session, ServerFactory.build(name="Foothold 2", dcsbot_name="VEAF - Foothold 2"))

    # WHEN
    resp = await client.get("/api/dcsbot/campaigns")

    # THEN
    assert resp.status_code == 200
    [campaign] = resp.json()["campaigns"]
    assert campaign["key"] == KEY
    assert campaign["server_label"] == "Foothold 2"


# --- Role ladder: visitor < advanced pilot < game master ---

UNIT = {
    "side": "red",
    "kind": "convoy",
    "type": "BTR-80",
    "group": "Convoi 1",
    "lat": 36.19,
    "lon": 37.16,
    "mgrs": "37S BA 12345 67890",
    "zone": "Minakh",
    "detected": True,
    "route": [[36.19, 37.16], [36.2, 37.2]],
}
SIDE_SUPPLY = {"stock": 10, "per_hour": 2, "factories": [], "routes": [], "deliveries": []}
RICH = {
    **PUBLIC,
    "units": [UNIT, {**UNIT, "side": "blue", "group": "Convoi 2"}],
    "sides": {"blue": {"resources": 6177, "credits": 3263}, "red": {"resources": 205, "credits": 10}},
    "supply": {"blue": SIDE_SUPPLY, "red": SIDE_SUPPLY},
}


@pytest.fixture
def rich_bot():
    """A bot that answers the richest block whatever the view: the site must not rely on the bot alone."""
    asked: list[str] = []

    async def fake(path: str, params: dict | None = None):
        asked.append(params["view"])
        return {**_envelope(params["view"]), "sitac": RICH}

    with patch.object(dcsbot_service, "_campaign_get", new=fake):
        yield asked


async def _get_as(client: AsyncClient, db: AsyncSession, roles: str | None, status: int = User.STATUS_MEMBER) -> dict:
    headers = {}
    if roles is not None:
        user = UserFactory.build(roles=roles, status=status)
        await _save(db, user)
        headers = _auth(user)
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=headers)
    assert resp.status_code == 200
    return resp.json()


@pytest.mark.parametrize("roles", [None, "ROLE_USER", "ROLE_USER,ROLE_CAMPAIGN_MAP"])
async def test_visitor_never_receives_units_or_red_resources(
    client: AsyncClient, db_session: AsyncSession, rich_bot, roles
):
    # WHEN: an anonymous visitor, a guest, and a guest holding the visitor role, on a private campaign
    body = await _get_as(client, db_session, roles, status=User.STATUS_GUEST)

    # THEN: the bot is asked for `public`, and units, supply and red are gone even though the bot sent them
    assert rich_bot == ["public"]
    assert body["view"] == "public"
    assert "units" not in body["sitac"]
    assert "supply" not in body["sitac"]
    assert list(body["sitac"]["sides"]) == ["blue"]


@pytest.mark.parametrize(
    "query", ["?fullscreen", "?fullscreen=1&view=full", "?view=advanced&role=ROLE_CAMPAIGN_GAMEMASTER"]
)
async def test_full_screen_map_query_grants_nothing_more(client: AsyncClient, rich_bot, query):
    # WHEN: the full-screen map (or anything else the browser adds) asks with extra query parameters
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}{query}")

    # THEN: the server still picks the view, and the public block carries neither units nor supply
    body = resp.json()
    assert rich_bot == ["public"]
    assert body["view"] == "public"
    assert "units" not in body["sitac"]
    assert "supply" not in body["sitac"]


async def test_a_base_pilot_receives_units_and_not_red_resources(
    client: AsyncClient, db_session: AsyncSession, rich_bot
):
    # WHEN: a member, on a private campaign
    body = await _get_as(client, db_session, "ROLE_USER")

    # THEN
    assert rich_bot == ["advanced"]
    assert body["view"] == "advanced"
    assert body["sitac"]["units"] == RICH["units"]
    assert list(body["sitac"]["sides"]) == ["blue"]
    assert body["sitac"]["sides"]["blue"] == {"resources": 6177, "credits": 3263}
    assert list(body["sitac"]["supply"]) == ["blue"]


async def test_game_master_receives_everything(client: AsyncClient, db_session: AsyncSession, rich_bot):
    # WHEN
    body = await _get_as(client, db_session, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")

    # THEN
    assert rich_bot == ["full"]
    assert body["view"] == "full"
    assert body["sitac"] == RICH


# VMCT FEAT-CAMPAIGN-SITAC-ACCESS 03: who sees, watches in real time and acts, on a private and a public campaign.
# (status, roles) -> (view, realtime, action_role, join); None for the status is an anonymous visitor.
GUEST, CADET, MEMBER = User.STATUS_GUEST, User.STATUS_CADET, User.STATUS_MEMBER
PUBLIC_VISITOR = ("public", False, None, "register")
LEFT_OUT = ("public", False, None, "join")
PILOT = ("advanced", True, "pilot", None)
CONTROLLER = ("advanced", True, "controller", None)
GAME_MASTER = ("full", True, "game_master", None)
ACCESS_TABLE = [
    # who                                  private campaign  public campaign
    # an anonymous visitor: join the VEAF on a private campaign (signing up gives nothing there), sign up on a public one
    ((None, None), LEFT_OUT, PUBLIC_VISITOR),
    ((GUEST, "ROLE_USER"), LEFT_OUT, PILOT),
    ((User.STATUS_UNKNOWN, "ROLE_USER"), LEFT_OUT, PILOT),
    ((GUEST, "ROLE_USER,ROLE_ADMIN"), LEFT_OUT, PILOT),
    ((GUEST, "ROLE_USER,ROLE_CAMPAIGN_MAP"), LEFT_OUT, PILOT),
    # the obsolete advanced pilot role gives nothing any more: the Discord roles do, through the bot
    ((GUEST, "ROLE_USER,ROLE_CAMPAIGN_ADVANCED"), LEFT_OUT, PILOT),
    ((CADET, "ROLE_USER"), PILOT, PILOT),
    ((MEMBER, "ROLE_USER"), PILOT, PILOT),
    ((User.STATUS_PRESIDENT, "ROLE_USER"), PILOT, PILOT),
    ((GUEST, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER"), CONTROLLER, CONTROLLER),
    ((MEMBER, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER"), CONTROLLER, CONTROLLER),
    ((GUEST, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER"), GAME_MASTER, GAME_MASTER),
    ((MEMBER, "ROLE_CAMPAIGN_CONTROLLER,ROLE_CAMPAIGN_GAMEMASTER"), GAME_MASTER, GAME_MASTER),
]


@pytest.mark.parametrize("private", [True, False], ids=["private", "public"])
@pytest.mark.parametrize(("who", "on_private", "on_public"), ACCESS_TABLE)
async def test_the_access_table_by_campaign(
    client: AsyncClient, db_session: AsyncSession, rich_bot, campaign_privacy, private, who, on_private, on_public
):
    # GIVEN
    campaign_privacy.private = private
    status, roles = who

    # WHEN
    body = (
        await _get_as(client, db_session, roles, status=status)
        if status is not None
        else await _get_as(client, db_session, None)
    )

    # THEN: the view asked of the bot, and what the page is told
    view, realtime, role, join = on_private if private else on_public
    assert rich_bot == [view]
    assert (body["view"], body["realtime"], body["action_role"], body["join"]) == (view, realtime, role, join)
    assert body["private"] is private


@pytest.mark.parametrize(
    ("status", "roles", "private", "radio"),
    [
        (None, None, False, False),
        (GUEST, "ROLE_USER", True, False),
        (GUEST, "ROLE_USER", False, True),
        (CADET, "ROLE_USER", True, True),
        (MEMBER, "ROLE_USER", True, True),
        (GUEST, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER", True, False),
        (GUEST, "ROLE_USER,ROLE_RADIO_LISTEN", True, True),
        (GUEST, "ROLE_USER,ROLE_ADMIN", True, True),
    ],
)
async def test_the_map_says_whether_its_servers_radio_is_open(
    client: AsyncClient, db_session: AsyncSession, rich_bot, campaign_privacy, status, roles, private, radio
):
    # GIVEN
    campaign_privacy.private = private

    # WHEN
    body = (
        await _get_as(client, db_session, roles, status=status) if status else await _get_as(client, db_session, None)
    )

    # THEN: the radio's own rule, as on the radio page
    assert body["radio"] is radio


async def test_advanced_and_game_master_do_not_share_the_cache(client: AsyncClient, db_session: AsyncSession, rich_bot):
    # WHEN: the game master asks first, then a base pilot
    await _get_as(client, db_session, "ROLE_CAMPAIGN_GAMEMASTER")
    advanced = await _get_as(client, db_session, "ROLE_USER")

    # THEN: one bot call per view, and the cached full block still holds red
    assert rich_bot == ["full", "advanced"]
    assert "red" not in advanced["sitac"]["sides"]
    assert "red" in campaign_sitac_cache[(KEY, "full")]["sitac"]["sides"]


@pytest.mark.parametrize("roles", ["ROLE_CAMPAIGN_ADVANCED", "ROLE_CAMPAIGN_GAMEMASTER"])
async def test_absent_keys_do_not_break_the_answer(client: AsyncClient, db_session: AsyncSession, bot, roles):
    # GIVEN: the bot's block has no units, no supply and no sides yet (before VMCT writes them)
    # WHEN
    body = await _get_as(client, db_session, roles)

    # THEN
    assert body["sitac"]["zones"] == PUBLIC["zones"]
    assert "units" not in body["sitac"]


async def test_odd_lua_tables_are_kept_as_they_come(client: AsyncClient, db_session: AsyncSession):
    # GIVEN: an empty Lua table is sent as `[]`
    async def fake(path, params=None):
        return {**_envelope("advanced"), "sitac": {**PUBLIC, "units": [], "sides": [], "supply": []}}

    # WHEN
    with patch.object(dcsbot_service, "_campaign_get", new=fake):
        body = await _get_as(client, db_session, "ROLE_CAMPAIGN_ADVANCED")

    # THEN
    assert body["sitac"]["units"] == []
    assert body["sitac"]["sides"] == []


RED_CAMPAIGN = {**RICH, "player_side": "red"}


@pytest.mark.parametrize(
    ("view", "sides", "supply"),
    [("public", ["red"], None), ("advanced", ["red"], ["red"]), ("full", ["blue", "red"], ["blue", "red"])],
)
def test_a_red_campaign_keeps_the_red_side(view, sides, supply):
    # GIVEN: the players fly red (`player_side` written by VMCT)
    from app.services.campaign_view import restrict_sitac

    # WHEN
    out = restrict_sitac(RED_CAMPAIGN, view)

    # THEN: the players' side is the one kept below the game master
    assert sorted(out["sides"]) == sides
    assert (sorted(out["supply"]) if "supply" in out else None) == supply
    assert out["player_side"] == "red"


@pytest.mark.parametrize(("view", "kept"), [("public", False), ("advanced", False), ("full", True)])
def test_only_the_game_master_sees_why_a_zone_is_awake(view, kept):
    # GIVEN: VMCT writes why the dormancy keeps a zone awake (FEAT-CAMPAIGN-SITAC-PARITY 05)
    from app.services.campaign_view import restrict_sitac

    block = {**RICH, "zones": [{"name": "Minakh", "awake": True, "wake_reason": "player"}, {"name": "Tabqa"}]}

    # WHEN
    out = restrict_sitac(block, view)

    # THEN: the reason stays in the full view only, the zones and the cached input are untouched otherwise
    assert ("wake_reason" in out["zones"][0]) is kept
    assert [z["name"] for z in out["zones"]] == ["Minakh", "Tabqa"]
    assert block["zones"][0]["wake_reason"] == "player"


@pytest.mark.parametrize(("view", "kept"), [("public", False), ("advanced", False), ("full", True)])
def test_the_impacts_leave_in_the_full_view_only(view, kept):
    # GIVEN: VMCT writes where the weapons of the running mission ended (FEAT-CAMPAIGN-SITAC-WEAPONS), the game master's
    from app.services.campaign_view import restrict_sitac

    block = {**RICH, "impacts": [{"type": "AGM_88", "category": "missile", "side": "blue", "lat": 36.4, "lon": 37.1}]}

    # WHEN
    out = restrict_sitac(block, view)

    # THEN: a pilot or a visitor never receives them, whatever the bot answered; the cached block keeps them
    assert ("impacts" in out) is kept
    assert "impacts" in block


@pytest.mark.parametrize(("view", "kept"), [("public", False), ("advanced", True), ("full", True)])
def test_the_order_of_a_game_masters_task_leaves_from_the_advanced_view_up(view, kept):
    # GIVEN: the players' board, with a free task whose title is made of its order
    from app.services.campaign_view import restrict_sitac

    attack = {"id": 1, "kind": "attack", "title": "Attack Aleppo", "zone": "Aleppo", "reward": 250}
    free = {"id": 2, "kind": "free", "title": "Escort (80 cr.)", "text": "Escort", "target": [36.4, 37.0], "reward": 80}
    block = {**RICH, "missions": [attack, free]}

    # WHEN
    out = restrict_sitac(block, view)

    # THEN: a visitor sees the task listed, not what it says nor where, whatever the bot answered
    assert out["missions"] == [attack, free if kept else {"id": 2, "kind": "free", "reward": 80}]
    assert block["missions"][1]["text"] == "Escort"


@pytest.mark.parametrize(("view", "kept"), [("public", False), ("advanced", True), ("full", True)])
def test_the_losses_leave_from_the_advanced_view_up(view, kept):
    # GIVEN: VMCT writes the destroyed units (FEAT-CAMPAIGN-SITAC-LOSSES), the bot filters them per view
    from app.services.campaign_view import restrict_sitac

    block = {**RICH, "losses": [{"side": "red", "kind": "garrison", "type": "T-72B", "lat": 36.4, "lon": 37.1}]}

    # WHEN
    out = restrict_sitac(block, view)

    # THEN: a visitor never receives them, whatever the bot answered
    assert ("losses" in out) is kept
    assert "losses" in block


@pytest.mark.parametrize(
    ("view", "player_side", "assaults", "bans"),
    [
        ("public", "blue", ["blue"], False),
        ("advanced", "blue", ["blue"], False),
        ("advanced", "red", ["red"], False),
        ("full", "blue", ["blue", "red"], True),
    ],
)
def test_below_the_game_master_a_zone_keeps_its_players_assaults_and_no_ban(view, player_side, assaults, bans):
    # GIVEN: VMCT writes the end of each campaign timer on a zone (FEAT-CAMPAIGN-REX-FEEDBACK-2026-12-12 08)
    from app.services.campaign_view import restrict_sitac

    zone = {
        "name": "Minakh",
        "capture_ends": 4100,
        "rebuilt_at": 6400,
        "rebuild_kind": "depot",
        "assaults": [{"side": "blue", "from": "Tabqa", "at": 4600}, {"side": "red", "from": "Aleppo", "at": 4300}],
        "bans": [{"kind": "convoy", "side": "red", "ends": 7600}],
    }
    block = {**RICH, "player_side": player_side, "zones": [zone, {"name": "Tabqa", "assaults": "odd"}]}

    # WHEN
    out = restrict_sitac(block, view)

    # THEN: the capture and the rebuild stay in every view, the assaults of the players' side only below the game
    # master, the bans in the full view only; the cached input is untouched
    first = out["zones"][0]
    assert (first["capture_ends"], first["rebuilt_at"], first["rebuild_kind"]) == (4100, 6400, "depot")
    assert [a["side"] for a in first["assaults"]] == assaults
    assert ("bans" in first) is bans
    assert len(block["zones"][0]["assaults"]) == 2 and "bans" in block["zones"][0]


@pytest.mark.parametrize("player_side", [None, "green", "", 3])
def test_no_or_unknown_player_side_reads_as_blue(player_side):
    # GIVEN: an older block, or a value the site does not know
    from app.services.campaign_view import restrict_sitac

    block = dict(RICH) if player_side is None else {**RICH, "player_side": player_side}

    # WHEN
    out = restrict_sitac(block, "advanced")

    # THEN
    assert list(out["sides"]) == ["blue"]
    assert list(out["supply"]) == ["blue"]


async def test_restricting_a_block_does_not_change_the_cached_one():
    # GIVEN
    from app.services.campaign_view import restrict_sitac

    # WHEN
    restrict_sitac(RICH, "public")

    # THEN
    assert "units" in RICH
    assert "supply" in RICH
    assert "red" in RICH["sides"]


async def test_three_campaign_roles_are_mappable_one_row_per_discord_role(
    client: AsyncClient, db_session: AsyncSession
):
    # GIVEN
    admin = AdminFactory.build()
    await _save(db_session, admin)
    wanted = [
        ("111111111111111111", "ROLE_CAMPAIGN_MAP"),
        ("222222222222222222", "ROLE_CAMPAIGN_ADVANCED"),
        ("333333333333333333", "ROLE_CAMPAIGN_GAMEMASTER"),
        ("444444444444444444", "ROLE_CAMPAIGN_ADVANCED"),  # a second Discord role, same site role
    ]

    # WHEN
    codes = [
        (
            await client.post(
                "/api/admin/discord-roles",
                json={"discord_role_id": role_id, "role": role},
                headers=_auth(admin),
            )
        ).status_code
        for role_id, role in wanted
    ]

    # THEN: no schema change was needed
    assert codes == [201, 201, 201, 201]


async def test_sync_grants_each_role_of_the_ladder_and_a_user_may_hold_several(db_session: AsyncSession, discord):
    # GIVEN: two Discord roles held, mapped to two rungs
    members, _ = discord
    user = UserFactory.build(discord_id="42")
    await _save(db_session, user)
    await _map(db_session, "111111111111111111", "ROLE_CAMPAIGN_MAP")
    await _map(db_session, "222222222222222222", "ROLE_CAMPAIGN_ADVANCED")
    await _map(db_session, "333333333333333333", "ROLE_CAMPAIGN_GAMEMASTER")
    members["42"] = {"111111111111111111", "222222222222222222"}

    # WHEN
    await discord_role_sync.sync_user_roles(db_session, user)

    # THEN: both rungs held; the third is managed and not held
    assert user.has_role("ROLE_CAMPAIGN_MAP")
    assert user.has_role("ROLE_CAMPAIGN_ADVANCED")
    assert not user.has_role("ROLE_CAMPAIGN_GAMEMASTER")


# --- Discord roles -> ROLE_CAMPAIGN_MAP ---

ROLE_ID = "111111111111111111"


@pytest.fixture
def discord(monkeypatch):
    """Simulated Discord: {discord_id: set of role ids}; a missing id is not on the server."""
    members: dict[str, set[str]] = {}
    state = {"down": False}

    async def fake_ids(discord_id: str):
        if state["down"]:
            raise DiscordUnavailableError("simulated outage")
        return frozenset(members.get(discord_id, set()))

    monkeypatch.setattr(discord_role_sync, "get_member_role_ids", fake_ids)
    return members, state


async def _map(db: AsyncSession, role_id: str = ROLE_ID, role: str = "ROLE_CAMPAIGN_MAP"):
    await _save(db, DiscordRoleMapping(discord_role_id=role_id, label="Pilote", role=role))


async def test_sync_grants_the_role_to_a_member_holding_the_discord_role(db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    user = UserFactory.build(discord_id="42")
    await _save(db_session, user)
    await _map(db_session)
    members["42"] = {ROLE_ID}

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is True
    assert user.has_role("ROLE_CAMPAIGN_MAP")
    assert user.has_role("ROLE_USER")


async def test_sync_removes_the_role_when_the_discord_role_is_lost(db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    user = UserFactory.build(discord_id="42", roles="ROLE_USER,ROLE_RECRUITER,ROLE_CAMPAIGN_MAP")
    await _save(db_session, user)
    await _map(db_session)
    members["42"] = set()

    # WHEN
    await discord_role_sync.sync_user_roles(db_session, user)

    # THEN: only the Discord-managed role goes
    assert not user.has_role("ROLE_CAMPAIGN_MAP")
    assert user.has_role("ROLE_RECRUITER")


async def test_sync_keeps_a_hand_given_role_when_no_mapping_manages_it(db_session: AsyncSession, discord):
    # GIVEN: no row in the table, the admin gave the role by hand
    user = UserFactory.build(discord_id="42", roles="ROLE_USER,ROLE_CAMPAIGN_MAP")
    await _save(db_session, user)

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is False
    assert user.has_role("ROLE_CAMPAIGN_MAP")


async def test_sync_leaves_a_user_without_discord_id_alone(db_session: AsyncSession, discord):
    # GIVEN
    user = UserFactory.build(roles="ROLE_USER,ROLE_CAMPAIGN_MAP")
    await _save(db_session, user)
    await _map(db_session)

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is False
    assert user.has_role("ROLE_CAMPAIGN_MAP")


async def test_discord_outage_never_removes_a_role(db_session: AsyncSession, discord):
    # GIVEN
    _, state = discord
    state["down"] = True
    user = UserFactory.build(discord_id="42", roles="ROLE_USER,ROLE_CAMPAIGN_MAP")
    await _save(db_session, user)
    await _map(db_session)

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is False
    assert user.has_role("ROLE_CAMPAIGN_MAP")


async def test_login_syncs_the_roles(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    user = UserFactory.build(discord_id="42")
    await _save(db_session, user)
    await _map(db_session)
    members["42"] = {ROLE_ID}

    # WHEN
    resp = await client.post("/api/auth/login", json={"email": user.email, "password": "password123"})

    # THEN
    assert resp.status_code == 200
    await db_session.refresh(user)
    assert user.has_role("ROLE_CAMPAIGN_MAP")


async def test_sync_all_users(db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    gains = UserFactory.build(discord_id="1")
    loses = UserFactory.build(discord_id="2", roles="ROLE_USER,ROLE_CAMPAIGN_MAP")
    await _save(db_session, gains, loses)
    await _map(db_session)
    members["1"] = {ROLE_ID}

    # WHEN
    changed = await discord_role_sync.sync_all_users(db_session)

    # THEN
    assert changed == 2
    assert gains.has_role("ROLE_CAMPAIGN_MAP")
    assert not loses.has_role("ROLE_CAMPAIGN_MAP")


# --- « Invité »: the virtual Discord role every user holds ---

GUEST = discord_role_sync.GUEST_ROLE_ID


async def test_guest_mapping_reaches_a_member_with_no_discord_role(db_session: AsyncSession, discord):
    # GIVEN a Discord member holding no Discord role
    members, _ = discord
    user = UserFactory.build(discord_id="42", roles="ROLE_USER")
    await _save(db_session, user)
    await _map(db_session, role_id=GUEST, role="ROLE_RADIO_LISTEN")
    members["42"] = set()

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is True
    assert user.has_role("ROLE_RADIO_LISTEN")


async def test_guest_mapping_adds_to_the_real_discord_roles(db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    user = UserFactory.build(discord_id="42", roles="ROLE_USER")
    await _save(db_session, user)
    await _map(db_session)
    await _map(db_session, role_id=GUEST, role="ROLE_RADIO_LISTEN")
    members["42"] = {ROLE_ID}

    # WHEN
    await discord_role_sync.sync_user_roles(db_session, user)

    # THEN both
    assert user.has_role("ROLE_CAMPAIGN_MAP")
    assert user.has_role("ROLE_RADIO_LISTEN")


async def test_guest_role_comes_and_goes_with_its_mapping_for_a_user_without_discord(db_session: AsyncSession, discord):
    # GIVEN a user who never linked Discord, with roles given by hand: one a Discord role also manages, one not
    user = UserFactory.build(roles="ROLE_USER,ROLE_RECRUITER,ROLE_CAMPAIGN_MAP")
    await _save(db_session, user)
    await _map(db_session)
    await _save(db_session, DiscordRoleMapping(discord_role_id=GUEST, label="Invité", role="ROLE_RADIO_LISTEN"))

    # WHEN the guest mapping exists
    added = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN he gets its role, and keeps the hand-given ones
    assert added is True
    assert user.has_role("ROLE_RADIO_LISTEN")
    assert user.has_role("ROLE_CAMPAIGN_MAP") and user.has_role("ROLE_RECRUITER")

    # WHEN the guest mapping is removed
    guest = (
        await db_session.execute(select(DiscordRoleMapping).where(DiscordRoleMapping.discord_role_id == GUEST))
    ).scalar_one()
    await db_session.delete(guest)
    await db_session.commit()
    removed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN the role the sync gave goes; the hand-given ones stay
    assert removed is True
    assert not user.has_role("ROLE_RADIO_LISTEN")
    assert user.has_role("ROLE_CAMPAIGN_MAP") and user.has_role("ROLE_RECRUITER")


async def test_a_removed_mapping_takes_its_role_back_from_a_discord_member(db_session: AsyncSession, discord):
    # GIVEN a member who got ROLE_RADIO_LISTEN from « Invité », the only mapping, which is then removed
    members, _ = discord
    user = UserFactory.build(discord_id="42", roles="ROLE_USER")
    await _save(db_session, user)
    await _save(db_session, DiscordRoleMapping(discord_role_id=GUEST, label="Invité", role="ROLE_RADIO_LISTEN"))
    members["42"] = set()
    await discord_role_sync.sync_user_roles(db_session, user)
    assert user.has_role("ROLE_RADIO_LISTEN")
    guest = (await db_session.execute(select(DiscordRoleMapping))).scalar_one()
    await db_session.delete(guest)
    await db_session.commit()

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is True
    assert not user.has_role("ROLE_RADIO_LISTEN")


async def test_sync_all_users_takes_back_a_removed_guest_role(db_session: AsyncSession, discord):
    # GIVEN a user without Discord who got the guest's role, and no mapping left
    user = UserFactory.build(roles="ROLE_USER,ROLE_RADIO_LISTEN", discord_synced_roles="ROLE_RADIO_LISTEN")
    await _save(db_session, user)

    # WHEN
    changed = await discord_role_sync.sync_all_users(db_session)

    # THEN
    assert changed == 1
    assert not user.has_role("ROLE_RADIO_LISTEN")


async def test_sync_all_users_gives_the_guest_roles_to_every_user(db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    linked = UserFactory.build(discord_id="1")
    unlinked = UserFactory.build()
    await _save(db_session, linked, unlinked)
    await _map(db_session, role_id=GUEST, role="ROLE_RADIO_LISTEN")
    members["1"] = set()

    # WHEN
    changed = await discord_role_sync.sync_all_users(db_session)

    # THEN
    assert changed == 2
    assert linked.has_role("ROLE_RADIO_LISTEN")
    assert unlinked.has_role("ROLE_RADIO_LISTEN")


async def test_admin_maps_the_guest_entry(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = AdminFactory.build()
    await _save(db_session, admin)

    # WHEN
    created = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": GUEST, "label": "Invité", "role": "ROLE_RADIO_LISTEN"},
        headers=_auth(admin),
    )
    bad = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": "guests", "role": "ROLE_RADIO_LISTEN"},
        headers=_auth(admin),
    )

    # THEN
    assert created.status_code == 201
    assert created.json()["discord_role_id"] == GUEST
    assert bad.status_code == 422


# --- Admin table ---


async def test_admin_manages_the_mapping(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = AdminFactory.build()
    await _save(db_session, admin)

    # WHEN
    created = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": ROLE_ID, "label": "Pilote", "role": "ROLE_CAMPAIGN_MAP"},
        headers=_auth(admin),
    )
    duplicate = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": ROLE_ID, "role": "ROLE_CAMPAIGN_MAP"},
        headers=_auth(admin),
    )
    listed = await client.get("/api/admin/discord-roles", headers=_auth(admin))
    deleted = await client.delete(f"/api/admin/discord-roles/{created.json()['id']}", headers=_auth(admin))

    # THEN
    assert created.status_code == 201
    assert duplicate.status_code == 409
    assert listed.json()["total"] == 1
    assert [m["discord_role_id"] for m in listed.json()["items"]] == [ROLE_ID]
    assert deleted.status_code == 204


async def test_a_discord_role_can_give_two_website_roles(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    admin = AdminFactory.build()
    member = UserFactory.build(discord_id="42")
    await _save(db_session, admin)
    await _save(db_session, member)
    members["42"] = {ROLE_ID}

    # WHEN
    first = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": ROLE_ID, "role": "ROLE_RADIO"},
        headers=_auth(admin),
    )
    second = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": ROLE_ID, "role": "ROLE_CAMPAIGN_MAP"},
        headers=_auth(admin),
    )
    duplicate = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": ROLE_ID, "role": "ROLE_RADIO"},
        headers=_auth(admin),
    )
    await discord_role_sync.sync_user_roles(db_session, member)

    # THEN
    assert first.status_code == 201
    assert second.status_code == 201
    assert duplicate.status_code == 409
    assert member.has_role("ROLE_RADIO")
    assert member.has_role("ROLE_CAMPAIGN_MAP")


async def test_a_discord_role_cannot_be_mapped_to_admin(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = AdminFactory.build()
    await _save(db_session, admin)

    # WHEN
    resp = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": ROLE_ID, "role": "ROLE_ADMIN"},
        headers=_auth(admin),
    )

    # THEN
    assert resp.status_code == 422


async def test_mapping_admin_is_closed_to_members(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = UserFactory.build()
    await _save(db_session, user)

    # WHEN / THEN
    assert (await client.get("/api/admin/discord-roles", headers=_auth(user))).status_code == 403
    assert (await client.get("/api/admin/discord-roles")).status_code == 401


# --- Real answers of the bot (production, 2026-12-05, campaign "Northern Syria", before VMCT #1404) ---

FIXTURES = Path(__file__).parents[2] / "fixtures" / "campaign"


def _real(view: str) -> dict:
    return json.loads((FIXTURES / f"northern-syria-{view}.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("view", ["public", "full"])
async def test_real_bot_answer_is_accepted_and_forwarded_unchanged(
    client: AsyncClient, db_session: AsyncSession, view: str
):
    # GIVEN: the bot's real envelope for that view
    envelope = _real(view)
    asked: list[str] = []

    async def fake(path, params=None):
        asked.append(params["view"])
        return envelope

    user = UserFactory.build(
        roles="ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER" if view == "full" else "ROLE_USER", status=User.STATUS_GUEST
    )
    await _save(db_session, user)

    # WHEN: the key has an at sign and spaces, as in production
    with patch.object(dcsbot_service, "_campaign_get", new=fake):
        resp = await client.get(f"/api/dcsbot/campaigns/{envelope['key']}", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    body = resp.json()
    assert asked == [view]
    assert body["view"] == view
    assert body["key"] == envelope["key"]
    assert body["stale"] is False
    assert body["server_status"] == "Running"
    assert body["updated_at"] == envelope["updated_at"]
    assert body["sitac"] == envelope["sitac"]


async def test_real_public_answer_has_no_member_only_key():
    # the bot's own split, kept honest here: what the site forwards to a visitor
    assert set(_real("public")["sitac"]) == {
        "theatre",
        "campaign",
        "updated",
        "zones",
        "connections",
        "front",
        "territory",
    }


async def test_real_campaign_list_shape_is_not_known_yet(client: AsyncClient):
    # GIVEN: the list is not among the saved answers; a list entry without optional fields must not break the page
    async def fake(path, params=None):
        return [{"key": "a@b", "server_name": "S"}, {"nokey": 1}]

    # WHEN
    with patch.object(dcsbot_service, "_campaign_get", new=fake):
        resp = await client.get("/api/dcsbot/campaigns")

    # THEN
    assert [c["key"] for c in resp.json()["campaigns"]] == ["a@b"]


@pytest.mark.parametrize(("view", "priority"), [("public", False), ("advanced", False), ("full", True)])
def test_the_air_stock_goes_with_the_side_and_the_priority_base_to_the_game_master_only(view, priority):
    # GIVEN: VMCT writes each side's air stock and the base a side short of aircraft concentrates on
    # (FEAT-CAMPAIGN-AIR-ECONOMY), the players' side included
    from app.services.campaign_view import restrict_sitac

    block = {
        **RICH,
        "sides": {
            "blue": {"resources": 6177, "credits": 3263, "air": 300, "priority_base": "Hatay"},
            "red": {"resources": 205, "air": 120, "priority_base": "Hama"},
        },
    }

    # WHEN
    out = restrict_sitac(block, view)

    # THEN: the players' air stock leaves with their side, the priority bases with the full view only
    assert out["sides"]["blue"]["air"] == 300
    assert ("priority_base" in out["sides"]["blue"]) is priority
    assert ("red" in out["sides"]) is priority
    assert block["sides"]["blue"]["priority_base"] == "Hatay"


@pytest.mark.parametrize(("view", "kept"), [("public", False), ("advanced", True), ("full", True)])
def test_the_campaign_shop_is_for_the_advanced_pilot_and_above(view, kept):
    # GIVEN: the players' campaign menu (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER 08)
    from app.services.campaign_view import restrict_sitac

    block = {**RICH, "shop": {"items": [{"id": "cap", "title": "CAP", "price": 500}], "upgrades": []}}

    # WHEN
    out = restrict_sitac(block, view)

    # THEN
    assert ("shop" in out) is kept


# --- Admin: the Discord server's roles, for the dropdown ---


async def test_admin_lists_the_discord_server_roles(client: AsyncClient, db_session: AsyncSession, monkeypatch):
    # GIVEN
    admin = AdminFactory.build()
    await _save(db_session, admin)
    roles = [{"id": ROLE_ID, "name": "Pilote", "color": 0x3498DB, "position": 3, "managed": False}]

    async def fake_roles():
        return roles

    monkeypatch.setattr("app.api.campaign.get_guild_roles", fake_roles)

    # WHEN
    resp = await client.get("/api/admin/discord-roles/guild", headers=_auth(admin))

    # THEN
    assert resp.status_code == 200
    assert resp.json() == roles


async def test_only_an_admin_lists_the_discord_server_roles(client: AsyncClient, db_session: AsyncSession, monkeypatch):
    # GIVEN a member, and a Discord that would answer
    member = UserFactory.build()
    await _save(db_session, member)

    async def fake_roles():
        return []

    monkeypatch.setattr("app.api.campaign.get_guild_roles", fake_roles)

    # WHEN
    as_member = await client.get("/api/admin/discord-roles/guild", headers=_auth(member))
    anonymous = await client.get("/api/admin/discord-roles/guild")

    # THEN
    assert as_member.status_code == 403
    assert anonymous.status_code == 401


async def test_discord_down_gives_503_on_the_server_roles(client: AsyncClient, db_session: AsyncSession, monkeypatch):
    # GIVEN
    admin = AdminFactory.build()
    await _save(db_session, admin)

    async def down():
        raise DiscordUnavailableError("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set")

    monkeypatch.setattr("app.api.campaign.get_guild_roles", down)

    # WHEN
    resp = await client.get("/api/admin/discord-roles/guild", headers=_auth(admin))

    # THEN the page falls back to typing the id
    assert resp.status_code == 503

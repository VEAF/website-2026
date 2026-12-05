"""Campaign map: the view follows the role, the bot's errors keep their reason, Discord roles map to ROLE_CAMPAIGN_MAP."""

from unittest.mock import patch

import json
from pathlib import Path

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.discord_role_mapping import DiscordRoleMapping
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


async def test_plain_member_gets_the_public_view(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = UserFactory.build()
    await _save(db_session, user)

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(user))

    # THEN
    assert resp.json()["view"] == "public"
    assert bot == [(KEY, "public")]


async def test_admin_without_the_role_gets_the_public_view(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN: the gate is the role itself, ROLE_ADMIN does not imply it
    admin = AdminFactory.build()
    await _save(db_session, admin)

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=_auth(admin))

    # THEN
    assert resp.json()["view"] == "public"


async def test_role_holder_gets_the_full_view(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    user = UserFactory.build(roles="ROLE_USER,ROLE_CAMPAIGN_MAP")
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
    user = UserFactory.build()
    await _save(db_session, user)
    headers = {"Authorization": f"Bearer {create_access_token(user.id, ['ROLE_USER', 'ROLE_CAMPAIGN_MAP'])}"}

    # WHEN
    resp = await client.get(f"/api/dcsbot/campaigns/{KEY}", headers=headers)

    # THEN
    assert resp.json()["view"] == "public"


async def test_views_are_cached_apart(client: AsyncClient, db_session: AsyncSession, bot):
    # GIVEN
    member = UserFactory.build(roles="ROLE_CAMPAIGN_MAP")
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

    user = UserFactory.build(roles="ROLE_USER,ROLE_CAMPAIGN_MAP" if view == "full" else "ROLE_USER")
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

"""The Discord role « Cadet VEAF », given from the site: who may, to whom, and what reaches Discord."""

from urllib.parse import unquote

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.auth.permissions import ROLE_CADETS
from app.config import settings
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.recruitment import RecruitmentEvent
from app.models.user import User
from app.services import discord_role_sync, discord_roles
from app.services.discord_status_sync import STATUS_ROLE_CADET, STATUS_ROLE_MEMBER
from tests.factories import AdminFactory, UserFactory
from tests.integration.api.test_sitac_replay import _auth, _user

CADET = "111111111111111111"
MEMBER = "222222222222222222"
COORDINATOR = "333333333333333333"
OTHER = "444444444444444444"
BOSS = "500000000000000001"
ALICE = "500000000000000002"
BY_HAND = f"ROLE_USER,{ROLE_CADETS}"


class FakeDiscord:
    def __init__(self):
        self.members: dict[str, dict] = {}
        self.writes: list[tuple[str, str, str]] = []  # method, member, role
        self.reasons: list[str] = []
        self.write_status = 204
        self.down = False

    def add(self, discord_id: str, name: str, *roles: str, bot: bool = False):
        self.members[discord_id] = {
            "user": {"id": discord_id, "username": name.lower(), "global_name": name, "bot": bot},
            "nick": None,
            "roles": list(roles),
        }

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            return httpx.Response(500)
        parts = request.url.path.removeprefix("/api/v10/guilds/1/").split("/")
        if parts == ["roles"]:
            return httpx.Response(200, json=[{"id": r, "name": r} for r in (CADET, MEMBER, COORDINATOR, OTHER)])
        if parts == ["members", "search"]:
            q = request.url.params["query"].lower()
            return httpx.Response(200, json=[m for m in self.members.values() if m["user"]["username"].startswith(q)])
        member = self.members.get(parts[1])
        if request.method == "GET":
            return httpx.Response(200, json=member) if member else httpx.Response(404)
        assert parts[2] == "roles"
        if self.write_status == 204:
            held = set(member["roles"])
            member["roles"] = list(held | {parts[3]} if request.method == "PUT" else held - {parts[3]})
            self.writes.append((request.method, parts[1], parts[3]))
            self.reasons.append(unquote(request.headers["X-Audit-Log-Reason"]))
        return httpx.Response(self.write_status)


@pytest.fixture
def discord(monkeypatch):
    fake = FakeDiscord()
    fake.add(ALICE, "Alice", OTHER)
    monkeypatch.setattr(settings, "DISCORD_BOT_TOKEN", "t")
    monkeypatch.setattr(settings, "DISCORD_GUILD_ID", "1")
    real = httpx.AsyncClient
    monkeypatch.setattr(
        discord_roles.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(fake)) if kw.get("timeout") else real(**kw),
    )
    discord_roles.clear_caches()
    yield fake
    discord_roles.clear_caches()


@pytest.fixture
async def followed(db_session):
    """The admin picked the two roles."""
    db_session.add(DiscordRoleMapping(discord_role_id=CADET, role=STATUS_ROLE_CADET))
    db_session.add(DiscordRoleMapping(discord_role_id=MEMBER, role=STATUS_ROLE_MEMBER))
    await db_session.commit()


async def test_a_member_without_the_right_gets_nothing(client: AsyncClient, db_session, discord, followed):
    user = await _user(db_session, "ROLE_USER")

    for method, url in (("GET", ""), ("GET", "/search?q=al"), ("PUT", f"/{ALICE}"), ("DELETE", f"/{ALICE}")):
        assert (await client.request(method, f"/api/cadets{url}", headers=_auth(user))).status_code == 403
        assert (await client.request(method, f"/api/cadets{url}")).status_code == 401
    assert discord.writes == []


@pytest.mark.parametrize("admin", [False, True])
async def test_the_role_is_given_then_taken_back(client: AsyncClient, db_session, discord, followed, admin):
    # GIVEN someone with no site account
    user = await _user(db_session, factory=AdminFactory) if admin else await _user(db_session, BY_HAND)

    # WHEN
    given = await client.put(f"/api/cadets/{ALICE}", headers=_auth(user))
    again = await client.put(f"/api/cadets/{ALICE}", headers=_auth(user))
    taken = await client.delete(f"/api/cadets/{ALICE}", headers=_auth(user))

    # THEN only the cadets' role moves, once each way, and Discord keeps who asked
    assert (given.status_code, again.status_code, taken.status_code) == (200, 200, 200), given.text
    assert (given.json()["is_cadet"], taken.json()["is_cadet"]) == (True, False)
    assert discord.writes == [("PUT", ALICE, CADET), ("DELETE", ALICE, CADET)]
    assert discord.reasons == [f"veaf.org : donné par {user.nickname}", f"veaf.org : retiré par {user.nickname}"]
    assert discord.members[ALICE]["roles"] == [OTHER]


async def test_the_site_account_follows_at_once(client: AsyncClient, db_session, discord, followed):
    # GIVEN a guest of the site, whose Discord roles are in the cache
    user = await _user(db_session, BY_HAND)
    alice = UserFactory.build(discord_id=ALICE, status=User.STATUS_GUEST)
    db_session.add(alice)
    await db_session.commit()
    await discord_roles.get_member_role_ids(ALICE)

    # WHEN
    resp = await client.put(f"/api/cadets/{ALICE}", headers=_auth(user))

    # THEN the history names the coordinator
    assert resp.json()["site_nickname"] == alice.nickname
    await db_session.refresh(alice)
    assert alice.status == User.STATUS_CADET
    event = (await db_session.execute(select(RecruitmentEvent))).scalar_one()
    assert (event.user_id, event.validator_id) == (alice.id, user.id)


async def test_a_member_a_bot_and_a_stranger_are_refused(client: AsyncClient, db_session, discord, followed):
    user = await _user(db_session, BY_HAND)
    discord.add("500000000000000003", "Membre", MEMBER)
    discord.add("500000000000000004", "Robot", bot=True)

    for discord_id, expected in (
        ("500000000000000003", 409),
        ("500000000000000004", 404),
        ("500000000000000005", 404),
        ("1", 422),
        (f"{ALICE}%2Froles", 404),
    ):
        assert (await client.put(f"/api/cadets/{discord_id}", headers=_auth(user))).status_code == expected
    assert discord.writes == []


async def test_the_search_leaves_bots_out(client: AsyncClient, db_session, discord, followed):
    user = await _user(db_session, BY_HAND)
    discord.add("500000000000000003", "Albert", MEMBER)
    discord.add("500000000000000004", "Alerte", bot=True)

    found = (await client.get("/api/cadets/search?q=al", headers=_auth(user))).json()

    assert [(m["name"], m["is_cadet"], m["is_member"]) for m in found] == [
        ("Alice", False, False),
        ("Albert", False, True),
    ]


async def test_nothing_works_before_the_admin_picked_the_role(client: AsyncClient, db_session, discord):
    user = await _user(db_session, BY_HAND)

    assert (await client.get("/api/cadets", headers=_auth(user))).json() == {"ready": False}
    assert (await client.put(f"/api/cadets/{ALICE}", headers=_auth(user))).status_code == 409
    assert discord.writes == []


@pytest.mark.parametrize(("write_status", "expected"), [(403, 502), (404, 502), (429, 503), (500, 503)])
async def test_a_refusal_of_discord_is_said(client: AsyncClient, db_session, discord, followed, write_status, expected):
    user = await _user(db_session, BY_HAND)
    discord.write_status = write_status

    resp = await client.put(f"/api/cadets/{ALICE}", headers=_auth(user))

    assert resp.status_code == expected
    assert resp.json()["detail"]["message"]


@pytest.mark.parametrize(("held", "down", "expected"), [([COORDINATOR], False, 200), ([], False, 403), ([], True, 503)])
async def test_the_coordinators_own_role_is_read_again(
    client: AsyncClient, db_session, discord, followed, held, down, expected
):
    # GIVEN a coordinator by Discord, whose role is still in the cache
    user = await _user(db_session, BY_HAND)
    user.discord_id = BOSS
    user.discord_synced_roles = ROLE_CADETS
    db_session.add(DiscordRoleMapping(discord_role_id=COORDINATOR, role=ROLE_CADETS))
    await db_session.commit()
    discord_roles._member_roles_cache[BOSS] = frozenset({COORDINATOR})
    discord.add(BOSS, "Boss", MEMBER, *held)
    discord.down = down

    # THEN the answer of now decides
    assert (await client.put(f"/api/cadets/{ALICE}", headers=_auth(user))).status_code == expected
    assert len(discord.writes) == (1 if expected == 200 else 0)


async def test_every_role_at_once_fits_in_the_account(db_session):
    # GIVEN an admin with every mappable role: more than the column holds
    admin = await _user(db_session, factory=AdminFactory)
    mappings = [DiscordRoleMapping(discord_role_id="guest", role=r) for r in discord_role_sync.MAPPABLE_ROLES]

    # WHEN
    first = await discord_role_sync.sync_user_roles(db_session, admin, mappings)
    second = await discord_role_sync.sync_user_roles(db_session, admin, mappings)

    # THEN only the roles nothing reads are left out, and the next sync has nothing to do
    assert (first, second) == (True, False)
    assert len(admin.roles) <= User.roles.type.length
    assert len(admin.discord_synced_roles) <= User.discord_synced_roles.type.length
    missing = set(discord_role_sync.MAPPABLE_ROLES) - set(admin.get_roles_list())
    assert missing == set(discord_role_sync.OBSOLETE_ROLES)


async def test_everybody_cannot_be_made_coordinator(client: AsyncClient, db_session):
    admin = await _user(db_session, factory=AdminFactory)
    body = {"discord_role_id": "guest", "label": "Invité", "role": ROLE_CADETS}
    assert (await client.post("/api/admin/discord-roles", json=body, headers=_auth(admin))).status_code == 422
    body["discord_role_id"] = COORDINATOR
    assert (await client.post("/api/admin/discord-roles", json=body, headers=_auth(admin))).status_code == 201

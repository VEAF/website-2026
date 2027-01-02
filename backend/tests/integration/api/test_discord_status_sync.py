"""The site status follows the Discord roles « Cadet VEAF » and « Membre VEAF »."""

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.config import settings
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.recruitment import RecruitmentEvent
from app.models.user import User
from app.services import discord_role_sync, discord_roles, discord_status_sync
from app.services.discord_roles import DiscordUnavailableError
from tests.factories import AdminFactory, UserFactory

CADET = "111111111111111111"
MEMBER = "222222222222222222"
OTHER = "333333333333333333"
URL = "/api/admin/discord-roles/status"
BODY = {"cadet_role_id": CADET, "member_role_id": MEMBER}


@pytest.fixture
def discord(monkeypatch):
    """Simulated Discord: the members' roles, the server's roles, and the ids it does not answer for."""
    state = {"members": {}, "guild": {CADET, MEMBER, OTHER}, "down": False, "failing": set()}

    async def member_roles(discord_id: str):
        if state["down"] or discord_id in state["failing"]:
            raise DiscordUnavailableError("simulated outage")
        return frozenset(state["members"].get(discord_id, set()))

    async def guild_roles():
        if state["down"]:
            raise DiscordUnavailableError("simulated outage")
        return [{"id": r} for r in state["guild"]]

    monkeypatch.setattr(discord_role_sync, "get_member_role_ids", member_roles)
    monkeypatch.setattr(discord_status_sync, "get_member_role_ids", member_roles)
    monkeypatch.setattr(discord_status_sync, "get_guild_roles", guild_roles)
    return state


def _auth(user: User) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _save(db: AsyncSession, *objs):
    db.add_all(objs)
    await db.commit()


async def _follow(db: AsyncSession):
    await _save(
        db,
        DiscordRoleMapping(discord_role_id=CADET, role=discord_status_sync.STATUS_ROLE_CADET),
        DiscordRoleMapping(discord_role_id=MEMBER, role=discord_status_sync.STATUS_ROLE_MEMBER),
    )


async def _events(db: AsyncSession, user: User) -> list[RecruitmentEvent]:
    return list((await db.execute(select(RecruitmentEvent).where(RecruitmentEvent.user_id == user.id))).scalars())


@pytest.mark.parametrize(
    ("current", "held", "expected"),
    [
        (User.STATUS_UNKNOWN, {CADET}, User.STATUS_CADET),
        (User.STATUS_GUEST, {CADET}, User.STATUS_CADET),
        (User.STATUS_CADET, {MEMBER}, User.STATUS_MEMBER),
        (User.STATUS_CADET, {CADET, MEMBER}, User.STATUS_MEMBER),
        (User.STATUS_MEMBER, {CADET}, User.STATUS_CADET),
        (User.STATUS_MEMBER, {OTHER}, User.STATUS_GUEST),
        (User.STATUS_CADET, set(), User.STATUS_GUEST),
        (User.STATUS_UNKNOWN, set(), User.STATUS_UNKNOWN),
        (User.STATUS_GUEST, set(), User.STATUS_GUEST),
        (User.STATUS_PRESIDENT, set(), User.STATUS_PRESIDENT),
        (User.STATUS_TREASURER_DEPUTY, {CADET}, User.STATUS_TREASURER_DEPUTY),
    ],
)
async def test_status_follows_the_discord_roles(db_session: AsyncSession, discord, current, held, expected):
    # GIVEN
    user = UserFactory.build(discord_id="42", status=current)
    await _save(db_session, user)
    await _follow(db_session)
    discord["members"]["42"] = held

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert user.status == expected
    assert changed is (expected != current)
    assert user.roles == "ROLE_USER"  # the two pseudo roles never reach the website roles


async def test_a_new_cadet_must_be_presented_and_the_date_is_kept(db_session: AsyncSession, discord):
    # GIVEN
    user = UserFactory.build(discord_id="42", status=User.STATUS_UNKNOWN)
    await _save(db_session, user)
    await _follow(db_session)
    discord["members"]["42"] = {CADET}

    # WHEN: two syncs in a row
    first = await discord_role_sync.sync_all_users(db_session)
    second = await discord_role_sync.sync_all_users(db_session)

    # THEN: one event, not one per hour
    assert (first, second) == (1, 0)
    assert user.need_presentation is True
    events = await _events(db_session, user)
    assert [e.type for e in events] == [RecruitmentEvent.TYPE_TO_APPLY]
    assert events[0].event_at is not None
    assert events[0].comment == "selon le rôle Discord : inconnu → cadet"


async def test_a_member_back_to_cadet_is_not_to_be_presented_again(db_session: AsyncSession, discord):
    # GIVEN
    user = UserFactory.build(discord_id="42", status=User.STATUS_MEMBER)
    await _save(db_session, user)
    await _follow(db_session)
    discord["members"]["42"] = {CADET}

    # WHEN
    await discord_role_sync.sync_all_users(db_session)

    # THEN
    assert user.is_cadet
    assert not user.need_presentation


async def test_an_unlinked_account_keeps_its_status(db_session: AsyncSession, discord):
    # GIVEN
    user = UserFactory.build(discord_id=None, status=User.STATUS_MEMBER)
    await _save(db_session, user)
    await _follow(db_session)

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is False
    assert user.status == User.STATUS_MEMBER


@pytest.mark.parametrize("trouble", ["down", "member role deleted", "cadet role deleted"])
async def test_discord_trouble_takes_no_status_away(db_session: AsyncSession, discord, trouble):
    # GIVEN: a member who seems to hold nothing
    user = UserFactory.build(discord_id="42", status=User.STATUS_MEMBER)
    await _save(db_session, user)
    await _follow(db_session)
    if trouble == "down":
        discord["down"] = True
    else:
        discord["guild"].discard(MEMBER if trouble.startswith("member") else CADET)

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is False
    assert user.status == User.STATUS_MEMBER


async def test_one_role_alone_does_nothing(db_session: AsyncSession, discord):
    # GIVEN only the cadet role
    user = UserFactory.build(discord_id="42", status=User.STATUS_MEMBER)
    await _save(db_session, user, DiscordRoleMapping(discord_role_id=CADET, role=discord_status_sync.STATUS_ROLE_CADET))

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is False
    assert user.status == User.STATUS_MEMBER


async def test_preview_tells_who_would_change_and_changes_nothing(
    client: AsyncClient, db_session: AsyncSession, discord
):
    # GIVEN
    admin = AdminFactory.build(nickname="Admin", status=User.STATUS_PRESIDENT)
    loses = UserFactory.build(nickname="Loses", discord_id="1")
    gains = UserFactory.build(nickname="Gains", discord_id="2", status=User.STATUS_UNKNOWN)
    keeps = UserFactory.build(nickname="Keeps", discord_id="3")
    unlinked = UserFactory.build(nickname="Unlinked", discord_id=None)
    unread = UserFactory.build(nickname="Unread", discord_id="4")
    disabled = UserFactory.build(nickname="Disabled", discord_id="5", disabled=True)
    await _save(db_session, admin, loses, gains, keeps, unlinked, unread, disabled)
    discord["members"].update({"2": {CADET}, "3": {MEMBER}})
    discord["failing"].add("4")

    # WHEN
    resp = await client.post(f"{URL}/preview", json=BODY, headers=_auth(admin))

    # THEN
    assert resp.status_code == 200
    body = resp.json()
    assert [(c["nickname"], c["from_status"], c["to_status"]) for c in body["changes"]] == [
        ("Gains", "inconnu", "cadet"),
        ("Loses", "membre", "invité"),
    ]
    assert [u["nickname"] for u in body["unlinked"]] == ["Admin", "Unlinked"]
    assert body["unread"] == 1
    await db_session.refresh(loses)
    assert loses.status == User.STATUS_MEMBER
    assert (await client.get(URL, headers=_auth(admin))).json() is None


@pytest.mark.parametrize("batch", ["preview", "hourly sync"])
async def test_reading_many_accounts_waits_for_the_rate_limit(
    client: AsyncClient, db_session: AsyncSession, monkeypatch, batch
):
    # GIVEN Discord refuses every other request, as past its limit
    admin = AdminFactory.build(status=User.STATUS_PRESIDENT)
    users = [UserFactory.build(discord_id=str(i), status=User.STATUS_CADET) for i in range(12)]
    await _save(db_session, admin, *users)
    await _follow(db_session)
    monkeypatch.setattr(settings, "DISCORD_BOT_TOKEN", "token")
    monkeypatch.setattr(settings, "DISCORD_GUILD_ID", "999")
    discord_roles.clear_caches()
    calls = []

    def answer(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if len(calls) % 2:
            return httpx.Response(429, headers={"Retry-After": "0"})
        if request.url.path.endswith("/roles"):
            return httpx.Response(200, json=[{"id": CADET, "name": "Cadet"}, {"id": MEMBER, "name": "Membre"}])
        return httpx.Response(200, json={"roles": [MEMBER]})

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        discord_roles.httpx, "AsyncClient", lambda **_: real_client(transport=httpx.MockTransport(answer))
    )
    monkeypatch.setattr(discord_roles, "_retry_after", lambda resp: 0.001)

    # WHEN / THEN: nobody is left out
    if batch == "preview":
        body = (await client.post(f"{URL}/preview", json=BODY, headers=_auth(admin))).json()
        assert body["unread"] == 0
        assert len(body["changes"]) == 12
    else:
        assert await discord_role_sync.sync_all_users(db_session) == 12
    discord_roles.clear_caches()


async def test_what_an_admin_changes_during_the_hourly_sync_counts(db_session: AsyncSession, discord, monkeypatch):
    # GIVEN an admin who, while Discord is read, disables one account, gives a role to another and stops the follow-up
    gone = UserFactory.build(discord_id="1")
    given = UserFactory.build(discord_id="2")
    await _save(db_session, gone, given, DiscordRoleMapping(discord_role_id=OTHER, role="ROLE_RADIO"))
    await _follow(db_session)
    acted = []

    async def slow_member_roles(discord_id: str):
        if not acted:
            acted.append(True)
            gone.disabled, gone.discord_id, gone.roles = True, None, ""
            given.roles = "ROLE_USER,ROLE_ADMIN"
            await db_session.execute(
                delete(DiscordRoleMapping).where(DiscordRoleMapping.role.in_(discord_status_sync.STATUS_ROLES))
            )
            await db_session.commit()
        return frozenset({OTHER})

    monkeypatch.setattr(discord_role_sync, "get_member_role_ids", slow_member_roles)

    # WHEN
    await discord_role_sync.sync_all_users(db_session)

    # THEN
    assert gone.roles == ""
    assert given.roles == "ROLE_USER,ROLE_ADMIN,ROLE_RADIO"
    assert given.status == User.STATUS_MEMBER


async def test_the_pair_is_set_replaced_and_cleared(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    admin = AdminFactory.build()
    await _save(db_session, admin)
    headers = _auth(admin)

    # WHEN set, then replaced
    assert (await client.put(URL, json=BODY, headers=headers)).status_code == 200
    replaced = {"cadet_role_id": OTHER, "member_role_id": MEMBER}
    assert (await client.put(URL, json=replaced, headers=headers)).status_code == 200

    # THEN: one pair, which the table of website roles neither shows nor deletes by halves
    assert (await client.get(URL, headers=headers)).json() == replaced
    rows = list((await db_session.execute(select(DiscordRoleMapping))).scalars())
    assert len(rows) == 2
    assert (await client.get("/api/admin/discord-roles", headers=headers)).json() == {"items": [], "total": 0}
    assert (await client.delete(f"/api/admin/discord-roles/{rows[0].id}", headers=headers)).status_code == 404

    # WHEN cleared
    assert (await client.delete(URL, headers=headers)).status_code == 204

    # THEN
    assert (await client.get(URL, headers=headers)).json() is None


@pytest.mark.parametrize(
    ("body", "down", "code"),
    [
        ({"cadet_role_id": CADET, "member_role_id": CADET}, False, 422),
        ({"cadet_role_id": CADET, "member_role_id": "999999999999999999"}, False, 422),
        ({"cadet_role_id": CADET, "member_role_id": "guest"}, False, 422),
        (BODY, True, 503),
    ],
)
async def test_a_wrong_pair_is_refused(
    client: AsyncClient, db_session: AsyncSession, discord, body: dict, down: bool, code: int
):
    # GIVEN
    admin = AdminFactory.build()
    await _save(db_session, admin)
    discord["down"] = down

    # WHEN / THEN
    assert (await client.put(URL, json=body, headers=_auth(admin))).status_code == code
    assert (await client.get(URL, headers=_auth(admin))).json() is None


async def test_only_an_admin_reaches_the_status_roles(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    member = UserFactory.build()
    await _save(db_session, member)

    # WHEN
    codes = {
        (await client.get(URL, headers=_auth(member))).status_code,
        (await client.put(URL, json=BODY, headers=_auth(member))).status_code,
        (await client.post(f"{URL}/preview", json=BODY, headers=_auth(member))).status_code,
        (await client.delete(URL, headers=_auth(member))).status_code,
    }

    # THEN
    assert codes == {403}


async def test_a_role_deleted_since_the_cached_list_takes_no_status_away(db_session: AsyncSession, monkeypatch):
    # GIVEN the real caches: the list still has the member role, Discord no longer does
    user = UserFactory.build(discord_id="42", status=User.STATUS_MEMBER)
    await _save(db_session, user)
    await _follow(db_session)
    monkeypatch.setattr(settings, "DISCORD_BOT_TOKEN", "token")
    monkeypatch.setattr(settings, "DISCORD_GUILD_ID", "999")
    discord_roles.clear_caches()
    discord_roles._guild_roles_cache["roles"] = [{"id": CADET, "name": "Cadet"}, {"id": MEMBER, "name": "Membre"}]

    async def fake_get(client, path):
        if path.endswith("/members/42"):
            return httpx.Response(200, json={"roles": []})
        return httpx.Response(200, json=[{"id": CADET, "name": "Cadet"}])

    monkeypatch.setattr(discord_roles, "_get", fake_get)

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)
    discord_roles.clear_caches()

    # THEN
    assert changed is False
    assert user.status == User.STATUS_MEMBER


async def test_an_office_given_while_discord_answers_is_kept(db_session: AsyncSession, discord, monkeypatch):
    # GIVEN an admin who saves the account between the reading of the accounts and Discord's answer
    user = UserFactory.build(discord_id="42", status=User.STATUS_CADET)
    await _save(db_session, user)
    await _follow(db_session)

    async def slow_member_roles(discord_id: str):
        await db_session.execute(
            update(User)
            .where(User.id == user.id)
            .values(status=User.STATUS_SECRETARY)
            .execution_options(synchronize_session=False)
        )
        return frozenset({MEMBER})

    monkeypatch.setattr(discord_status_sync, "get_member_role_ids", slow_member_roles)

    # WHEN
    changed = await discord_role_sync.sync_user_roles(db_session, user)

    # THEN
    assert changed is False
    assert user.status == User.STATUS_SECRETARY
    assert await _events(db_session, user) == []

"""Discord role lookup through the bot's REST API (HTTP simulated)."""

import httpx
import pytest

from app.config import settings
from app.services import discord_roles
from app.services.discord_roles import DiscordUnavailableError, get_member_role_names

ROLES = [{"id": "1", "name": "@everyone"}, {"id": "10", "name": "Admin serveurs"}, {"id": "20", "name": "Pilote"}]


@pytest.fixture
def bot(monkeypatch):
    monkeypatch.setattr(settings, "DISCORD_BOT_TOKEN", "token")
    monkeypatch.setattr(settings, "DISCORD_GUILD_ID", "999")
    discord_roles.clear_caches()
    responses: dict[str, httpx.Response] = {}
    calls: list[str] = []

    async def fake_get(client, path):
        calls.append(path)
        if path not in responses:
            raise DiscordUnavailableError("unexpected path")
        return responses[path]

    monkeypatch.setattr(discord_roles, "_get", fake_get)
    yield responses, calls
    discord_roles.clear_caches()


async def test_member_role_names_are_resolved_and_cached(bot):
    # GIVEN
    responses, calls = bot
    responses["/guilds/999/members/42"] = httpx.Response(200, json={"roles": ["10", "20"]})
    responses["/guilds/999/roles"] = httpx.Response(200, json=ROLES)

    # WHEN
    first = await get_member_role_names("42")
    second = await get_member_role_names("42")

    # THEN
    assert first == {"Admin serveurs", "Pilote"}
    assert second == first
    assert calls == ["/guilds/999/members/42", "/guilds/999/roles"]


async def test_member_not_on_the_server_has_no_role(bot):
    # GIVEN
    responses, _ = bot
    responses["/guilds/999/members/42"] = httpx.Response(404, json={"message": "Unknown Member"})

    # WHEN
    names = await get_member_role_names("42")

    # THEN
    assert names == set()


@pytest.mark.parametrize("code", [401, 403, 429, 500])
async def test_discord_error_status_raises(bot, code):
    # GIVEN
    responses, _ = bot
    responses["/guilds/999/members/42"] = httpx.Response(code)

    # WHEN / THEN
    with pytest.raises(DiscordUnavailableError):
        await get_member_role_names("42")


async def test_unconfigured_bot_raises(monkeypatch):
    # GIVEN
    monkeypatch.setattr(settings, "DISCORD_BOT_TOKEN", "")

    # WHEN / THEN
    with pytest.raises(DiscordUnavailableError):
        await get_member_role_names("42")


async def test_role_name_carried_by_several_roles_is_ignored(bot):
    # GIVEN: someone created a second role named "Admin serveurs"
    responses, _ = bot
    roles = ROLES + [{"id": "30", "name": "Admin serveurs"}]
    responses["/guilds/999/members/42"] = httpx.Response(200, json={"roles": ["30", "20"]})
    responses["/guilds/999/roles"] = httpx.Response(200, json=roles)

    # WHEN
    names = await get_member_role_names("42")

    # THEN
    assert names == {"Pilote"}


# --- The guild's roles, for the admin dropdown ---


async def test_guild_roles_leave_out_everyone_flag_managed_roles_and_follow_discord_order(bot):
    # GIVEN ＠everyone (id = the guild's), a bot's managed role, and three roles out of order
    responses, _ = bot
    responses["/guilds/999/roles"] = httpx.Response(
        200,
        json=[
            {"id": "999", "name": "@everyone", "color": 0, "position": 0, "managed": False},
            {"id": "30", "name": "DCSServerBot", "color": 0, "position": 5, "managed": True},
            {"id": "20", "name": "Pilote", "color": 0x3498DB, "position": 2, "managed": False},
            {"id": "10", "name": "Admin serveurs", "color": 0xE74C3C, "position": 4, "managed": False},
            {"id": "11", "name": "Cadet", "position": 2},
        ],
    )

    # WHEN
    roles = await discord_roles.get_guild_roles()

    # THEN highest position first, ties by id, as Discord shows them
    assert roles == [
        {"id": "30", "name": "DCSServerBot", "color": 0, "position": 5, "managed": True},
        {"id": "10", "name": "Admin serveurs", "color": 0xE74C3C, "position": 4, "managed": False},
        {"id": "11", "name": "Cadet", "color": 0, "position": 2, "managed": False},
        {"id": "20", "name": "Pilote", "color": 0x3498DB, "position": 2, "managed": False},
    ]


async def test_guild_roles_share_the_cache_of_the_page_access_check(bot):
    # GIVEN
    responses, calls = bot
    responses["/guilds/999/roles"] = httpx.Response(200, json=ROLES)

    # WHEN
    await discord_roles.get_guild_roles()
    await discord_roles.get_guild_roles()

    # THEN Discord is asked once
    assert calls == ["/guilds/999/roles"]


@pytest.mark.parametrize("code", [401, 403, 429, 500])
async def test_guild_roles_error_status_raises(bot, code):
    # GIVEN
    responses, _ = bot
    responses["/guilds/999/roles"] = httpx.Response(code)

    # WHEN / THEN
    with pytest.raises(DiscordUnavailableError):
        await discord_roles.get_guild_roles()


async def test_guild_roles_unconfigured_bot_raises(monkeypatch):
    # GIVEN
    monkeypatch.setattr(settings, "DISCORD_BOT_TOKEN", "")

    # WHEN / THEN
    with pytest.raises(DiscordUnavailableError):
        await discord_roles.get_guild_roles()


@pytest.fixture
def rate_limited(monkeypatch):
    """Discord's HTTP answers, in order, under the real _get; the waits are noted, not slept."""
    waits: list[float] = []

    async def no_sleep(seconds):
        waits.append(seconds)

    monkeypatch.setattr(discord_roles.asyncio, "sleep", no_sleep)

    def client(*responses: httpx.Response) -> httpx.AsyncClient:
        answers = iter(responses)
        return httpx.AsyncClient(transport=httpx.MockTransport(lambda request: next(answers)))

    return client, waits


async def test_a_rate_limited_call_waits_what_discord_says_and_asks_again(rate_limited):
    # GIVEN
    client, waits = rate_limited
    limited = httpx.Response(429, headers={"Retry-After": "0.5"})

    # WHEN
    with discord_roles.waiting_for_discord(40):
        resp = await discord_roles._get(client(limited, limited, httpx.Response(200)), "/x")

    # THEN
    assert resp.status_code == 200
    assert waits == [0.5, 0.5]


async def test_a_rate_limit_longer_than_the_time_left_is_given_up(rate_limited):
    # GIVEN
    client, waits = rate_limited

    # WHEN
    with discord_roles.waiting_for_discord(40):
        resp = await discord_roles._get(client(httpx.Response(429, headers={"Retry-After": "60"})), "/x")

    # THEN
    assert resp.status_code == 429
    assert waits == []


async def test_a_login_or_a_page_never_waits_for_the_rate_limit(rate_limited):
    # GIVEN a caller outside waiting_for_discord
    client, waits = rate_limited

    # WHEN
    resp = await discord_roles._get(client(httpx.Response(429, headers={"Retry-After": "0.1"})), "/x")

    # THEN
    assert resp.status_code == 429
    assert waits == []

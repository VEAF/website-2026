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

"""Integration tests for the public DCSServerBot servers endpoints."""

from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient

KEY = "campaign_server@Bouclier de l_Oronte"
CAMPAIGN = {"name": "Bouclier de l'Oronte", "persistent": True, "key": KEY}


def _server(name: str = "VEAF - Campagne", **fields) -> dict:
    return {"name": name, "status": "Running", "players": [], "mission": None, **fields}


@pytest.fixture
def bot():
    """Give the bot's servers; the detail route answers the first."""
    servers: list[dict] = []
    with (
        patch("app.services.dcsbot.get_servers", new=AsyncMock(return_value=servers)),
        patch("app.services.dcsbot.get_server_stats", new=AsyncMock(return_value=None)),
        patch("app.services.dcsbot.get_server", new=AsyncMock(return_value=servers)),
        patch("app.services.dcsbot.get_server_stats_by_name", new=AsyncMock(return_value=None)),
        patch("app.services.dcsbot.get_server_attendance", new=AsyncMock(return_value=None)),
    ):
        yield servers


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("fields", "campaign_server", "campaign_key"),
    [
        ({"campaign": CAMPAIGN}, True, KEY),
        ({"campaign": {**CAMPAIGN, "key": None}}, True, None),  # not saved yet
        ({"campaign": {**CAMPAIGN, "persistent": False, "key": None}}, False, None),
        ({"campaign": None}, False, None),  # an Open Training, or a mission too old to say
        ({}, False, None),  # a bot too old to say
        ({"campaign": "?"}, False, None),
    ],
    ids=["campaign", "no save", "not persistent", "none", "old bot", "malformed"],
)
async def test_a_server_is_a_campaign_s_when_its_mission_says_so(
    client: AsyncClient, bot, fields, campaign_server, campaign_key
):
    # GIVEN
    bot.append(_server(**fields))

    # WHEN, as an anonymous visitor
    listed = await client.get("/api/dcsbot/servers")
    detail = await client.get("/api/dcsbot/servers/VEAF - Campagne")

    # THEN
    assert listed.status_code == detail.status_code == 200
    for server in (listed.json()["servers"][0], detail.json()["server"]):
        assert server["campaign_server"] is campaign_server
        assert server["campaign_key"] == campaign_key
        assert "campaign" not in server

"""Integration tests for the statistics DCSServerBot computes for its site (/serverapi/stats/*)."""

from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.user import User
from tests.factories import PlayerFactory, UserFactory

BOT_ACTIVITY = {
    "window": "90d",
    "weeks": [{"week": "2026-W48", "playtime": 36000, "pilots": 12, "sorties": 40}],
    "air_starts": True,
}
BOT_HOURS = {
    "hours": [{"hour": h, "seconds": h * 60, "sessions": h} for h in range(24)],
    "weekdays": [{"dow": d, "seconds": d * 600, "sessions": d} for d in range(1, 8)],
}
BOT_AIRCRAFT = {"limit": 5, "rows": [{"slot": "F-16C_50", "playtime": 720000, "sessions": 310}]}

BOT_LEADERBOARD = {
    "metric": "kd_ratio",
    "label": "KD-Ratio",
    "period": "all",
    "sort": "kd_ratio",
    "direction": "desc",
    "columns": ["playtime", "sorties", "landings", "kills", "pvp", "crashes", "ejections"],
    "offset": 50,
    "limit": 50,
    "rows": [
        {
            "ucid": "u-1",
            "name": "Viper",
            "value": 4.5,
            "aircraft": "F-16C_50",
            "playtime": 7200,
            "sorties": 9,
            "landings": 8,
            "kills": 18,
            "pvp": 0,
            "crashes": 1,
            "ejections": 0,
        },
        {
            "ucid": "u-2",
            "name": None,
            "value": 2,
            "aircraft": "",
            "playtime": 3600.5,
            "sorties": 3,
            "landings": 3,
            "kills": 4,
            "pvp": 1,
            "crashes": 0,
            "ejections": 0,
        },
    ],
}

BOT_PROFILE = {
    "ucid": "u-1",
    "name": "Viper",
    "found": True,
    "discord_id": 42,
    "rating": None,
    "ucids": [{"ucid": "u-1", "name": "Viper"}],
    "totals": {
        "playtime": 7200,
        "sessions": 5,
        "sorties": 9,
        "kills": 18,
        "deaths": 4,
        "landings": 8,
        "air_starts": None,
    },
    "per_aircraft": [{"aircraft": "F-16C_50", "playtime": 5400, "sessions": 4}],
    "per_server": [{"server_name": "VEAF - Public 1", "playtime": 7200, "sessions": 5}],
    "recent": [
        {
            "hop_on": "2026-12-01T20:00:00",
            "hop_off": "2026-12-01T21:30:00",
            "slot": "F-16C_50",
            "server_name": "VEAF - Public 1",
            "mission_name": "Foothold",
            "playtime": 5400,
        },
        {
            "hop_on": "2026-12-01T18:00:00",
            "hop_off": None,
            "slot": "F-16C_50",
            "server_name": "VEAF - Public 1",
            "mission_name": "Foothold",
            "playtime": None,
        },
    ],
}
BOT_STANDING = {
    "period": "quarter",
    "floor": 10,
    "size": 40,
    "place": 7,
    "value": 4.5,
    "sorties": 12,
    "cuts": {"top10": 3.1, "quarter": 3.4, "half": 1.9},
    "air_starts": True,
}
BOT_CARRIER = {
    "ucid": "u-1",
    "name": "Viper",
    "totals": {"traps": 12, "perfect": 1, "night": 2, "average_points": 3.4, "last_trap": "2026-12-01T21:20:00"},
    "traps": [
        {
            "id": i,
            "time": "2026-12-01T21:20:00",
            "unit_type": "FA-18C_hornet",
            "grade": "OK",
            "points": 4,
            "wire": 3,
            "night": False,
            "comment": "",
            "has_sheet": False,
        }
        for i in range(12)
    ],
    "achievements": [{"id": "first", "mark": "1", "earned": True, "have": 12, "need": 1}],
    "page": 1,
    "truncated": False,
}


async def _create_pilot(db: AsyncSession, ucid: str = "u-1", nickname: str = "ViperVEAF"):
    player = PlayerFactory.build(ucid=ucid, nickname="Viper")
    db.add(player)
    await db.flush()
    user = UserFactory.build(nickname=nickname, player_id=player.id)
    db.add(user)
    await db.commit()
    return user


async def _member_headers(db: AsyncSession, status: int = User.STATUS_MEMBER) -> dict:
    """Authorization header of a signed-in viewer with *status*."""
    viewer = UserFactory.build(nickname=f"Viewer{status}", status=status)
    db.add(viewer)
    await db.commit()
    return {"Authorization": f"Bearer {create_access_token(viewer.id, viewer.get_roles_list())}"}


# --- Server page ---


@pytest.mark.asyncio
async def test_server_site_stats_returns_the_three_blocks(client: AsyncClient):
    # GIVEN
    activity = AsyncMock(return_value=BOT_ACTIVITY)

    # WHEN
    with (
        patch("app.services.dcsbot.get_stats_activity", new=activity),
        patch("app.services.dcsbot.get_stats_hours", new=AsyncMock(return_value=BOT_HOURS)),
        patch("app.services.dcsbot.get_stats_aircraft", new=AsyncMock(return_value=BOT_AIRCRAFT)),
    ):
        response = await client.get("/api/dcsbot/servers/VEAF - Public 1/site-stats")

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["activity"]["weeks"][0] == {"week": "2026-W48", "playtime": 36000, "pilots": 12, "sorties": 40}
    assert len(data["hours"]["hours"]) == 24
    assert data["aircraft"]["rows"] == [{"slot": "F-16C_50", "playtime": 720000, "sessions": 310}]
    activity.assert_awaited_once_with("VEAF - Public 1", "90d")


@pytest.mark.asyncio
async def test_server_site_stats_hides_unanswered_or_malformed_blocks(client: AsyncClient):
    # GIVEN a bot without the activity route and with an hours answer of another shape
    with (
        patch("app.services.dcsbot.get_stats_activity", new=AsyncMock(return_value=None)),
        patch("app.services.dcsbot.get_stats_hours", new=AsyncMock(return_value={"hours": "unexpected"})),
        patch("app.services.dcsbot.get_stats_aircraft", new=AsyncMock(return_value=BOT_AIRCRAFT)),
    ):
        # WHEN
        response = await client.get("/api/dcsbot/servers/srv/site-stats")

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["activity"] is None
    assert data["hours"] is None
    assert data["aircraft"] is not None


@pytest.mark.asyncio
async def test_server_site_stats_rejects_unknown_window(client: AsyncClient):
    # WHEN
    response = await client.get("/api/dcsbot/servers/srv/site-stats", params={"window": "2y"})

    # THEN
    assert response.status_code == 422


# --- Leaderboard ---


@pytest.mark.asyncio
async def test_leaderboard_ranks_rows_and_links_site_accounts(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    await _create_pilot(db_session)
    fetch = AsyncMock(return_value=BOT_LEADERBOARD)

    # WHEN
    with patch("app.services.dcsbot.get_stats_leaderboard", new=fetch):
        response = await client.get(
            "/api/dcsbot/leaderboard", params={"metric": "kd_ratio", "period": "all", "offset": 50}
        )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["available"] is True
    assert data["metric"] == "kd_ratio"
    assert [(r["rank"], r["name"], r["nickname"]) for r in data["rows"]] == [
        (51, "Viper", "ViperVEAF"),
        (52, "", None),
    ]
    assert data["rows"][0]["value"] == 4.5
    assert "ucid" not in response.text
    fetch.assert_awaited_once_with("kd_ratio", "all", 50)


@pytest.mark.asyncio
async def test_leaderboard_unavailable_when_bot_does_not_answer(client: AsyncClient):
    # WHEN
    with patch("app.services.dcsbot.get_stats_leaderboard", new=AsyncMock(return_value=None)):
        response = await client.get("/api/dcsbot/leaderboard")

    # THEN
    assert response.status_code == 200
    assert response.json() == {
        "available": False,
        "metric": "playtime",
        "period": "all",
        "offset": 0,
        "limit": 50,
        "has_next": False,
        "rows": [],
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("params", [{"metric": "drop table"}, {"period": "decade"}, {"offset": -1}])
async def test_leaderboard_rejects_unknown_parameters(client: AsyncClient, params: dict):
    # WHEN
    response = await client.get("/api/dcsbot/leaderboard", params=params)

    # THEN
    assert response.status_code == 422


# --- Pilot profile ---


@pytest.mark.asyncio
async def test_user_site_stats_maps_profile_and_carrier(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = await _create_pilot(db_session)
    pilot = AsyncMock(return_value={"profile": BOT_PROFILE, "standing": BOT_STANDING, "progress": None})

    # WHEN
    with (
        patch("app.services.dcsbot.get_stats_pilot", new=pilot),
        patch("app.services.dcsbot.get_stats_carrier_pilot", new=AsyncMock(return_value=BOT_CARRIER)),
    ):
        response = await client.get(f"/api/users/{user.id}/dcs-site-stats", headers=await _member_headers(db_session))

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["has_player"] is True
    assert data["totals"]["sorties"] == 9
    assert data["per_aircraft"] == [{"aircraft": "F-16C_50", "playtime": 5400, "sessions": 4}]
    assert [r["playtime"] for r in data["recent"]] == [5400, None]
    assert data["carrier"]["totals"]["traps"] == 12
    assert len(data["carrier"]["traps"]) == 10
    assert "u-1" not in response.text
    assert "discord_id" not in response.text
    assert data["standing"]["place"] == 7
    assert data["standing"]["cuts"]["quarter"] == 3.4
    pilot.assert_awaited_once_with("u-1")


@pytest.mark.asyncio
async def test_user_site_stats_hides_blocks_bot_does_not_answer(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a pilot the bot does not know, and no carrier plugin
    user = await _create_pilot(db_session)
    unknown = {"profile": {**BOT_PROFILE, "found": False}, "standing": {**BOT_STANDING, "place": None}}

    # WHEN
    with (
        patch("app.services.dcsbot.get_stats_pilot", new=AsyncMock(return_value=unknown)),
        patch("app.services.dcsbot.get_stats_carrier_pilot", new=AsyncMock(return_value=None)),
    ):
        response = await client.get(f"/api/users/{user.id}/dcs-site-stats")

    # THEN
    assert response.status_code == 200
    assert response.json() == {
        "has_player": True,
        "totals": None,
        "per_aircraft": [],
        "recent": [],
        "standing": None,
        "carrier": None,
    }


@pytest.mark.asyncio
async def test_user_site_stats_without_player(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = UserFactory.build(nickname="NoPilot", player_id=None)
    db_session.add(user)
    await db_session.commit()

    # WHEN
    response = await client.get(f"/api/users/{user.id}/dcs-site-stats")

    # THEN
    assert response.status_code == 200
    assert response.json()["has_player"] is False


@pytest.mark.asyncio
async def test_leaderboard_skips_malformed_rows_and_keeps_next_page(client: AsyncClient):
    # GIVEN a page of two rows where one is not a row and one has a figure of another type
    answer = {
        **BOT_LEADERBOARD,
        "limit": 2,
        "rows": [None, {**BOT_LEADERBOARD["rows"][0], "kills": "many"}, BOT_LEADERBOARD["rows"][1]],
    }

    # WHEN
    with patch("app.services.dcsbot.get_stats_leaderboard", new=AsyncMock(return_value=answer)):
        response = await client.get("/api/dcsbot/leaderboard", params={"offset": 50})

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert [(r["rank"], r["playtime"]) for r in data["rows"]] == [(52, 3600.5)]
    assert data["has_next"] is True


@pytest.mark.asyncio
async def test_user_site_stats_profile_of_another_shape_hides_the_blocks(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = await _create_pilot(db_session)

    # WHEN
    with (
        patch("app.services.dcsbot.get_stats_pilot", new=AsyncMock(return_value={"profile": []})),
        patch("app.services.dcsbot.get_stats_carrier_pilot", new=AsyncMock(return_value=None)),
    ):
        response = await client.get(f"/api/users/{user.id}/dcs-site-stats")

    # THEN
    assert response.status_code == 200
    assert response.json()["totals"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "viewer_status",
    [None, User.STATUS_CADET, User.STATUS_GUEST],
    ids=["anonymous", "cadet", "guest"],
)
async def test_user_site_stats_recent_sessions_are_for_members_only(
    client: AsyncClient, db_session: AsyncSession, viewer_status: int | None
):
    # GIVEN
    user = await _create_pilot(db_session)
    headers = await _member_headers(db_session, viewer_status) if viewer_status is not None else {}
    pilot = {"profile": BOT_PROFILE, "standing": BOT_STANDING, "progress": None}

    # WHEN
    with (
        patch("app.services.dcsbot.get_stats_pilot", new=AsyncMock(return_value=pilot)),
        patch("app.services.dcsbot.get_stats_carrier_pilot", new=AsyncMock(return_value=None)),
    ):
        response = await client.get(f"/api/users/{user.id}/dcs-site-stats", headers=headers)

    # THEN the rest of the record stays public
    assert response.status_code == 200
    data = response.json()
    assert data["recent"] == []
    assert data["per_aircraft"] != []
    assert data["standing"]["place"] == 7
    assert "Foothold" not in response.text

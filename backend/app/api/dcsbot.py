import asyncio
import logging
from typing import TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_user_if_token
from app.database import get_db
from app.models.dcs import Player
from app.models.user import User
from app.schemas.dcs import (
    DcsBotAttendanceOut,
    DcsBotPageOut,
    DcsBotServerDetailOut,
    DcsBotServerDetailPageOut,
    DcsBotServerOut,
    DcsBotStatsOut,
    MissionInfoOut,
    PlayerEntryOut,
    SunStateOut,
    TopMissionOut,
    TopModuleOut,
    TopTheatreOut,
    WeatherInfoOut,
)
from app.schemas.dcs_stats import (
    ActivityOut,
    ActivityWindow,
    AircraftOut,
    HoursOut,
    LeaderboardMetric,
    LeaderboardOut,
    LeaderboardRowOut,
    ServerSiteStatsOut,
    StatsPeriod,
)
from app.services import dcsbot as dcsbot_service
from app.services.sun_position import _DEFAULT_SUN_STATE, get_sun_state, parse_mission_datetime

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/dcsbot", tags=["dcsbot"])

ModelT = TypeVar("ModelT", bound=BaseModel)


def parse_bot_block(model: type[ModelT], data: dict | None) -> ModelT | None:
    """One block of a bot answer as *model*, or None: an answer of another shape hides the block."""
    if data is None:
        return None
    try:
        return model.model_validate(data)
    except ValidationError:
        logger.warning("Unexpected DCSServerBot answer for %s", model.__name__, exc_info=True)
        return None


def _enrich_mission(mission_raw: dict | None) -> MissionInfoOut | None:
    """Build MissionInfoOut with sun state and formatted time fields."""
    if not mission_raw:
        return None
    mission = MissionInfoOut(**mission_raw)
    if mission.date_time:
        dt = parse_mission_datetime(mission.date_time)
        if dt:
            mission.sun_state = SunStateOut(**get_sun_state(dt, mission.theatre))
            mission.mission_time = dt.strftime("%H:%M")
            mission.mission_date_time = dt.strftime("%d/%m/%Y %H:%M")
        else:
            mission.sun_state = SunStateOut(**_DEFAULT_SUN_STATE)
    return mission


def _campaign_fields(server_raw: dict) -> dict:
    """Whether the server runs a persistent campaign, as its mission told the bot (#356), and the key of its map.

    A bot or a mission too old to say, and a mission with no campaign, are no campaign: the live map."""
    campaign = server_raw.get("campaign")
    if not isinstance(campaign, dict) or campaign.get("persistent") is not True:
        return {"campaign_server": False, "campaign_key": None}
    key = campaign.get("key")
    return {"campaign_server": True, "campaign_key": key if isinstance(key, str) and key else None}


@router.get("/servers", response_model=DcsBotPageOut)
async def get_dcsbot_servers(force_refresh: bool = False):
    if force_refresh:
        dcsbot_service.get_servers.invalidate_if_older(10)
        dcsbot_service.get_server_stats.invalidate_if_older(10)

    servers_data = await dcsbot_service.get_servers()
    stats_data = await dcsbot_service.get_server_stats()

    if servers_data is None:
        return DcsBotPageOut(servers=[], stats=None)

    items = []
    for s in servers_data:
        players_raw = s.get("players") or []
        items.append(
            DcsBotServerOut(
                name=s.get("name", ""),
                status=s.get("status", "Unknown"),
                num_players=len(players_raw),
                **_campaign_fields(s),
                mission=_enrich_mission(s.get("mission")),
                players=[PlayerEntryOut(**p) for p in players_raw],
            )
        )

    stats_out = None
    if stats_data:
        stats_out = DcsBotStatsOut(
            total_players=stats_data.get("totalPlayers", 0),
            active_players=stats_data.get("activePlayers", 0),
            total_sorties=stats_data.get("totalSorties", 0),
            avg_playtime=stats_data.get("avgPlaytime", 0),
            total_kills=stats_data.get("totalKills", 0),
            total_deaths=stats_data.get("totalDeaths", 0),
            total_pvp_kills=stats_data.get("totalPvPKills", 0),
            total_pvp_deaths=stats_data.get("totalPvPDeaths", 0),
        )

    return DcsBotPageOut(servers=items, stats=stats_out)


def _build_stats(stats_data: dict) -> DcsBotStatsOut:
    """Build DcsBotStatsOut from DCSServerBot API response (camelCase keys)."""
    return DcsBotStatsOut(
        total_players=stats_data.get("totalPlayers", 0),
        active_players=stats_data.get("activePlayers", 0),
        total_sorties=stats_data.get("totalSorties", 0),
        avg_playtime=stats_data.get("avgPlaytime", 0),
        total_kills=stats_data.get("totalKills", 0),
        total_deaths=stats_data.get("totalDeaths", 0),
        total_pvp_kills=stats_data.get("totalPvPKills", 0),
        total_pvp_deaths=stats_data.get("totalPvPDeaths", 0),
    )


@router.get("/servers/{server_name}", response_model=DcsBotServerDetailPageOut)
async def get_dcsbot_server(
    server_name: str,
    user: User | None = Depends(get_user_if_token),
):
    servers_data = await dcsbot_service.get_server(server_name)
    if not servers_data:
        raise HTTPException(status_code=404, detail="Serveur non trouvé")

    s = servers_data[0]
    players_raw = s.get("players") or []
    weather_raw = s.get("weather")

    # Only expose password to authenticated cadets and members
    password = s.get("password")
    if not (user and (user.is_cadet or user.is_member)):
        password = None

    server_out = DcsBotServerDetailOut(
        name=s.get("name", ""),
        status=s.get("status", "Unknown"),
        num_players=len(players_raw),
        **_campaign_fields(s),
        address=s.get("address"),
        password=password,
        restart_time=str(s["restart_time"]) if s.get("restart_time") else None,
        mission=_enrich_mission(s.get("mission")),
        players=[PlayerEntryOut(**p) for p in players_raw],
        weather=WeatherInfoOut(**weather_raw) if weather_raw else None,
    )

    # Per-server stats (camelCase keys from DCSServerBot API)
    stats_data = await dcsbot_service.get_server_stats_by_name(server_name)
    stats_out = _build_stats(stats_data) if stats_data else None

    # Attendance (snake_case keys, optional)
    attendance_data = await dcsbot_service.get_server_attendance(server_name)
    attendance_out = None
    if attendance_data:
        attendance_out = DcsBotAttendanceOut(
            current_players=attendance_data.get("current_players", 0),
            unique_players_24h=attendance_data.get("unique_players_24h", 0),
            total_playtime_hours_24h=attendance_data.get("total_playtime_hours_24h", 0),
            discord_members_24h=attendance_data.get("discord_members_24h", 0),
            unique_players_7d=attendance_data.get("unique_players_7d", 0),
            total_playtime_hours_7d=attendance_data.get("total_playtime_hours_7d", 0),
            discord_members_7d=attendance_data.get("discord_members_7d", 0),
            unique_players_30d=attendance_data.get("unique_players_30d", 0),
            total_playtime_hours_30d=attendance_data.get("total_playtime_hours_30d", 0),
            discord_members_30d=attendance_data.get("discord_members_30d", 0),
            total_sorties=attendance_data.get("total_sorties"),
            total_kills=attendance_data.get("total_kills"),
            total_deaths=attendance_data.get("total_deaths"),
            total_pvp_kills=attendance_data.get("total_pvp_kills"),
            total_pvp_deaths=attendance_data.get("total_pvp_deaths"),
            top_theatres=[TopTheatreOut(**t) for t in attendance_data.get("top_theatres") or []],
            top_missions=[TopMissionOut(**m) for m in attendance_data.get("top_missions") or []],
            top_modules=[TopModuleOut(**m) for m in attendance_data.get("top_modules") or []],
        )

    return DcsBotServerDetailPageOut(server=server_out, stats=stats_out, attendance=attendance_out)


@router.get("/servers/{server_name}/site-stats", response_model=ServerSiteStatsOut)
async def get_dcsbot_server_site_stats(server_name: str, window: ActivityWindow = "90d"):
    """Weekly activity, hours of play and most flown aircraft of one server, from the bot's site views."""
    activity, hours, aircraft = await asyncio.gather(
        dcsbot_service.get_stats_activity(server_name, window),
        dcsbot_service.get_stats_hours(server_name),
        dcsbot_service.get_stats_aircraft(server_name),
    )
    return ServerSiteStatsOut(
        activity=parse_bot_block(ActivityOut, activity),
        hours=parse_bot_block(HoursOut, hours),
        aircraft=parse_bot_block(AircraftOut, aircraft),
    )


async def _site_nicknames(db: AsyncSession, ucids: list[str]) -> dict[str, str]:
    """Site nickname of each pilot of *ucids* who has a site account, keyed by UCID."""
    if not ucids:
        return {}
    result = await db.execute(
        select(Player.ucid, User.nickname).join(User, User.player_id == Player.id).where(Player.ucid.in_(ucids))
    )
    return {ucid: nickname for ucid, nickname in result.all()}


@router.get("/leaderboard", response_model=LeaderboardOut)
async def get_dcsbot_leaderboard(
    metric: LeaderboardMetric = "playtime",
    period: StatsPeriod = "all",
    offset: int = Query(0, ge=0, le=10_000),
    db: AsyncSession = Depends(get_db),
):
    """One page of the all-servers leaderboard. UCIDs stay here: a row links to the site profile instead."""
    data = await dcsbot_service.get_stats_leaderboard(metric, period, offset)
    rows_raw = (data or {}).get("rows")
    if data is None or not isinstance(rows_raw, list):
        return LeaderboardOut(available=False, metric=metric, period=period, offset=offset)

    rows_raw = [r for r in rows_raw if isinstance(r, dict)]
    limit = data.get("limit") if isinstance(data.get("limit"), int) and data.get("limit") > 0 else 50
    nicknames = await _site_nicknames(db, [str(r.get("ucid")) for r in rows_raw if r.get("ucid")])
    rows = []
    for index, raw in enumerate(rows_raw):
        fields = {k: v for k, v in raw.items() if k in LeaderboardRowOut.model_fields and v is not None}
        fields.pop("nickname", None)
        row = parse_bot_block(
            LeaderboardRowOut,
            {**fields, "rank": offset + index + 1, "nickname": nicknames.get(str(raw.get("ucid")))},
        )
        if row is not None:
            rows.append(row)
    return LeaderboardOut(
        available=True,
        metric=str(data.get("metric") or metric),
        period=str(data.get("period") or period),
        offset=offset,
        limit=limit,
        # from the bot's own row count: a row dropped here must not hide the next page
        has_next=len(rows_raw) >= limit,
        rows=rows,
    )

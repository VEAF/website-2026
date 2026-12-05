"""DTOs of the statistics DCSServerBot computes for its public site (/serverapi/stats/*).

The bot answers the dicts of its services/webservice/site_reads.py; these models keep the fields the
pages show and drop the rest. Identifiers the bot sends (UCIDs, Discord ids) never leave the backend:
a leaderboard row carries the site nickname of its pilot instead, when the pilot has a site account.
"""

from typing import Literal

from pydantic import BaseModel, Field

ActivityWindow = Literal["30d", "90d", "1y", "all"]
LeaderboardMetric = Literal[
    "playtime", "air_targets", "ships", "air_defence", "ground_targets", "kd_ratio", "pvp_kd_ratio"
]
StatsPeriod = Literal["all", "today", "yesterday", "day", "week", "month", "quarter", "halfyear", "year"]


# --- Server page ---


class ActivityWeekOut(BaseModel):
    week: str
    playtime: int = 0
    pilots: int = 0
    sorties: int = 0


class ActivityOut(BaseModel):
    window: str
    weeks: list[ActivityWeekOut] = Field(default_factory=list)
    air_starts: bool = False


class HourOut(BaseModel):
    hour: int
    seconds: int = 0
    sessions: int = 0


class WeekdayOut(BaseModel):
    dow: int
    seconds: int = 0
    sessions: int = 0


class HoursOut(BaseModel):
    hours: list[HourOut] = Field(default_factory=list)
    weekdays: list[WeekdayOut] = Field(default_factory=list)


class AircraftRowOut(BaseModel):
    slot: str
    playtime: int = 0
    sessions: int = 0


class AircraftOut(BaseModel):
    rows: list[AircraftRowOut] = Field(default_factory=list)


class ServerSiteStatsOut(BaseModel):
    """Each block is None when the bot did not answer it: the page hides that block."""

    activity: ActivityOut | None = None
    hours: HoursOut | None = None
    aircraft: AircraftOut | None = None


# --- Leaderboard ---


class LeaderboardRowOut(BaseModel):
    rank: int
    name: str = ""
    nickname: str | None = None  # site account of the pilot, for the profile link
    value: float = 0
    aircraft: str = ""
    playtime: float = 0
    sorties: float = 0
    landings: float = 0
    kills: float = 0
    pvp: float = 0
    crashes: float = 0
    ejections: float = 0


class LeaderboardOut(BaseModel):
    available: bool
    metric: str
    period: str
    offset: int = 0
    limit: int = 50
    has_next: bool = False
    rows: list[LeaderboardRowOut] = Field(default_factory=list)


# --- Pilot profile ---


class PilotTotalsOut(BaseModel):
    playtime: int = 0
    sessions: int = 0
    sorties: int = 0
    kills: int = 0
    deaths: int = 0
    landings: int = 0


class PilotAircraftOut(BaseModel):
    aircraft: str
    playtime: int = 0
    sessions: int = 0


class PilotSessionOut(BaseModel):
    hop_on: str | None = None
    hop_off: str | None = None
    slot: str | None = None
    server_name: str | None = None
    mission_name: str | None = None
    playtime: int | None = None


class StandingCutsOut(BaseModel):
    top10: float | None = None
    quarter: float | None = None
    half: float | None = None


class PilotStandingOut(BaseModel):
    period: str
    floor: int = 0
    size: int = 0
    place: int | None = None
    value: float | None = None
    sorties: int = 0
    cuts: StandingCutsOut = Field(default_factory=StandingCutsOut)


class CarrierTotalsOut(BaseModel):
    traps: int = 0
    perfect: int = 0
    night: int = 0
    average_points: float | None = None
    last_trap: str | None = None


class CarrierTrapOut(BaseModel):
    time: str | None = None
    unit_type: str = ""
    grade: str = ""
    points: float = 0
    wire: int | None = None
    night: bool = False


class CarrierAchievementOut(BaseModel):
    id: str
    mark: str
    earned: bool = False
    have: int = 0
    need: int = 0


class PilotCarrierOut(BaseModel):
    totals: CarrierTotalsOut = Field(default_factory=CarrierTotalsOut)
    traps: list[CarrierTrapOut] = Field(default_factory=list)
    achievements: list[CarrierAchievementOut] = Field(default_factory=list)


class UserSiteStatsOut(BaseModel):
    """A block is None when the bot did not answer it, or (profile) when the pilot never flew there."""

    has_player: bool
    totals: PilotTotalsOut | None = None
    per_aircraft: list[PilotAircraftOut] = Field(default_factory=list)
    recent: list[PilotSessionOut] = Field(default_factory=list)  # members only
    standing: PilotStandingOut | None = None
    carrier: PilotCarrierOut | None = None

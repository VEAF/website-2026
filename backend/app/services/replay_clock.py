"""Where a Tacview file's time lies on the real clock, despite the pauses of the server (VEAF/website-2026#347).

An empty VEAF server pauses (`pause_without_clients`): DCS then stops, and so does Tacview, whose file never holds the
time of a pause. A Tacview offset is mission time, not real time: offset t is the moment the mission had run t seconds
since the file opened. The recorded radio is kept on the real clock, so the site needs, for a file, the real-time
ranges where the mission ran, and the offset each one starts at.

The bot gives them (`GET /api/v1/replays/{id}/clock`): its monitoring writes, every minute and for every server, a
`serverstats` row with the real time, the status (`RUNNING` / `PAUSED`) and the mission time (DCS's start time of the
mission plus its model time, in whole seconds). Measured on the bot's database (2026-12-21):

* one row every 60 s, kept 30 days (the radio itself is kept 30 days);
* while PAUSED, the mission time does not move, and its value is exact: the model time the pause stopped at;
* while RUNNING, the value lags: it is the mission time DCS gave at the bot's last poll, up to a minute before the row.

So a pause gives the exact offset a run ends at, and the next run starts at; the real time of a run is only known to
some seconds: each row bounds it, and the run is placed at the middle of the bounds (most often a few seconds wide,
at most a minute). Inside a run, the real clock and the Tacview clock move together, second for second.

The offset 0 of the file has the mission time `ReferenceTime` (DCS's mission clock, which Tacview writes in UTC: the
mission's own time minus the time zone of its map) and the real time `RecordingTime`. A map's time zone is a whole
number of half hours, so the mission time of offset 0 is the value, among those equal to `ReferenceTime` modulo
30 minutes, just below the first row of the file.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta

#: the bot polls DCS for its mission time every minute; a row's mission time is at most this old (a little margin)
LAG_MAX_S = 65.0

#: a map's time zone is a whole number of half hours
ZONE_STEP_S = 1800

#: a run shorter than this is noise (a mission time rounded to the second)
MIN_RUN_S = 0.5

RUNNING, PAUSED = "RUNNING", "PAUSED"

NO_CLOCK = (
    "Le bot n'a pas gardé l'horloge de cette mission (il la garde 30 jours) : impossible d'y caler la radio sans "
    "risquer de la décaler."
)
BAD_CLOCK = "L'horloge que le bot a gardée pour cette mission ne correspond pas au fichier : radio non calée."


@dataclass(frozen=True)
class Sample:
    """One `serverstats` row: real time, status, mission time in seconds."""

    time: datetime
    status: str
    mission_time: float


@dataclass(frozen=True)
class Run:
    """A stretch of the file where the mission ran: it starts at Tacview `offset`, lasts `length` seconds, and its
    first frame happened at the real time `wall`, give or take `slack` seconds."""

    offset: float
    length: float
    wall: datetime
    slack: float

    @property
    def end(self) -> float:
        return self.offset + self.length

    @property
    def wall_end(self) -> datetime:
        return self.wall + timedelta(seconds=self.length)


@dataclass
class _Plateau:
    """Rows in a row of one pause: the mission time it stopped at, the first and last row that show it."""

    value: float
    first: datetime
    last: datetime
    # one row only: its value may still be the poll before the pause, up to LAG_MAX_S low
    alone: bool = False


def _seconds_of_day(moment: datetime) -> float:
    return moment.hour * 3600 + moment.minute * 60 + moment.second + moment.microsecond / 1e6


def _start_value(first: Sample, real0: datetime, reference: datetime) -> float | None:
    """The mission time of offset 0, or None when the rows cannot belong to this file."""
    # the mission time of the first row, less a whole number of half hours, is ReferenceTime's time of day; a few
    # seconds of rounding either way
    elapsed = (first.mission_time - _seconds_of_day(reference) + 5) % ZONE_STEP_S - 5
    # the mission cannot have run longer than the real time between the file's start and that row
    if elapsed > (first.time - real0).total_seconds() + 5:
        return None
    return first.mission_time - elapsed


def _groups(samples: list[Sample]) -> list[tuple[str, list[Sample]]]:
    """Consecutive rows of one status."""
    groups: list[tuple[str, list[Sample]]] = []
    for sample in samples:
        if groups and groups[-1][0] == sample.status:
            groups[-1][1].append(sample)
        else:
            groups.append((sample.status, [sample]))
    return groups


def _place(
    bounds: list[tuple[datetime, datetime]], fallback: list[tuple[datetime, datetime]]
) -> tuple[datetime, float]:
    """The middle of the bounds, and half their width; the fallback bounds alone when they do not meet."""
    for chosen in (bounds, fallback):
        if not chosen:
            continue
        lo = max(b[0] for b in chosen)
        hi = min(b[1] for b in chosen)
        if lo <= hi:
            half = (hi - lo).total_seconds() / 2
            return lo + timedelta(seconds=half), half
    # the rows contradict one another: the latest lower bound, a minute either way
    lo = max(b[0] for b in (fallback or bounds))
    return lo, LAG_MAX_S


def timeline(samples: list[Sample], real0: datetime, reference: datetime, duration: float) -> list[Run] | str:
    """The runs of a file, in order, from its clock rows; or the reason they cannot be known.

    *samples* are the rows of the file's mission, from its start (the bot's route); *real0* and *reference* the real
    and mission times of offset 0 (`RecordingTime`, `ReferenceTime`); *duration* the file's length in seconds.
    """
    rows = sorted((s for s in samples if s.status in (RUNNING, PAUSED)), key=lambda s: s.time)
    rows = [s for s in rows if s.time >= real0]
    # the mission time of offset 0 is found modulo half an hour: the first row must come before the next half hour
    # (the bot purges the oldest rows first, so a file near the end of the 30 days may have lost its first ones)
    if not rows or (rows[0].time - real0).total_seconds() > ZONE_STEP_S - LAG_MAX_S:
        return NO_CLOCK
    start = _start_value(rows[0], real0, reference)
    if start is None:
        return BAD_CLOCK
    end = start + duration

    # the pauses, in order: a pause's value is the last row's (the first can still carry the mission time of the
    # poll before the pause)
    plateaus: list[_Plateau] = []
    for status, group in _groups(rows):
        if status == PAUSED:
            plateaus.append(_Plateau(group[-1].mission_time, group[0].time, group[-1].time, len(group) == 1))

    runs: list[Run] = []
    # each run goes from the file's start or a pause (`before`) to a pause or the file's end (`after`)
    edges: list[_Plateau | None] = [None, *plateaus, None]
    for before, after in zip(edges, edges[1:], strict=False):
        first_value = start if before is None else before.value
        last_value = end if after is None else after.value
        length = min(last_value, end) - first_value
        if length < MIN_RUN_S:
            continue
        span = last_value - first_value  # the run's whole length, beyond the file's end too
        if before is None:
            # the file opens with the mission: offset 0 is RecordingTime, exactly
            runs.append(Run(0.0, length, real0, 0.0))
            continue
        between = [s for s in rows if s.time > before.last and (after is None or s.time < after.first)]
        # resumed after the last row of the pause, by the next row
        following = next((s for s in rows if s.time > before.last), None)
        upper = following.time if following else before.last + timedelta(seconds=LAG_MAX_S)
        # a pause seen by one row may carry a value up to LAG_MAX_S low: the run then starts that much earlier
        lower = before.last - timedelta(seconds=LAG_MAX_S) if before.alone else before.last
        hard: list[tuple[datetime, datetime]] = [(lower, upper)]
        if after is not None:
            # paused after the last row before the pause, by its first row
            preceding = [s for s in rows if s.time < after.first]
            lower = preceding[-1].time if preceding else after.first - timedelta(seconds=LAG_MAX_S)
            hard.append((lower - timedelta(seconds=span), after.first - timedelta(seconds=span)))
        soft = list(hard)
        for sample in between:
            if sample.status != RUNNING:
                continue
            ran = sample.mission_time - first_value
            if ran <= 0:
                continue  # a value from before the resume: says nothing
            if ran >= span:
                soft.append((datetime.min.replace(tzinfo=real0.tzinfo), sample.time - timedelta(seconds=span)))
            else:
                # the value was read by DCS between LAG_MAX_S before the row and the row
                soft.append((sample.time - timedelta(seconds=LAG_MAX_S + ran), sample.time - timedelta(seconds=ran)))
        wall, slack = _place(soft, hard)
        if runs and wall < runs[-1].wall_end:
            wall = runs[-1].wall_end  # two runs cannot overlap on the real clock
        runs.append(Run(first_value - start, length, wall, slack))
    return runs

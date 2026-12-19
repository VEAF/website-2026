import re
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


class SitacKeyIn(BaseModel):
    key: str = Field(min_length=1, max_length=255)


class SwitchIn(SitacKeyIn):
    off: bool


def _aware(value: datetime | None) -> datetime | None:
    # a time without a zone is UTC, as the site gives them
    return value.replace(tzinfo=UTC) if value is not None and value.tzinfo is None else value


class SaveBufferIn(SitacKeyIn):
    """D4: the period of the buffer from `since` to `until`, both inside it; one left out = the buffer's end."""

    since: datetime | None = None
    until: datetime | None = None

    _zone = field_validator("since", "until")(_aware)


class StartIn(SitacKeyIn):
    # D5: the time of the buffer the recording begins with (inside the buffer); none = from now
    since: datetime | None = None

    _zone = field_validator("since")(_aware)


class StopIn(SitacKeyIn):
    origin: Literal["recorder", "schedule"] = "recorder"


class MarkIn(SitacKeyIn):
    # made one line and checked against MARK_TEXT_MAX by the route, which says what is wrong in French
    text: str = Field(max_length=1000)
    # ticket 09: the moment shown while looking back (epoch seconds); none: now
    at: float | None = None


class MarkOut(BaseModel):
    """A mark of the timeline (ticket 07): its time (ISO), its text and who dropped it."""

    t: str
    text: str
    by: str | None = None


class ScheduleIn(SitacKeyIn):
    days: list[int] = Field(min_length=1, max_length=7)
    start: str
    end: str
    label: str | None = Field(default=None, max_length=64)

    @field_validator("days")
    @classmethod
    def _days(cls, value: list[int]) -> list[int]:
        if any(d < 0 or d > 6 for d in value):
            raise ValueError("days are 0 (Monday) to 6 (Sunday)")
        return sorted(set(value))

    @field_validator("start", "end")
    @classmethod
    def _time(cls, value: str) -> str:
        if not _HHMM.match(value):
            raise ValueError("HH:MM")
        return value


def minutes_of(value: str) -> int:
    hours, minutes = value.split(":")
    return int(hours) * 60 + int(minutes)


def hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


class ScheduleOut(BaseModel):
    id: int
    days: list[int]
    start: str
    end: str
    label: str | None = None
    created_by: str


class RunOut(BaseModel):
    id: int
    started_at: str | None = None
    by: str | None = None
    # D5: the stop comes SITAC_RECORDING_AUTO_STOP_MINUTES after this time
    auto_stop_from: str | None = None


class BufferSegment(BaseModel):
    since: str
    until: str


class BufferOut(BaseModel):
    # D2: the last SITAC_RECORDING_BUFFER_MINUTES of recorded flight, the pauses not counted
    since: str
    until: str
    # the stretches of flight between them; the gaps between two are pauses (nobody on the server, a restart)
    segments: list[BufferSegment] = Field(default_factory=list)


class RecordingStatusOut(BaseModel):
    # the site records this server (D1) and the recorder runs on the backend
    available: bool
    # « Désactiver l'enregistrement » (D3)
    off: bool = False
    # the red dot: the recorder or a schedule records now
    recording: bool = False
    can_record: bool = False
    can_watch_buffer: bool = False
    # what the roles see; the server's id opens its buffer in the player (ticket 03)
    server_id: int | None = None
    buffering: bool | None = None
    buffer: BufferOut | None = None
    buffer_minutes: int | None = None
    auto_stop_minutes: int | None = None
    recorder: RunOut | None = None
    schedule: RunOut | None = None
    schedules: list[ScheduleOut] | None = None


class SavedOut(BaseModel):
    id: int

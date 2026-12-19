import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


class SitacKeyIn(BaseModel):
    key: str = Field(min_length=1, max_length=255)


class SwitchIn(SitacKeyIn):
    off: bool


class SaveBufferIn(SitacKeyIn):
    """All the buffer, or the period from `since` to `until`, or the last `minutes`."""

    since: datetime | None = None
    until: datetime | None = None
    minutes: int | None = Field(default=None, ge=1, le=24 * 60)


class StartIn(SitacKeyIn):
    # the minutes of the buffer the recording begins with; none = from now
    head_minutes: int | None = Field(default=None, ge=0, le=24 * 60)


class StopIn(SitacKeyIn):
    origin: Literal["recorder", "schedule"] = "recorder"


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


class BufferOut(BaseModel):
    since: str
    until: str


class RecordingStatusOut(BaseModel):
    # the site records this server (D1) and the recorder runs on the backend
    available: bool
    # « Désactiver l'enregistrement » (D3)
    off: bool = False
    # the red dot: the recorder or a schedule records now
    recording: bool = False
    can_record: bool = False
    can_watch_buffer: bool = False
    # what the roles see
    buffering: bool | None = None
    buffer: BufferOut | None = None
    buffer_minutes: int | None = None
    auto_stop_minutes: int | None = None
    recorder: RunOut | None = None
    schedule: RunOut | None = None
    schedules: list[ScheduleOut] | None = None


class SavedOut(BaseModel):
    id: int

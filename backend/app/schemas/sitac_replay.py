"""The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): what the list and the player read."""

from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.sitac_recording import MarkOut


class SegmentOut(BaseModel):
    since: str
    until: str


class RecordingItemOut(BaseModel):
    """A saved recording in the list: those a member flew in, all of them for ROLE_REPLAYS_ALL (D10)."""

    id: int
    server_name: str
    mission: str | None = None
    theatre: str | None = None
    origin: str
    status: str
    started_at: str
    ended_at: str | None = None
    by: str | None = None
    radio_status: str | None = None
    size_bytes: int = 0
    # D15: kept past the retention by the recordings admin
    keep: bool = False


class BufferItemOut(BaseModel):
    """The rolling buffer of a recorded server, for ROLE_SITAC_BUFFER."""

    server_id: int
    server_name: str
    mission: str | None = None
    theatre: str | None = None
    since: str | None = None
    until: str | None = None
    segments: list[SegmentOut] = Field(default_factory=list)


class ReplayListOut(BaseModel):
    items: list[RecordingItemOut] = Field(default_factory=list)
    total: int = 0
    # the servers of the recordings the visitor may read, whatever the filter: the choices of the filter
    servers: list[str] = Field(default_factory=list)
    buffers: list[BufferItemOut] = Field(default_factory=list)
    # what the page explains: the reading rule of the visitor
    see_all: bool = False
    has_player: bool = False
    can_watch_buffer: bool = False
    # ROLE_SITAC_RECORDINGS_ADMIN (ticket 04): export, import, delete, keep
    can_manage: bool = False


class ReplayInfoOut(BaseModel):
    """What the player needs to open a recording or a buffer: its time axis, its theatre, its radio."""

    kind: Literal["recording", "buffer"]
    id: int  # the recording's, or the server's for a buffer
    server_name: str
    # the map's key of the server (`server:<bot name>`): a buffer's selection is saved with it (D4)
    key: str | None = None
    mission: str | None = None
    theatre: str | None = None
    status: str | None = None
    origin: str | None = None
    by: str | None = None
    since: str | None = None
    until: str | None = None
    segments: list[SegmentOut] = Field(default_factory=list)
    views: list[str] = Field(default_factory=list)
    # the recorded radio: `saved` (its own copy), `gateway` (a buffer: straight from the SRS gateway, D14a), `pending`,
    # `none`, `failed`; `radio_note` says why there is none
    radio: str | None = None
    radio_note: str | None = None
    can_save: bool = False
    # ticket 09: the visitor may drop a mark at the time shown (ROLE_SITAC_RECORDER; a saved recording, once ended)
    can_mark: bool = False
    # ticket 07: the marks dropped on the timeline, in time order
    marks: list[MarkOut] = Field(default_factory=list)
    # the longest period one window may span, in seconds
    window_s: float


class RadioTrackOut(BaseModel):
    side: str
    since: str
    until: str
    url: str


class TransmissionOut(BaseModel):
    id: int
    started_at: str
    ended_at: str
    coalition: int | None = None
    sender: str | None = None
    unit: str | None = None
    frequency_mhz: float | None = None
    #: AM or FM: the replayed radio's noise and NATO tone follow it (ticket 10)
    modulation: str | None = None
    kind: str | None = None


class RecordingRadioOut(BaseModel):
    tracks: list[RadioTrackOut] = Field(default_factory=list)
    transmissions: list[TransmissionOut] = Field(default_factory=list)


class BufferRadioOut(BaseModel):
    transmissions: list[TransmissionOut] = Field(default_factory=list)
    # why there is none: no gateway, server not recorded, the gateway down
    note: str | None = None


class RecordingMarkIn(BaseModel):
    """Ticket 09: a mark added to a saved recording, at the time shown in its player."""

    # made one line and checked against MARK_TEXT_MAX by the route, which says what is wrong in French
    text: str = Field(max_length=1000)
    at: float

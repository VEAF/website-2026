"""Tacview replays relayed from DCSServerBot (/api/v1/replays): only what the page shows.

The bot's rows also carry the node, the file's path and the server's export directory: those stay on the site.
"""

from pydantic import BaseModel, Field


class ReplayRecordingOut(BaseModel):
    id: int
    server_name: str | None = None
    title: str | None = None
    size: int = 0
    duration: float = 0
    # the moment the recording was made (wall clock), else the recording's own time zero: what the bot sorts by
    recorded_at: str | None = None
    # when the file was last written (the bot's `mtime`, naive ISO in UTC): the end of the mission run, pauses
    # included; None while the bot does not send it
    ended_at: str | None = None
    aircraft: int = 0


class ReplayListOut(BaseModel):
    rows: list[ReplayRecordingOut] = Field(default_factory=list)
    total: int = 0
    offset: int = 0
    limit: int = 25
    # false while the bot has no replay index at all
    indexed: bool = True


class ReplayPilotOut(BaseModel):
    name: str
    hits: int = 0


class ReplayAircraftOut(BaseModel):
    object_id: int
    type: str = ""
    name: str = ""
    pilot: str = ""
    group_name: str = ""
    created_offset: float = 0
    deleted_offset: float = 0
    # flown by the visitor's linked DCS player (the bot's player_ucid; the UCID itself never leaves the site)
    mine: bool = False


class ReplayDetailOut(BaseModel):
    recording: ReplayRecordingOut
    aircraft: list[ReplayAircraftOut] = Field(default_factory=list)


class ReplayContextOut(BaseModel):
    """What the page needs before its first list: the servers to filter on, and what the visitor may see."""

    servers: list[str] = Field(default_factory=list)
    # a linked DCS player: without one, a member sees no replay
    has_player: bool = False
    # ROLE_REPLAYS_ALL or admin: every recording, every aircraft, the whole file, the pilot filter
    can_see_all: bool = False


class ReplayDownloadLinkOut(BaseModel):
    url: str


class ReplayRadioTrackOut(BaseModel):
    side: str  # "blue" or "red"
    transmissions: int = 0


class ReplayRadioOut(BaseModel):
    """The recorded SRS radio a download carries: with tracks, the download is a zip; without, the plain `.acmi` and
    `reason` says why."""

    tracks: list[ReplayRadioTrackOut] = Field(default_factory=list)
    reason: str | None = None

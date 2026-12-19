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
    # flown under one of the visitor's pilot names
    mine: bool = False


class ReplayDetailOut(BaseModel):
    recording: ReplayRecordingOut
    aircraft: list[ReplayAircraftOut] = Field(default_factory=list)


class ReplayContextOut(BaseModel):
    """What the page needs before its first list: the servers to filter on, and the visitor's pilot."""

    servers: list[str] = Field(default_factory=list)
    has_player: bool = False
    # the name « Mes vols » searches for; None without a linked DCS player or a known name
    pilot_name: str | None = None


class ReplayDownloadLinkOut(BaseModel):
    url: str

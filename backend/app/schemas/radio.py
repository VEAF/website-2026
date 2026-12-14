from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

# Same bounds as the gateway (docs/API.md, "Valeurs acceptées"): the site refuses early with a clear message
MAX_TEXT_CHARS = 1000
MAX_FREQUENCIES = 10


class RadioFrequency(BaseModel):
    mhz: float = Field(gt=0, le=10000)
    modulation: Literal["AM", "FM"] = "AM"


class RadioMessageIn(BaseModel):
    server_name: str = Field(min_length=1, max_length=255)
    frequencies: list[RadioFrequency] = Field(min_length=1, max_length=MAX_FREQUENCIES)
    coalition: Literal[0, 1, 2] = 0
    text: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    voice: str | None = Field(default=None, max_length=64)
    # "Émettre aussi sur la garde" (admins only): 243.0 AM (uhf), 121.5 AM (vhf) or both, added by the backend
    guard: Literal["uhf", "vhf", "both"] | None = None

    @field_validator("text")
    @classmethod
    def _text_not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("text is empty")
        return v

    @field_validator("voice")
    @classmethod
    def _voice_or_none(cls, v: str | None) -> str | None:
        return (v or "").strip() or None


class RadioServerOut(BaseModel):
    name: str
    label: str
    srs_port: int
    # The DCS server has a password: cadets and members only, as in game (VMCT FEAT-CAMPAIGN-SITAC-ACCESS)
    private: bool = True
    # Whether the user may speak there (rule or role, and no radio ban); listening is why the server is listed
    transmit: bool = False


class RadioVoiceOut(BaseModel):
    id: str
    label: str


class RadioServerListOut(BaseModel):
    servers: list[RadioServerOut] = Field(default_factory=list)
    # Voices the page may offer besides the gateway's default
    voices: list[RadioVoiceOut] = Field(default_factory=list)
    # "join" when a private server was left out for a logged-in guest: the page invites them to join the VEAF
    join: str | None = None


class RadioAirbaseOut(BaseModel):
    """An airfield of the running mission and its VHF frequencies (AM), DCS's ATC defaults."""

    name: str
    code: str | None = None
    # 0 neutral, 1 red, 2 blue; None when the bot does not say
    coalition: int | None = None
    vhf_mhz: list[float] = Field(default_factory=list)


class RadioAirbaseListOut(BaseModel):
    server_name: str
    airbases: list[RadioAirbaseOut] = Field(default_factory=list)


class RadioChannelOut(BaseModel):
    """A named channel of the mission's radio plan (VEAF scripts), as the bot serves it."""

    # blue, red, neutral, or all (both sides)
    side: str
    # airfield, support, carrier, jtac, flight, beacon, other: the heading of the list
    kind: str
    name: str
    # The kneeboard's title (TACAN included); the name when the mission gives none
    title: str
    freq_mhz: float
    modulation: str


class RadioChannelListOut(BaseModel):
    server_name: str
    theatre: str | None = None
    # The mission's counter, +1 at each list it sends; None when it sent none
    seq: int | None = None
    channels: list[RadioChannelOut] = Field(default_factory=list)


class RadioLiveIn(BaseModel):
    """Live radio: the DCS server whose SRS the browser joins."""

    server_name: str = Field(min_length=1, max_length=255)


class RadioLiveTicketOut(BaseModel):
    # One-time ticket for the gateway's WebSocket, valid about a minute: the browser opens `ws_path?ticket=...`
    ticket: str
    expires_in: int
    ws_path: str
    # How the pilots see the user in SRS, e.g. "WEB Zip"
    callsign: str
    srs_port: int
    transmit: bool
    # May transmit on the guard (243.0 and 121.5 AM): admins only
    guard: bool
    # Transmissions a minute (0 = no limit): RADIO_RATE_LIMIT_PER_MINUTE for non-admins
    tx_per_minute: int


class RadioSentOut(BaseModel):
    id: int
    gateway_id: str | None = None
    queued: int | None = None


class RadioMessageOut(BaseModel):
    id: int
    created_at: datetime
    user_id: int | None
    author_nickname: str
    server_name: str
    srs_port: int
    frequencies: str
    on_guard: bool = False
    coalition: int
    text: str
    voice: str | None
    status_code: int | None
    gateway_id: str | None
    error: str | None
    # About the author today, for the "Bannir" button: no button for an admin or someone already banned
    author_is_admin: bool = False
    author_banned: bool = False

    model_config = {"from_attributes": True}


class RadioMessageListOut(BaseModel):
    items: list[RadioMessageOut] = Field(default_factory=list)
    total: int


class RadioBanIn(BaseModel):
    user_id: int
    reason: str = Field(min_length=1, max_length=1000)
    # Empty = for good; otherwise must be in the future
    ends_at: datetime | None = None

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("reason is empty")
        return v


class RadioBanOut(BaseModel):
    id: int
    user_id: int
    user_nickname: str
    reason: str
    created_at: datetime
    created_by_nickname: str
    ends_at: datetime | None
    lifted_at: datetime | None
    lifted_by_nickname: str | None
    active: bool


class RadioBanListOut(BaseModel):
    items: list[RadioBanOut] = Field(default_factory=list)
    total: int

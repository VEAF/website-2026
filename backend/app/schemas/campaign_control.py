from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

CoordFormat = Literal["mgrs", "ddm", "dms"]
Side = Literal["blue", "red"]
NoteKind = Literal["attack", "capture", "resupply", "defend", "free"]


def _strip_or_none(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    return value or None


class VeafFlightOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    position: int
    aircraft_types: list[str] = Field(default_factory=list)


class VeafFlightListOut(BaseModel):
    items: list[VeafFlightOut] = Field(default_factory=list)
    total: int = 0


class VeafFlightIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    aircraft_types: list[str] = Field(default_factory=list, max_length=50)

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("name is empty")
        return v

    @field_validator("aircraft_types")
    @classmethod
    def _types_clean(cls, v: list[str]) -> list[str]:
        cleaned: list[str] = []
        for entry in v:
            entry = entry.strip()[:64]
            if entry and entry not in cleaned:
                cleaned.append(entry)
        return cleaned


class VeafFlightOrderIn(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=500)


class ZoneGeometry(BaseModel):
    """A circle (`center` and `radius_m`) or a polygon (`points`, three at least)."""

    center: tuple[float, float] | None = None
    radius_m: float | None = Field(default=None, gt=0, le=2_000_000)
    points: list[tuple[float, float]] | None = Field(default=None, max_length=200)


class CampaignZoneIn(BaseModel):
    key: str = Field(min_length=1, max_length=255)
    name: str = Field(min_length=1, max_length=64)
    shape: Literal["circle", "polygon"]
    geometry: ZoneGeometry
    side: Side = "blue"  # on a server map only

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("name is empty")
        return v

    def checked_geometry(self) -> dict:
        """The geometry as stored, holding only what the shape uses; ValueError when it lacks it."""
        if self.shape == "circle":
            if self.geometry.center is None or self.geometry.radius_m is None:
                raise ValueError("a circle needs a center and a radius")
            return {"center": list(self.geometry.center), "radius_m": self.geometry.radius_m}
        if not self.geometry.points or len(self.geometry.points) < 3:
            raise ValueError("a polygon needs three points at least")
        return {"points": [list(point) for point in self.geometry.points]}


class CampaignZoneOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    shape: str
    geometry: dict
    created_by_nickname: str


class CampaignZoneListOut(BaseModel):
    zones: list[CampaignZoneOut] = Field(default_factory=list)


class MapNoteIn(BaseModel):
    """A tactical note on a server's map (VMCT FEAT-SITAC-LIVE-FEEDBACK)."""

    key: str = Field(min_length=1, max_length=255)
    theatre: str = Field(min_length=1, max_length=64)
    side: Side = "blue"
    kind: NoteKind
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    text: str = Field(min_length=1, max_length=200)

    @field_validator("text")
    @classmethod
    def _text_not_blank(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v:
            raise ValueError("text is empty")
        return v


class MapNoteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    side: str
    kind: str
    lat: float
    lon: float
    text: str
    author_nickname: str
    updated_at: datetime


class MapNoteListOut(BaseModel):
    """The notes of a side; `drawn`, after a write, says whether the running mission got them for its F10 map."""

    notes: list[MapNoteOut] = Field(default_factory=list)
    drawn: bool | None = None


class ContactCardKey(BaseModel):
    key: str = Field(min_length=1, max_length=255)
    started: int
    player_name: str = Field(min_length=1, max_length=255)
    spawned_at: int


class ContactCardIn(ContactCardKey):
    """The shared fields of a card; a field left out keeps the card's. A setting (`report_distance`, `coord_format`,
    `show_circle`) is null to say no controller set it by hand."""

    callsign: str | None = Field(default=None, max_length=64)
    mission: str | None = Field(default=None, max_length=64)
    zone: str | None = Field(default=None, max_length=64)
    report_distance: int | None = Field(default=None, ge=1, le=500)
    coord_format: CoordFormat | None = None
    show_circle: bool | None = None

    @field_validator("callsign", "mission", "zone")
    @classmethod
    def _blank_is_none(cls, v: str | None) -> str | None:
        return _strip_or_none(v)


class ContactNoteIn(ContactCardKey):
    text: str = Field(max_length=4000)


class ContactRespawnIn(BaseModel):
    """A controller's answer to « <callsign> a respawn : reprendre sa fiche ou repartir de zéro ? »."""

    key: str = Field(min_length=1, max_length=255)
    started: int
    player_name: str = Field(min_length=1, max_length=255)
    from_spawned_at: int
    to_spawned_at: int
    keep: bool


class ContactCardOut(BaseModel):
    """A card in the view the reader's role allows: the callsign for everyone, the rest for the controllers and the
    game master, `note` for its writer only."""

    player_name: str
    spawned_at: int
    callsign: str | None = None
    superseded: bool = False
    mission: str | None = None
    zone: str | None = None
    report_distance: int | None = None
    coord_format: str | None = None
    show_circle: bool | None = None
    note: str | None = None


class ContactCardListOut(BaseModel):
    started: int | None = None
    cards: list[ContactCardOut] = Field(default_factory=list)

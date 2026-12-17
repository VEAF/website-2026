"""What the controllers keep about a campaign (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part C): the VEAF flights list, the
campaign's zones and the contact cards of the pilots, with each controller's private notes."""

from datetime import UTC, datetime

from sqlalchemy import JSON, Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint, false
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def _now() -> datetime:
    return datetime.now(UTC)


class VeafFlight(Base):
    """A VEAF standard flight (« Archer »…), a setting global to the website managed in the admin.

    The contact card offers these names for its callsign, the ones whose `aircraft_types` hold the contact's type first.
    """

    __tablename__ = "veaf_flight"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # Order in the lists, smallest first
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # DCS type names (« F-16C_50 »…) the flight is usually given to
    aircraft_types: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]", nullable=False)


class CampaignMapNote(Base):
    """A tactical note on a server's map, for the human players of one side (VMCT FEAT-SITAC-LIVE-FEEDBACK).

    It belongs to a server (`campaign_key`, `server:<name>`) and to a theatre, outlives the mission's restarts and is
    deleted by hand. The bot draws it on its side's F10 map.
    """

    __tablename__ = "campaign_map_note"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    campaign_key: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    theatre: Mapped[str] = mapped_column(String(64), nullable=False)
    side: Mapped[str] = mapped_column(String(8), nullable=False)
    # `attack`, `capture`, `resupply`, `defend` or `free`
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    lat: Mapped[float] = mapped_column(Float, nullable=False)
    lon: Mapped[float] = mapped_column(Float, nullable=False)
    text: Mapped[str] = mapped_column(String(200), nullable=False)
    author_nickname: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)


class CampaignZone(Base):
    """A zone a controller drew on a campaign's map (« CAP Nord »): it stays from one mission to the next.

    `geometry` is `{"center": [lat, lon], "radius_m": 20000}` for a circle, `{"points": [[lat, lon], ...]}` for a
    polygon.
    """

    __tablename__ = "campaign_zone"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    campaign_key: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    # on a server map, the side whose controller drew it; None on a campaign, where everyone plays the same side
    side: Mapped[str | None] = mapped_column(String(8), nullable=True)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    shape: Mapped[str] = mapped_column(String(16), nullable=False)
    geometry: Mapped[dict] = mapped_column(JSON, nullable=False)
    created_by_nickname: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)


class CampaignContactCard(Base):
    """The contact card of one pilot for one spawn of one mission run.

    Keyed by campaign, mission run (`started`, the block's `started`), player name and spawn (`spawned_at`): a page
    refresh does not lose it, and a mission restart (a new `started`) leaves it behind. `superseded` is set once a
    controller answered the respawn question for the pilot's next spawn.
    """

    __tablename__ = "campaign_contact_card"
    __table_args__ = (UniqueConstraint("campaign_key", "started", "player_name", "spawned_at"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    campaign_key: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    started: Mapped[int] = mapped_column(Integer, nullable=False)
    player_name: Mapped[str] = mapped_column(String(255), nullable=False)
    spawned_at: Mapped[int] = mapped_column(Integer, nullable=False)
    callsign: Mapped[str | None] = mapped_column(String(64), nullable=True)
    mission: Mapped[str | None] = mapped_column(String(64), nullable=True)
    zone: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # The three settings: a value is one a controller set by hand on this card, for every controller; None = not set, the
    # page then uses the reader's common setting, kept in his browser, else the aircraft type's value
    # (VMCT FEAT-SITAC-CARD-COMMON-SETTINGS)
    # Nautical miles
    report_distance: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # `mgrs`, `ddm` (degrees, decimal minutes) or `dms`
    coord_format: Mapped[str | None] = mapped_column(String(8), nullable=True)
    show_circle: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    superseded: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    updated_by_nickname: Mapped[str] = mapped_column(String(255), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)


class CampaignContactNote(Base):
    """A controller's private notes on a contact card: only their writer reads them."""

    __tablename__ = "campaign_contact_note"
    __table_args__ = (UniqueConstraint("card_id", "user_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    card_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("campaign_contact_card.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("user.id", ondelete="CASCADE"), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)

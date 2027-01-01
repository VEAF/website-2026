from datetime import UTC, datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, false
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class Server(Base):
    __tablename__ = "server"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    code: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # Server name as reported by DCSServerBot, to attach site data to a live server
    dcsbot_name: Mapped[str | None] = mapped_column(String(255), nullable=True, unique=True)
    # The SITAC records this server (VMCT FEAT-SITAC-FLIGHT-RECORDING D1): the admin's setting
    sitac_recording: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # « Désactiver l'enregistrement » on its SITAC (D3): buffer, recorder and schedules stopped while true
    sitac_recording_off: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # The mission upload page offers this server: the admin's setting
    mission_upload: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # A schedule's recording stopped by hand does not start again before this time (the end of its schedule)
    sitac_schedule_skip_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class MissionUpload(Base):
    """Who sent which mission to which server: a mission runs code there, so it must stay known."""

    __tablename__ = "mission_upload"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(UTC))
    server_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("server.id", ondelete="SET NULL"), nullable=True, index=True
    )
    server_name: Mapped[str] = mapped_column(String(64), nullable=False)
    user_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("user.id", ondelete="SET NULL"), nullable=True)
    user_nickname: Mapped[str] = mapped_column(String(255), nullable=False)
    # Folder and name, as the bot got them: `oneshot/Jeudi.miz`
    path: Mapped[str] = mapped_column(String(512), nullable=False)
    size_bytes: Mapped[int] = mapped_column(Integer, nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    # Written down before the bot gets the file: False until it says the mission is there, and for good when its
    # answer never came. A refused mission leaves no row.
    confirmed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())


class Player(Base):
    __tablename__ = "player"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    ucid: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    nickname: Mapped[str | None] = mapped_column(String(128), nullable=True)
    join_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_join_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    user: Mapped["User | None"] = relationship("User", back_populates="player", uselist=False)


class DcsBotSyncState(Base):
    __tablename__ = "dcsbot_sync_state"

    server_id: Mapped[str] = mapped_column(String(50), primary_key=True)
    last_sync_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    records_imported: Mapped[int] = mapped_column(Integer, default=0)


from app.models.user import User  # noqa: E402, F811

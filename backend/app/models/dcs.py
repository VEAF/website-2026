from datetime import datetime

from sqlalchemy import Boolean, DateTime, Integer, String, false
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class Server(Base):
    __tablename__ = "server"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    code: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # Server name as reported by DCSServerBot, to attach site data to a live server
    dcsbot_name: Mapped[str | None] = mapped_column(String(255), nullable=True, unique=True)
    # « Serveur de campagne » (#355): the Servers page shows its campaign map icon rather than the live map's. Set by
    # hand by the admin, until the mission itself says it is a persistent campaign (#356)
    campaign_server: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # The SITAC records this server (VMCT FEAT-SITAC-FLIGHT-RECORDING D1): the admin's setting
    sitac_recording: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # « Désactiver l'enregistrement » on its SITAC (D3): buffer, recorder and schedules stopped while true
    sitac_recording_off: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    # A schedule's recording stopped by hand does not start again before this time (the end of its schedule)
    sitac_schedule_skip_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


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

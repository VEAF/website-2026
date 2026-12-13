from datetime import UTC, datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, false
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class RadioMessage(Base):
    """A radio message typed on the site and handed to the VEAF SRS gateway, kept whatever the gateway answered."""

    __tablename__ = "radio_message"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True, default=lambda: datetime.now(UTC)
    )
    # The author stays readable when the account is deleted: the nickname is copied at send time
    user_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("user.id", ondelete="SET NULL"), nullable=True)
    author_nickname: Mapped[str] = mapped_column(String(255), nullable=False)
    # DCSServerBot name of the DCS server, and the SRS port it was translated to
    server_name: Mapped[str] = mapped_column(String(255), nullable=False)
    srs_port: Mapped[int] = mapped_column(Integer, nullable=False)
    # Human-readable list, e.g. "251.000 AM, 30.000 FM"
    frequencies: Mapped[str] = mapped_column(String(255), nullable=False)
    # True when one of the frequencies is a guard frequency (243.0 or 121.5 MHz, within 1 kHz)
    on_guard: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    coalition: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    voice: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Gateway answer: HTTP code (None = gateway unreachable) and message id on 202
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    gateway_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error: Mapped[str | None] = mapped_column(String(255), nullable=True)


class RadioBan(Base):
    """A user banned from radio messages by an admin, for good (`ends_at` empty) or until `ends_at`.

    The ban wins over ROLE_RADIO, wherever the role comes from (by hand or from Discord); it takes sending away, not
    listening (`permissions.can_listen_radio`). A ban stops counting once
    `ends_at` is past or an admin lifts it (`lifted_at`); rows are kept as history.
    """

    __tablename__ = "radio_ban"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=lambda: datetime.now(UTC)
    )
    # The admin stays readable when their account is deleted: the nickname is copied
    created_by_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("user.id", ondelete="SET NULL"), nullable=True
    )
    created_by_nickname: Mapped[str] = mapped_column(String(255), nullable=False)
    # Empty = for good
    ends_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    lifted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    lifted_by_nickname: Mapped[str | None] = mapped_column(String(255), nullable=True)

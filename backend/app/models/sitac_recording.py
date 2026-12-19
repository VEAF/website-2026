"""The SITAC's recordings (VMCT FEAT-SITAC-FLIGHT-RECORDING): the index of the folders on disk (D13), the schedules
(D6) and the log of who did what (D3).

The files themselves are in `SITAC_RECORDINGS_DIR` (`services/sitac_store.py`); a row here names its folder.
"""

from datetime import UTC, datetime

from sqlalchemy import JSON, BigInteger, Boolean, DateTime, Float, ForeignKey, Integer, String, false
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


def _now() -> datetime:
    return datetime.now(UTC)


class SitacRecording(Base):
    """One recording: saved from the buffer (D4), started by hand (D5) or by a schedule (D6).

    `status` is `recording` while it is written (a restart resumes it), then `saved`. `ucids` are the DCS players who
    held a slot during it, for the reading rule of the Replays page (D10). `stats` is what the writer measured for
    ticket 01: raw and compressed bytes, frames per view, compression time.
    """

    __tablename__ = "sitac_recording"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # the folder's name under SITAC_RECORDINGS_DIR/recordings
    folder: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    server_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("server.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # the server's label and the bot's name when it was recorded: the row outlives a renamed or deleted server
    server_name: Mapped[str] = mapped_column(String(255), nullable=False)
    # `buffer`, `recorder`, `schedule`, or `import` (ticket 04: the importer is `user_*`, the file's own origin stays
    # in its manifest)
    origin: Mapped[str] = mapped_column(String(16), nullable=False)
    # `recording` or `saved`
    status: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    format_version: Mapped[int] = mapped_column(Integer, nullable=False)
    mission: Mapped[str | None] = mapped_column(String(255), nullable=True)
    theatre: Mapped[str | None] = mapped_column(String(64), nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # who started it or saved it; None for a schedule
    user_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("user.id", ondelete="SET NULL"), nullable=True)
    user_nickname: Mapped[str | None] = mapped_column(String(255), nullable=True)
    schedule_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("sitac_recording_schedule.id", ondelete="SET NULL"), nullable=True
    )
    # D5: the DCS player of who started it, and when he last held a slot; the recorder stops 30 min after
    starter_ucid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    starter_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # `hand`, `auto` (D5), `schedule_end`, `switch` (D3), `disabled` (D1)
    stop_reason: Mapped[str | None] = mapped_column(String(16), nullable=True)
    ucids: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]", nullable=False)
    stats: Mapped[dict] = mapped_column(JSON, default=dict, server_default="{}", nullable=False)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0, server_default="0")
    # D14: `pending`, `saved`, `none` (nothing said, no gateway, server not recorded) or `failed`; `radio_note` says why
    radio_status: Mapped[str | None] = mapped_column(String(16), nullable=True)
    radio_note: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # D15: kept past the retention by the recordings admin
    keep: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default=false())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)


class SitacRecordingSchedule(Base):
    """A schedule of a server (D6): the days of the week (0 = Monday), a start and an end, Paris time.

    An end at or before the start ends the next day. A schedule ends at its end time, players or not.
    """

    __tablename__ = "sitac_recording_schedule"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    server_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("server.id", ondelete="CASCADE"), nullable=False, index=True
    )
    days: Mapped[list[int]] = mapped_column(JSON, nullable=False)
    # minutes after midnight, Paris time
    start_minute: Mapped[int] = mapped_column(Integer, nullable=False)
    end_minute: Mapped[int] = mapped_column(Integer, nullable=False)
    label: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_by_nickname: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)


class SitacRecordingLog(Base):
    """Who did what with a server's recording: the master switch (D3), a start, a stop, a save, a schedule."""

    __tablename__ = "sitac_recording_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    server_id: Mapped[int | None] = mapped_column(
        Integer, ForeignKey("server.id", ondelete="SET NULL"), nullable=True, index=True
    )
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=_now)
    user_id: Mapped[int | None] = mapped_column(Integer, ForeignKey("user.id", ondelete="SET NULL"), nullable=True)
    user_nickname: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # `switch_off`, `switch_on`, `start`, `stop`, `save`, `schedule_add`, `schedule_delete`; ticket 04: `import`,
    # `delete`, `keep`, `unkeep` (`server_id` None when the server is unknown here)
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    detail: Mapped[str | None] = mapped_column(String(255), nullable=True)
    duration_s: Mapped[float | None] = mapped_column(Float, nullable=True)

"""The SITAC's recorder (VMCT FEAT-SITAC-FLIGHT-RECORDING, ticket 02): the rolling buffer, the video recorder and the
schedules of each server the admin set to be recorded.

One task of the backend (one uvicorn worker) runs `Recorder.tick` every SITAC_RECORDING_FAST_SECONDS:

* the rolling buffer (D2) is written while at least one player is on the server, and keeps the last
  SITAC_RECORDING_BUFFER_MINUTES; the site holds the live lease itself, viewer or not;
* the recorder (D5) runs from a start by hand to a stop by hand, or SITAC_RECORDING_AUTO_STOP_MINUTES after the member
  who started it last held a slot (from the start when he never did, or has no DCS player linked); it may begin with
  part of the buffer;
* the schedules (D6) record while any of them is open, players or not: two schedules that overlap make one recording.
  A schedule's recording stopped by hand does not start again before its schedules close;
* the master switch (D3) stops all of it on a server.

The frames are the ones the backend serves the viewers (`dcsbot.recorded_live`, D16): a viewer and the recorder share one
read of the bot. The files are written in a thread, so a slow disk never holds a viewer back. What is written and how is
`sitac_store`.

A restart resumes what was being recorded (the rows `recording`): the folder gets a `gap` line, nothing else is lost
but the lines not yet flushed (SITAC_RECORDING_FLUSH_SECONDS at most).
"""

import asyncio
import logging
import math
import shutil
import time
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.config import settings
from app.models.dcs import Server
from app.models.sitac_recording import SitacRecording, SitacRecordingLog, SitacRecordingSchedule
from app.models.user import User
from app.services import dcsbot, sitac_store
from app.services.sitac_objects import load_objects
from app.services.sitac_store import TrackWriter, WriterStats

logger = logging.getLogger(__name__)

PARIS = ZoneInfo("Europe/Paris")

#: a view of the recording -> the read of the live feed that gives it (view, side)
VIEW_READS: dict[str, tuple[str, str | None]] = {
    "blue": ("advanced", "blue"),
    "red": ("advanced", "red"),
    "game_master": ("full", None),
}
#: what a frame never keeps: the UCIDs of the slots (they go to the `presence` lines), and the lease's countdown
DROPPED_KEYS = ("slots", "lease_seconds_left")

REFRESH_SECONDS = 30.0
PRUNE_SECONDS = 60.0
BUFFER_STATS_SECONDS = 3600.0
#: how long after a start or a stop that failed the passes try it again
RETRY_SECONDS = 30.0


#: D4: how far a bound may lie outside the buffer and still be taken as its edge: the panel's refresh (15 s) and the
#: flush to disk (SITAC_RECORDING_FLUSH_SECONDS) with room to spare
BOUND_SLACK_SECONDS = 60.0


class RecorderError(Exception):
    """A request the recorder refuses; `reason` is for the page, `status_code` for the route."""

    def __init__(self, status_code: int, reason: str):
        super().__init__(reason)
        self.status_code = status_code
        self.reason = reason


# ---------------------------------------------------------------------------------------------------------------------
# Schedules (D6)
# ---------------------------------------------------------------------------------------------------------------------


@dataclass
class ScheduleRule:
    id: int
    days: list[int]
    start_minute: int
    end_minute: int

    def window_at(self, moment: datetime) -> tuple[datetime, datetime] | None:
        """The window of this schedule that holds *moment* (aware), Paris time; None outside."""
        local = moment.astimezone(PARIS)
        for back in (0, 1):
            day = local.date() - timedelta(days=back)
            if day.weekday() not in self.days:
                continue
            start = datetime(day.year, day.month, day.day, tzinfo=PARIS) + timedelta(minutes=self.start_minute)
            end_day = day if self.end_minute > self.start_minute else day + timedelta(days=1)
            end = datetime(end_day.year, end_day.month, end_day.day, tzinfo=PARIS) + timedelta(minutes=self.end_minute)
            if start <= local < end:
                return start, end
        return None


def open_until(rules: list[ScheduleRule], moment: datetime) -> tuple[datetime, int] | None:
    """When the schedules open at *moment* all close, the windows that overlap or follow on joined, and the first rule
    open; None when none is open."""
    ends = [(w[1], rule.id) for rule in rules if (w := rule.window_at(moment)) is not None]
    if not ends:
        return None
    first_id = min(rule_id for _, rule_id in ends)
    end = max(e for e, _ in ends)
    for _ in range(14):  # a chain of windows, a week at most
        following = [w[1] for rule in rules if (w := rule.window_at(end)) is not None]
        if not following or max(following) <= end:
            break
        end = max(following)
    return end, first_id


# ---------------------------------------------------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------------------------------------------------


@dataclass
class Run:
    """A recording being written."""

    recording_id: int
    folder: Path
    origin: str  # `recorder` or `schedule`
    writer: TrackWriter
    started_at: float
    nickname: str | None = None
    starter_ucid: str | None = None
    # D5: when the starter last held a slot, the start when he never did
    starter_seen_at: float | None = None
    ucids: set[str] = field(default_factory=set)
    # what the head cut from the buffer and the writing before a restart measured
    base_stats: WriterStats = field(default_factory=WriterStats)
    last_flush: float = 0.0


@dataclass
class ServerState:
    id: int
    label: str
    bot_name: str
    enabled: bool = True
    off: bool = False
    skip_until: float | None = None
    schedules: list[ScheduleRule] = field(default_factory=list)
    # the SITAC keys whose objects are this server's: `server:<bot name>`, and the campaigns it runs
    keys: list[str] = field(default_factory=list)
    buffer: TrackWriter | None = None
    # the buffer's chunk file name -> time of its last line (D2: what it holds is counted in recorded time)
    chunk_ends: dict[str, float] = field(default_factory=dict)
    buffer_last_flush: float = 0.0
    buffer_stats_at: float = 0.0
    last_prune: float = 0.0
    hand: Run | None = None
    scheduled: Run | None = None
    # when the passes may try again the start or the stop that failed (None: none did)
    retry_at: float | None = None
    present: bool = False
    ucids: set[str] = field(default_factory=set)
    objects: dict = field(default_factory=lambda: {"zones": [], "notes": [], "cards": []})
    mission: str | None = None
    theatre: str | None = None
    # ticket 07: the buffer's marks read from its files once (None: not yet), and those dropped since the start
    disk_marks: list[dict] | None = None
    new_marks: list[dict] = field(default_factory=list)
    # FIX-SITE-DOC-REVIEW-6-44 06: the missions the buffer recorded, as its `mission` lines say: read from its files
    # once (None: not yet), and those the buffer wrote since the start ({"t", "name", "theatre"}, a change each)
    disk_missions: list[dict] | None = None
    new_missions: list[dict] = field(default_factory=list)

    @property
    def key(self) -> str:
        return f"{dcsbot.SERVER_KEY_PREFIX}{self.bot_name}"

    def runs(self) -> list[Run]:
        return [run for run in (self.hand, self.scheduled) if run is not None]

    def writers(self) -> list[TrackWriter]:
        return ([self.buffer] if self.buffer is not None and self.present else []) + [r.writer for r in self.runs()]


# ---------------------------------------------------------------------------------------------------------------------
# What the recorder reads from the bot (replaced in the tests)
# ---------------------------------------------------------------------------------------------------------------------


async def _bot_live(key: str, view: str, side: str | None) -> dict:
    # the shared read of the viewers, `slots` kept (D16). Not an answer of the pass before: read every second, one
    # kept a second would be written twice, and one second in two be lost
    max_age = min(dcsbot.LIVE_SECONDS, settings.SITAC_RECORDING_FAST_SECONDS) / 2
    return await dcsbot.recorded_live(key, view, side, max_age)


async def _bot_lease(key: str) -> None:
    await dcsbot.open_campaign_lease(key, "full")


async def _bot_server(bot_name: str) -> dict | None:
    """The bot's entry of the server, read again at most every REFRESH_SECONDS; None when the bot does not answer."""
    dcsbot.get_servers.invalidate_if_older(REFRESH_SECONDS)
    servers = await dcsbot.get_servers()
    if servers is None:
        return None
    return next((s for s in servers if isinstance(s, dict) and s.get("name") == bot_name), {})


async def _campaign_keys() -> dict[str, str] | None:
    """Campaign key -> the bot server name it runs on; None when the bot does not answer."""
    try:
        campaigns = await dcsbot.get_campaign_list()
    except dcsbot.CampaignBotError:
        return None
    return {
        c["key"]: c["server_name"]
        for c in campaigns
        if isinstance(c.get("key"), str) and isinstance(c.get("server_name"), str)
    }


SessionFactory = Callable[[], AbstractAsyncContextManager]


class Recorder:
    def __init__(
        self,
        root: Path,
        session_factory: SessionFactory,
        *,
        clock: Callable[[], float] = time.time,
        read_live: Callable[[str, str, str | None], Awaitable[dict]] = _bot_live,
        open_lease: Callable[[str], Awaitable[None]] = _bot_lease,
        read_server: Callable[[str], Awaitable[dict | None]] = _bot_server,
        read_campaigns: Callable[[], Awaitable[dict[str, str] | None]] = _campaign_keys,
        copy_radio: Callable[[int], Awaitable[None]] | None = None,
    ):
        self.root = root
        self.session_factory = session_factory
        self.clock = clock
        self.read_live = read_live
        self.open_lease = open_lease
        self.read_server = read_server
        self.read_campaigns = read_campaigns
        self.copy_radio = copy_radio if copy_radio is not None else self._copy_radio
        self.fast_seconds = settings.SITAC_RECORDING_FAST_SECONDS
        self.slow_seconds = settings.SITAC_RECORDING_SLOW_SECONDS
        self.buffer_seconds = settings.SITAC_RECORDING_BUFFER_MINUTES * 60
        self.auto_stop_seconds = settings.SITAC_RECORDING_AUTO_STOP_MINUTES * 60
        self.chunk_seconds = settings.SITAC_RECORDING_CHUNK_SECONDS
        self.flush_seconds = settings.SITAC_RECORDING_FLUSH_SECONDS
        root.mkdir(parents=True, exist_ok=True)
        self.guard = sitac_store.DiskGuard(root, settings.SITAC_RECORDING_MIN_FREE_MB)
        self.servers: dict[int, ServerState] = {}
        self._last_refresh: float | None = None
        self._lock = asyncio.Lock()
        self._radio_tasks: set[asyncio.Task] = set()

    # --- folders -----------------------------------------------------------------------------------------------------

    def buffer_folder(self, server_id: int) -> Path:
        return self.root / "buffer" / str(server_id)

    def recording_folder(self, name: str) -> Path:
        return self.root / "recordings" / name

    def _writer(self, folder: Path, ends: dict[str, float] | None = None) -> TrackWriter:
        return TrackWriter(
            folder, chunk_seconds=self.chunk_seconds, slow_seconds=self.slow_seconds, guard=self.guard, ends=ends
        )

    async def _new_writer(self, folder: Path, ends: dict[str, float] | None = None) -> TrackWriter:
        # in a thread: on a folder written before, the writer reads its last chunk, which can weigh a few MB
        return await asyncio.to_thread(self._writer, folder, ends)

    # --- the loop ----------------------------------------------------------------------------------------------------

    async def run_forever(self) -> None:
        while True:
            started = self.clock()
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("SITAC recording: a pass failed")
            await asyncio.sleep(max(0.2, self.fast_seconds - (self.clock() - started)))

    async def tick(self) -> None:
        async with self._lock:
            now = self.clock()
            if self._last_refresh is None or now - self._last_refresh >= REFRESH_SECONDS:
                await self.refresh()
            for state in list(self.servers.values()):
                # each server its own time: the reads of the servers before took some
                await self._step(state, self.clock())

    async def refresh(self) -> None:
        """Read the servers, their schedules and the recordings left `recording` (a restart) from the database, and the
        objects of the servers being recorded; save what the runs measured so far."""
        now = self.clock()
        first = self._last_refresh is None
        self._last_refresh = now
        campaigns = await self.read_campaigns()
        async with self.session_factory() as db:
            servers = (await db.execute(select(Server).where(Server.dcsbot_name.is_not(None)))).scalars().all()
            schedules = (await db.execute(select(SitacRecordingSchedule))).scalars().all()
            open_rows = (
                (await db.execute(select(SitacRecording).where(SitacRecording.status == "recording"))).scalars().all()
            )
            by_server: dict[int, list[ScheduleRule]] = {}
            for s in schedules:
                by_server.setdefault(s.server_id, []).append(
                    ScheduleRule(s.id, list(s.days or []), s.start_minute, s.end_minute)
                )
            seen: set[int] = set()
            for server in servers:
                state = self.servers.get(server.id)
                if state is None:
                    if not server.sitac_recording and not any(r.server_id == server.id for r in open_rows):
                        continue
                    state = ServerState(server.id, server.name, server.dcsbot_name)
                    self.servers[server.id] = state
                seen.add(server.id)
                state.label, state.bot_name = server.name, server.dcsbot_name
                state.enabled, state.off = server.sitac_recording, server.sitac_recording_off
                skip = server.sitac_schedule_skip_until
                state.skip_until = _ts(skip) if skip is not None else None
                state.schedules = by_server.get(server.id, [])
                if campaigns is not None:
                    state.keys = [state.key] + sorted(k for k, name in campaigns.items() if name == state.bot_name)
                elif not state.keys:
                    # the bot did not answer: the campaigns read last time stay, their objects with them
                    state.keys = [state.key]
            finished: set[int] = set()
            for server_id in [i for i in self.servers if i not in seen]:
                # deleted, or without its bot name: what it recorded is saved
                state = self.servers[server_id]
                for run in state.runs():
                    finished.add(run.recording_id)
                    await self._finish(state, run, "disabled")
                await self._flush_buffer(state)
                del self.servers[server_id]
            for row in open_rows:
                if row.id in finished:
                    # saved just above, in its own session: this copy of the row is out of date
                    continue
                state = self.servers.get(row.server_id) if row.server_id is not None else None
                if state is None:
                    row.status, row.ended_at, row.stop_reason = "saved", row.ended_at or row.started_at, "disabled"
                    continue
                slot = "hand" if row.origin == "recorder" else "scheduled"
                if getattr(state, slot) is None:
                    setattr(state, slot, await self._resume(row))
            for state in self.servers.values():
                for run in state.runs():
                    row = await db.get(SitacRecording, run.recording_id)
                    if row is not None:
                        self._save_progress(row, run)
                if state.enabled and not state.off:
                    state.objects = await load_objects(db, state.keys)
            await db.commit()
            if first:
                # copies a restart cut short: the gateway keeps the radio long enough to copy it now
                pending = await db.execute(
                    select(SitacRecording.id).where(
                        SitacRecording.status == "saved", SitacRecording.radio_status == "pending"
                    )
                )
                for recording_id in pending.scalars().all():
                    self._spawn_radio(recording_id)

    async def _resume(self, row: SitacRecording) -> Run:
        """A recording a restart cut: its folder is written on, after a `gap` line."""
        folder = self.recording_folder(row.folder)
        stats = WriterStats()
        saved = row.stats or {}
        stats.raw_bytes = int(saved.get("raw_bytes", 0))
        stats.compressed_bytes = int(saved.get("compressed_bytes", 0))
        stats.frames = dict(saved.get("frames", {}))
        stats.compress_ms = float(saved.get("compress_ms", 0.0))
        logger.info("SITAC recording %s (%s) resumed after a restart", row.id, row.server_name)
        return Run(
            recording_id=row.id,
            folder=folder,
            origin=row.origin,
            writer=await self._new_writer(folder),
            started_at=_ts(row.started_at),
            nickname=row.user_nickname,
            starter_ucid=row.starter_ucid,
            starter_seen_at=_ts(row.starter_seen_at) if row.starter_seen_at else None,
            ucids=set(row.ucids or []),
            base_stats=stats,
        )

    def _save_progress(self, row: SitacRecording, run: Run) -> None:
        stats = WriterStats()
        stats.add(run.base_stats)
        stats.add(run.writer.stats)
        row.stats = stats.as_dict()
        row.ucids = sorted(run.ucids)
        if run.starter_seen_at is not None:
            row.starter_seen_at = datetime.fromtimestamp(run.starter_seen_at, UTC)

    # --- one server, one pass ----------------------------------------------------------------------------------------

    async def _step(self, state: ServerState, now: float) -> None:
        if not state.enabled or state.off:
            await self._attempt(state, now, lambda: self._stop_all(state, "switch" if state.off else "disabled"))
            await self._prune(state, now)
            return

        await self._attempt(state, now, lambda: self._schedules(state, now))

        entry = await self.read_server(state.bot_name)
        if entry is not None:
            players = entry.get("players") if isinstance(entry, dict) else None
            if not entry:
                # the bot lists no such server (stopped, renamed): nobody is on it
                state.ucids = set()
            state.present = bool(players) or bool(state.ucids)
            mission = entry.get("mission") if isinstance(entry.get("mission"), dict) else {}
            state.mission = mission.get("name") if isinstance(mission.get("name"), str) else state.mission
            state.theatre = mission.get("theatre") if isinstance(mission.get("theatre"), str) else state.theatre

        if state.present and state.buffer is None:
            state.buffer = await self._new_writer(self.buffer_folder(state.id), state.chunk_ends)
            state.buffer_stats_at = now
        if not state.present and state.buffer is not None:
            # D2: nobody left, the buffer pauses and keeps all it holds; it goes on after a `gap` line
            await self._flush_buffer(state)
            state.buffer.pause()

        writers = state.writers()
        if writers:
            frames = await self._read_frames(state)
            # the frames are stamped when read, after the bot answered: the radio is synced on this clock
            now = self.clock()
            mission = {"name": state.mission, "theatre": state.theatre}
            for writer in writers:
                if writer.needs_keyframe(now):
                    writer.open_chunk(now, state.objects, sorted(state.ucids), mission)
                else:
                    writer.note_mission(now, mission)
                    if frames.get("ucids_changed"):
                        writer.add_line({"t": now, "type": "presence", "ucids": sorted(state.ucids)})
                for view in sitac_store.VIEWS:
                    if view in frames:
                        writer.add_frame(now, view, frames[view])
            if state.buffer in writers:
                self._note_buffer_mission(state, now, mission)
            for run in state.runs():
                run.ucids |= state.ucids

        hand = state.hand
        if hand is not None:
            if hand.starter_ucid and hand.starter_ucid in state.ucids:
                hand.starter_seen_at = now
            seen = hand.starter_seen_at if hand.starter_seen_at is not None else hand.started_at
            if now - seen >= self.auto_stop_seconds:
                await self._attempt(state, now, lambda: self._finish(state, hand, "auto"))

        await self._flush_due(state, now)
        await self._prune(state, now)

    async def _attempt(self, state: ServerState, now: float, action: Callable[[], Awaitable[None]]) -> None:
        """A start or a stop the passes decide. A failure (the database, the disk) does not end the pass, or the
        buffers would miss it: it is logged, and tried again RETRY_SECONDS later."""
        if state.retry_at is not None and now < state.retry_at:
            return
        state.retry_at = None
        try:
            await action()
        except Exception:
            logger.exception("SITAC recording: a start or a stop on %s failed", state.label)
            state.retry_at = now + RETRY_SECONDS

    async def _stop_all(self, state: ServerState, reason: str, user: User | None = None) -> None:
        for run in state.runs():
            await self._finish(state, run, reason, user)
        if state.buffer is not None:
            await self._flush_buffer(state)
            state.buffer = None
        state.present = False

    async def _schedules(self, state: ServerState, now: float) -> None:
        moment = datetime.fromtimestamp(now, UTC)
        opened = open_until(state.schedules, moment)
        if opened is None:
            if state.scheduled is not None:
                await self._finish(state, state.scheduled, "schedule_end")
            return
        if state.scheduled is None and (state.skip_until is None or now >= state.skip_until):
            await self._start(state, "schedule", None, schedule_id=opened[1])

    async def _read_frames(self, state: ServerState) -> dict:
        """The three views now, each as its viewers get it; a view the bot does not give is left out."""
        try:
            await self.open_lease(state.key)
        except dcsbot.CampaignBotError as exc:
            logger.debug("SITAC recording: no lease on %s: %s", state.key, exc.reason)
        reads = await asyncio.gather(
            *(self.read_live(state.key, view, side) for view, side in VIEW_READS.values()), return_exceptions=True
        )
        frames: dict = {}
        for (name, (_view, side)), data in zip(VIEW_READS.items(), reads):
            if not isinstance(data, dict):
                continue
            if name == "blue":
                slots = data.get("slots")
                if isinstance(slots, dict):
                    ucids = {u for u in slots if isinstance(u, str)}
                    if ucids != state.ucids:
                        frames["ucids_changed"] = True
                    state.ucids = ucids
            # a campaign imposes its players' side: the other read gives the same side again, kept once
            if side is not None and data.get("side") not in (None, side):
                continue
            frames[name] = {k: v for k, v in data.items() if k not in DROPPED_KEYS}
        return frames

    async def _flush_due(self, state: ServerState, now: float) -> None:
        if state.buffer is not None and now - state.buffer_last_flush >= self.flush_seconds:
            state.buffer_last_flush = now
            await self._flush_buffer(state)
        for run in state.runs():
            if now - run.last_flush >= self.flush_seconds:
                run.last_flush = now
                if run.writer.has_pending():
                    await asyncio.to_thread(run.writer.flush)

    async def _flush_buffer(self, state: ServerState) -> None:
        if state.buffer is not None and state.buffer.has_pending():
            await asyncio.to_thread(state.buffer.flush)

    async def _prune(self, state: ServerState, now: float) -> None:
        """The buffer keeps its last two hours of recorded flight, the pauses not counted (D2); what it measured is
        logged every hour (ticket 01)."""
        if now - state.last_prune < PRUNE_SECONDS:
            return
        state.last_prune = now
        folder = self.buffer_folder(state.id)
        if folder.is_dir():
            await asyncio.to_thread(sitac_store.prune_recorded, folder, state.chunk_ends, self.buffer_seconds)
        if state.buffer is not None and now - state.buffer_stats_at >= BUFFER_STATS_SECONDS:
            logger.info("SITAC recording: buffer of %s, last hour: %s", state.label, state.buffer.stats.as_dict())
            state.buffer.stats = WriterStats()
            state.buffer_stats_at = now

    # --- object changes ----------------------------------------------------------------------------------------------

    def object_changed(
        self, key: str, obj: str, op: str, object_id: int | None, data: dict | None, by: str | None
    ) -> None:
        """Write a change of the SITAC's objects in what records the server of *key*, and keep it for the next
        keyframe. A writer about to open a chunk gets it in that chunk's keyframe."""
        now = self.clock()
        line = {"t": now, "type": "change", "object": obj, "op": op, "id": object_id, "data": data, "by": by}
        for state in self.servers.values():
            if key not in state.keys:
                continue
            sitac_store.apply_change(state.objects, line)
            for writer in state.writers():
                if not writer.needs_keyframe(now):
                    writer.add_line(line)

    # --- marks (ticket 07) --------------------------------------------------------------------------------------------

    async def mark(self, server_id: int, user: User, text: str, at: float | None = None) -> dict:
        """Drop a mark now in the buffer and in every recording being made on the server. Refused while the buffer is
        paused (D2: nobody on the server): a mark on a stretch with no flight would show nowhere.

        Ticket 09: with *at* (epoch seconds), at that moment of the past, the time shown to someone looking back: it
        must be in what the buffer holds, and goes in the buffer and in the recordings being made that hold it."""
        async with self._lock:
            state = await self._state(server_id)
            if at is not None:
                return await self._mark_past(state, user, text[: sitac_store.MARK_TEXT_MAX], at)
            if not state.present or state.buffer is None:
                raise RecorderError(409, "buffer_paused")
            now = self.clock()
            line = {"t": now, "type": "mark", "text": text[: sitac_store.MARK_TEXT_MAX], "by": user.nickname}
            mission = {"name": state.mission, "theatre": state.theatre}
            for writer in state.writers():
                # a recording started since the last pass has no chunk yet: it opens on its keyframe
                if not writer.has_chunk:
                    writer.open_chunk(now, state.objects, sorted(state.ucids), mission)
                writer.add_line(line)
            mark = sitac_store.mark_of(line)
            state.new_marks.append(mark)
            logger.info("SITAC recording: %s dropped a mark on %s", user.nickname, state.label)
            return mark

    async def _mark_past(self, state: ServerState, user: User, text: str, at: float) -> dict:
        held = await self._buffer(state, flush=False)
        if held is None:
            raise RecorderError(404, "buffer_empty")
        low, high, _segments = held
        now = self.clock()
        if not math.isfinite(at) or at < low - BOUND_SLACK_SECONDS or at > max(high, now) + BOUND_SLACK_SECONDS:
            raise RecorderError(422, "outside_buffer")
        at = round(max(low, min(at, now)), 3)
        line = {"t": at, "type": "mark", "text": text, "by": user.nickname}
        targets = [(self.buffer_folder(state.id), state.buffer)]
        targets += [(run.folder, run.writer) for run in state.runs() if run.started_at <= at]
        for folder, writer in targets:
            await self._add_past_line(folder, writer, line)
        if state.buffer is not None and not state.present:
            # a paused buffer is not flushed by the passes: its mark is written now
            await self._flush_buffer(state)
        mark = sitac_store.mark_of(line)
        state.new_marks.append(mark)
        logger.info("SITAC recording: %s dropped a mark at %s on %s", user.nickname, sitac_store.iso(at), state.label)
        return mark

    @staticmethod
    async def _add_past_line(folder: Path, writer: TrackWriter | None, line: dict) -> None:
        """A line of the past in the chunk of a folder that holds its moment: through the writer when it is the chunk
        it writes, else appended to the file under the writer's lock (a flush or a cut may be at work)."""
        chunks = await asyncio.to_thread(sitac_store.list_chunks, folder)
        current = writer.chunk_path if writer is not None else None
        if current is not None and all(path != current for _start, path in chunks):
            start = sitac_store.chunk_start(current.name)
            if start is not None:
                chunks.append((start, current))
        path = sitac_store.chunk_holding(chunks, line["t"])
        if path is None:
            return
        if writer is not None and path == current:
            writer.add_past_line(line)
            return

        def append() -> None:
            if writer is None:
                sitac_store.append_line(path, line)
                return
            with writer.lock:
                sitac_store.append_line(path, line)

        try:
            await asyncio.to_thread(append)
        except OSError:
            logger.exception("SITAC recording: could not write a mark in %s", path)

    @staticmethod
    def _note_buffer_mission(state: ServerState, now: float, mission: dict) -> None:
        """Keep the mission the buffer just wrote, when it is another one than the last kept."""
        if mission["name"] is None and mission["theatre"] is None:
            return
        last = state.new_missions[-1] if state.new_missions else None
        if last is None or (last["name"], last["theatre"]) != (mission["name"], mission["theatre"]):
            state.new_missions.append({"t": now, **mission})

    async def buffer_missions(self, server_id: int, since: float, until: float) -> list[dict]:
        """The missions a server's buffer recorded from *since* to *until*, in time order, one per change: the one
        flown at *since*, then each loaded after it. Its files are read once, the first time they are asked; the
        missions written since are kept in memory. Empty for a buffer written before the `mission` lines."""
        state = self.servers.get(server_id)
        if state is None:
            return []
        if state.disk_missions is None:
            state.disk_missions = await asyncio.to_thread(sitac_store.missions_of, self.buffer_folder(state.id))
        read_until = state.disk_missions[-1]["t"] if state.disk_missions else float("-inf")
        found: list[dict] = []
        for m in state.disk_missions + [m for m in state.new_missions if m["t"] > read_until]:
            if found and (found[-1]["name"], found[-1]["theatre"]) == (m["name"], m["theatre"]):
                continue
            found.append(m)
        before = [m for m in found if m["t"] <= since]
        # what was flown before the buffer's start is forgotten, but for the mission flown at its start
        state.disk_missions = [m for m in state.disk_missions if m["t"] >= (before[-1]["t"] if before else since)]
        state.new_missions = [m for m in state.new_missions if m["t"] >= (before[-1]["t"] if before else since)]
        return before[-1:] + [m for m in found if since < m["t"] <= until]

    async def buffer_marks(self, server_id: int, since: float) -> list[dict]:
        """The marks of a server's buffer from *since* (its first time), in time order. Its files are read once, the
        first time they are asked; the marks dropped since are kept in memory."""
        state = self.servers.get(server_id)
        if state is None:
            return []
        if state.disk_marks is None:
            state.disk_marks = await asyncio.to_thread(sitac_store.marks_of, self.buffer_folder(state.id))
        state.disk_marks = [m for m in state.disk_marks if m["t"] >= since]
        state.new_marks = [m for m in state.new_marks if m["t"] >= since]
        # a mark dropped before the files were read is in both
        known = {m["t"] for m in state.disk_marks}
        return sorted(state.disk_marks + [m for m in state.new_marks if m["t"] not in known], key=lambda m: m["t"])

    # --- start, stop, save -------------------------------------------------------------------------------------------

    async def _state(self, server_id: int) -> ServerState:
        if self._last_refresh is None:  # asked before the first pass
            await self.refresh()
        state = self.servers.get(server_id)
        if state is None or not state.enabled:
            raise RecorderError(409, "recording_disabled")
        if state.off:
            raise RecorderError(409, "recording_off")
        return state

    async def _start(
        self,
        state: ServerState,
        origin: str,
        user: User | None,
        *,
        schedule_id: int | None = None,
        head_since: float | None = None,
        starter_ucid: str | None = None,
    ) -> Run:
        now = self.clock()
        name = sitac_store.new_recording_id()
        folder = self.recording_folder(name)
        run = Run(
            recording_id=0,
            folder=folder,
            origin=origin,
            writer=await self._new_writer(folder),
            started_at=now,
            nickname=user.nickname if user else None,
            starter_ucid=starter_ucid,
            starter_seen_at=now if origin == "recorder" else None,
            ucids=set(state.ucids),
        )
        # attached before the head is cut: the next pass writes in it, after the instant the head ends
        if origin == "recorder":
            state.hand = run
        else:
            state.scheduled = run
        try:
            started_at = await self._open_run(state, run, user, now, schedule_id=schedule_id, head_since=head_since)
        except BaseException:
            # without its row nobody would ever see this recording, nor the retention delete it
            self._detach(state, run)
            await asyncio.to_thread(shutil.rmtree, folder, True)
            raise
        self._write_manifest(
            state, folder, origin=origin, by=run.nickname, started_at=started_at, row_status="recording", ended_at=None
        )
        logger.info("SITAC recording %s of %s started (%s)", run.recording_id, state.label, origin)
        return run

    async def _open_run(
        self,
        state: ServerState,
        run: Run,
        user: User | None,
        now: float,
        *,
        schedule_id: int | None,
        head_since: float | None,
    ) -> float:
        """Cut the head of a run from the buffer and create its row; when the recording starts."""
        folder, origin = run.folder, run.origin
        started_at = now
        if head_since is not None and head_since < now:
            stats, ucids, first_t, _mission = await self._cut_buffer(state, folder, head_since, now)
            run.base_stats.add(stats)
            run.ucids |= ucids
            if first_t is not None:
                started_at = first_t
                # a head from a paused buffer ends before now: the live part opens after a `gap` line
                chunks = await asyncio.to_thread(sitac_store.list_chunks, folder)
                head_end = await asyncio.to_thread(sitac_store.chunk_end, chunks[-1][1]) if chunks else None
                if head_end is not None and now - head_end > sitac_store.GAP_SECONDS:
                    run.writer.resume_after(head_end)
        run.started_at = started_at
        async with self.session_factory() as db:
            row = SitacRecording(
                folder=folder.name,
                server_id=state.id,
                server_name=state.label,
                origin=origin,
                status="recording",
                format_version=sitac_store.FORMAT_VERSION,
                mission=state.mission,
                theatre=state.theatre,
                started_at=datetime.fromtimestamp(started_at, UTC),
                user_id=user.id if user else None,
                user_nickname=user.nickname if user else None,
                schedule_id=schedule_id,
                starter_ucid=run.starter_ucid,
                starter_seen_at=datetime.fromtimestamp(now, UTC) if origin == "recorder" else None,
                ucids=sorted(run.ucids),
                stats=run.base_stats.as_dict(),
            )
            db.add(row)
            db.add(
                SitacRecordingLog(
                    server_id=state.id,
                    user_id=user.id if user else None,
                    user_nickname=user.nickname if user else None,
                    action="start",
                    detail=origin if head_since is None else f"{origin}, head {round(now - started_at)} s",
                )
            )
            await db.commit()
            run.recording_id = row.id
        return started_at

    @staticmethod
    def _detach(state: ServerState, run: Run) -> None:
        if state.hand is run:
            state.hand = None
        if state.scheduled is run:
            state.scheduled = None

    async def _finish(self, state: ServerState, run: Run, reason: str, user: User | None = None) -> None:
        """Stop a run: its last lines written, its manifest and its row completed, then its radio copied (D14).

        The run leaves the state once its row is saved: if that fails, it goes on, as its row says, and the stop can
        be asked again."""
        await asyncio.to_thread(run.writer.flush)
        ended = run.writer.last_t or self.clock()
        stats = WriterStats()
        stats.add(run.base_stats)
        stats.add(run.writer.stats)
        size = await asyncio.to_thread(sitac_store.folder_size, run.folder)
        skip_until = state.skip_until
        async with self.session_factory() as db:
            row = await db.get(SitacRecording, run.recording_id)
            if row is not None:
                row.status, row.ended_at, row.stop_reason = "saved", datetime.fromtimestamp(ended, UTC), reason
                row.stats, row.size_bytes, row.ucids = stats.as_dict(), size, sorted(run.ucids)
                row.radio_status = "pending"
                if run.starter_seen_at is not None:
                    row.starter_seen_at = datetime.fromtimestamp(run.starter_seen_at, UTC)
                if run.origin == "schedule" and reason == "hand":
                    opened = open_until(state.schedules, datetime.fromtimestamp(self.clock(), UTC))
                    if opened is not None:
                        server = await db.get(Server, state.id)
                        if server is not None:
                            server.sitac_schedule_skip_until = opened[0]
                        skip_until = _ts(opened[0])
                db.add(
                    SitacRecordingLog(
                        server_id=state.id,
                        user_id=user.id if user else None,
                        user_nickname=user.nickname if user else None,
                        action="stop",
                        detail=f"{run.origin}, {reason}",
                        duration_s=round(ended - run.started_at, 1),
                    )
                )
                await db.commit()
            self._detach(state, run)
            state.skip_until = skip_until
        self._write_manifest(
            state,
            run.folder,
            origin=run.origin,
            by=run.nickname,
            started_at=run.started_at,
            row_status="saved",
            ended_at=ended,
            stats=stats,
            stop_reason=reason,
        )
        # ticket 01 reads this line after the first real evening
        logger.info(
            "SITAC recording %s of %s saved (%s): %.0f s, %s, %d bytes on disk",
            run.recording_id,
            state.label,
            reason,
            ended - run.started_at,
            stats.as_dict(),
            size,
        )
        self._spawn_radio(run.recording_id)

    def _write_manifest(
        self,
        state: ServerState,
        folder: Path,
        *,
        origin: str,
        by: str | None,
        started_at: float,
        row_status: str,
        ended_at: float | None,
        stats: WriterStats | None = None,
        stop_reason: str | None = None,
        mission: dict | None = None,
    ) -> None:
        """*mission*: the one the recording opens on, when it is not the one flying now (a selection of the buffer)."""
        sitac_store.write_manifest(
            folder,
            {
                "id": folder.name,
                "status": row_status,
                "server": {"name": state.label, "dcsbot_name": state.bot_name},
                "mission": mission or {"name": state.mission, "theatre": state.theatre},
                "origin": origin,
                "by": by,
                "started_at": sitac_store.iso(started_at),
                "ended_at": sitac_store.iso(ended_at),
                "stop_reason": stop_reason,
                "views": list(sitac_store.VIEWS),
                "cadence": {"fast_s": self.fast_seconds, "slow_s": self.slow_seconds},
                "chunk_s": self.chunk_seconds,
                "stats": stats.as_dict() if stats else None,
                "radio": [],
            },
        )

    async def _cut_buffer(self, state: ServerState, target: Path, since: float, until: float) -> sitac_store.Cut:
        source = self.buffer_folder(state.id)
        if state.buffer is not None:
            await self._flush_buffer(state)
        lock = state.buffer.lock if state.buffer is not None else None

        def work():
            if lock is None:
                return sitac_store.cut(source, target, since, until, self.chunk_seconds)
            with lock:
                return sitac_store.cut(source, target, since, until, self.chunk_seconds)

        target.mkdir(parents=True, exist_ok=True)
        return await asyncio.to_thread(work)

    # --- what the routes call ----------------------------------------------------------------------------------------

    async def _buffer(
        self, state: ServerState, flush: bool = True
    ) -> tuple[float, float, list[tuple[float, float]]] | None:
        """What the buffer holds: its first and last times, and its stretches of flight; None when empty."""
        if flush and state.buffer is not None:
            await self._flush_buffer(state)
        spans = await asyncio.to_thread(sitac_store.buffer_spans, self.buffer_folder(state.id), state.chunk_ends)
        since = sitac_store.recorded_since(spans, self.buffer_seconds)
        if since is None or spans[-1][1] <= since:
            return None
        return since, spans[-1][1], sitac_store.segments(spans, since)

    async def buffer(self, server_id: int) -> tuple[float, float, list[tuple[float, float]]] | None:
        """What the buffer of a server holds, for the panel's timeline (D4): what is on disk, without waiting for the
        pass that runs (the lines not flushed yet are at most SITAC_RECORDING_FLUSH_SECONDS old)."""
        state = self.servers.get(server_id)
        if state is None:
            return None
        return await self._buffer(state, flush=False)

    async def _bounds(
        self, state: ServerState, since: float | None, until: float | None
    ) -> tuple[float, float, float, float]:
        """D4: a period of the buffer, its ends inside it. A bound that just left it is taken as its edge: the panel
        reads the buffer every 15 s, from what is on disk, and the buffer moves on meanwhile (BOUND_SLACK_SECONDS)."""
        held = await self._buffer(state)
        if held is None:
            raise RecorderError(404, "buffer_empty")
        low, high, _segments = held
        since = low if since is None else since
        until = high if until is None else until
        if since < low - BOUND_SLACK_SECONDS or until > high + BOUND_SLACK_SECONDS:
            raise RecorderError(422, "outside_buffer")
        since, until = max(low, since), min(high, until)
        if until <= since:
            raise RecorderError(422, "empty_period")
        return since, until, low, high

    async def start_recorder(self, server_id: int, user: User, since: float | None, ucid: str | None) -> int:
        """D5: start the recorder by hand; with *since*, the buffer from that time is its head."""
        async with self._lock:
            state = await self._state(server_id)
            if state.hand is not None:
                raise RecorderError(409, "already_recording")
            head = None
            if since is not None:
                head, _until, _low, _high = await self._bounds(state, since, None)
            run = await self._start(state, "recorder", user, head_since=head, starter_ucid=ucid)
            return run.recording_id

    async def stop(self, server_id: int, user: User, origin: str) -> int:
        """Stop the recorder (`recorder`) or the schedules' recording (`schedule`) by hand."""
        async with self._lock:
            state = await self._state(server_id)
            run = state.hand if origin == "recorder" else state.scheduled
            if run is None:
                raise RecorderError(409, "not_recording")
            await self._finish(state, run, "hand", user)
            return run.recording_id

    async def save_buffer(self, server_id: int, user: User, since: float | None, until: float | None) -> int:
        """D4: keep all the buffer, or the part of it from *since* to *until*."""
        async with self._lock:
            state = await self._state(server_id)
            since, until, _low, _high = await self._bounds(state, since, until)
            name = sitac_store.new_recording_id()
            folder = self.recording_folder(name)
            stats, ucids, first_t, mission = await self._cut_buffer(state, folder, since, until)
            if first_t is None:
                await asyncio.to_thread(shutil.rmtree, folder, True)
                raise RecorderError(404, "buffer_empty")
            # the mission the selection opens on, not the one flying now: the server may have changed it since, or
            # stopped (a buffer written before the mission lines has none: the one flying now, as before)
            if mission is None:
                mission = {"name": state.mission, "theatre": state.theatre}
            lines_end = until
            size = await asyncio.to_thread(sitac_store.folder_size, folder)
            async with self.session_factory() as db:
                row = SitacRecording(
                    folder=name,
                    server_id=state.id,
                    server_name=state.label,
                    origin="buffer",
                    status="saved",
                    format_version=sitac_store.FORMAT_VERSION,
                    mission=mission["name"],
                    theatre=mission["theatre"],
                    started_at=datetime.fromtimestamp(first_t, UTC),
                    ended_at=datetime.fromtimestamp(lines_end, UTC),
                    user_id=user.id,
                    user_nickname=user.nickname,
                    stop_reason="hand",
                    ucids=sorted(ucids),
                    stats=stats.as_dict(),
                    size_bytes=size,
                    radio_status="pending",
                )
                db.add(row)
                db.add(
                    SitacRecordingLog(
                        server_id=state.id,
                        user_id=user.id,
                        user_nickname=user.nickname,
                        action="save",
                        detail="buffer",
                        duration_s=round(lines_end - first_t, 1),
                    )
                )
                await db.commit()
                recording_id = row.id
            self._write_manifest(
                state,
                folder,
                origin="buffer",
                by=user.nickname,
                started_at=first_t,
                row_status="saved",
                ended_at=lines_end,
                stats=stats,
                stop_reason="hand",
                mission=mission,
            )
            logger.info(
                "SITAC recording %s of %s saved from the buffer: %.0f s, %s",
                recording_id,
                state.label,
                lines_end - first_t,
                stats.as_dict(),
            )
            self._spawn_radio(recording_id)
            return recording_id

    async def set_off(self, server_id: int, off: bool, user: User) -> None:
        """D3: the master switch, already saved in the database: off stops the buffer, the recorder and the schedules'
        recording now; on lets the next pass start again what must run."""
        async with self._lock:
            state = self.servers.get(server_id)
            if state is not None:
                state.off = off
                if off:
                    await self._stop_all(state, "switch", user)

    async def reload(self) -> None:
        """A setting or a schedule changed: read them again now."""
        async with self._lock:
            await self.refresh()

    async def shutdown(self) -> None:
        """The backend stops: what is pending is written and what the runs measured is saved; the rows stay
        `recording`, and the next start resumes them."""
        async with self._lock:
            for state in self.servers.values():
                for writer in [w for w in (state.buffer, *(r.writer for r in state.runs())) if w is not None]:
                    await asyncio.to_thread(writer.flush)
            async with self.session_factory() as db:
                for state in self.servers.values():
                    for run in state.runs():
                        row = await db.get(SitacRecording, run.recording_id)
                        if row is not None:
                            self._save_progress(row, run)
                await db.commit()

    def status(self, server_id: int) -> dict:
        state = self.servers.get(server_id)
        if state is None:
            return {"buffering": False, "recorder": None, "schedule": None}
        return {
            "buffering": state.buffer is not None and state.present and state.enabled and not state.off,
            "recorder": _run_status(state.hand),
            "schedule": _run_status(state.scheduled),
        }

    # --- the radio (D14) ---------------------------------------------------------------------------------------------

    def _spawn_radio(self, recording_id: int) -> None:
        task = asyncio.ensure_future(self.copy_radio(recording_id))
        self._radio_tasks.add(task)
        task.add_done_callback(self._radio_tasks.discard)

    async def _copy_radio(self, recording_id: int) -> None:
        from app.services import sitac_radio

        try:
            await sitac_radio.copy(self, recording_id)
        except Exception:
            logger.exception("SITAC recording %s: the radio was not copied", recording_id)


def _run_status(run: Run | None) -> dict | None:
    if run is None:
        return None
    return {
        "id": run.recording_id,
        "started_at": sitac_store.iso(run.started_at),
        "by": run.nickname,
        "auto_stop_from": sitac_store.iso(run.starter_seen_at) if run.origin == "recorder" else None,
    }


def _ts(moment: datetime) -> float:
    if moment.tzinfo is None:  # SQLite gives naive UTC
        moment = moment.replace(tzinfo=UTC)
    return moment.timestamp()


# ---------------------------------------------------------------------------------------------------------------------
# The one recorder of the backend
# ---------------------------------------------------------------------------------------------------------------------

_recorder: Recorder | None = None
_task: asyncio.Task | None = None


def get_recorder() -> Recorder | None:
    return _recorder


def set_recorder(recorder: Recorder | None) -> None:
    """For the tests, and for `start`."""
    global _recorder
    _recorder = recorder


def start() -> None:
    """Start the recorder when SITAC_RECORDINGS_DIR is set (the backend's lifespan)."""
    global _task
    if not settings.SITAC_RECORDINGS_DIR:
        logger.info("SITAC recording disabled: SITAC_RECORDINGS_DIR is not set")
        return
    from app.database import AsyncSessionLocal

    recorder = Recorder(Path(settings.SITAC_RECORDINGS_DIR), AsyncSessionLocal)
    set_recorder(recorder)
    _task = asyncio.ensure_future(recorder.run_forever())
    logger.info("SITAC recording started in %s", settings.SITAC_RECORDINGS_DIR)


async def stop() -> None:
    """At shutdown: what is pending is written; the recordings stay `recording` and resume at the next start."""
    global _task
    recorder = _recorder
    if _task is not None:
        _task.cancel()
        try:
            await _task
        except (asyncio.CancelledError, Exception):
            pass
        _task = None
    if recorder is None:
        return
    try:
        await recorder.shutdown()
    except Exception:
        logger.exception("SITAC recording: the shutdown did not write everything")
    set_recorder(None)

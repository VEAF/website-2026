"""The files of a SITAC recording (VMCT FEAT-SITAC-FLIGHT-RECORDING, D13): the storage is the export format.

One folder per recording, holding exactly what an export holds (ticket 04 zips it):

    manifest.json                       what the folder is: format, version, server, mission, period, views, stats, radio
    chunks/chunk-<epoch ms>.jsonl.gz    the lines, in time order; the name is the time of the chunk's first line
    radio/<side>-<n>.ogg                the recorded SRS radio of the period, one mixed track per side (D14)

The rolling buffer of a server (D2) is a folder of the same shape without a manifest, `buffer/<server id>/chunks`.

A chunk is JSON lines compressed with gzip, written as one gzip member per flush: a crash loses at most the lines not
flushed yet, and a member cut short by the crash is skipped on reading. Each chunk begins with a keyframe: the objects of
the SITAC, the players seen, and the next frame of each view is whole. A chunk can be read alone, and a period can be cut
out of a folder without reading what comes before its chunk.

The lines (`t` is the real UTC time, seconds since the epoch, to the millisecond):

    {"t", "type": "frame", "view", "full": true, "data": {...}}   the live tables of a view as the site serves them
    {"t", "type": "frame", "view", "full": false, "data": {...}}  only the moving part of them (FAST_KEYS)
    {"t", "type": "objects", "data": {"zones": [...], "notes": [...], "cards": [...]}}   the SITAC's objects then
    {"t", "type": "change", "object", "op", "id", "data", "by"}   one change of one object, and who made it
    {"t", "type": "presence", "ucids": [...]}                     the DCS players holding a slot (D10 reads it)
    {"t", "type": "mission", "name", "theatre"}                   the mission flown, at the head of a chunk (ticket 03:
                                                                  the player draws the theatre the frames are on)
    {"t", "type": "gap", "since"}                                 nothing was written from `since` to `t` (a restart)
    {"t", "type": "mark", "text", "by"}                           a mark a pilot dropped on the timeline (ticket 07):
                                                                  its text (MARK_TEXT_MAX at most) and who dropped it

The lines of a chunk come in time order, but for a `mark` dropped at a moment of the past (ticket 09: the time shown
while looking back): it goes at the end of the chunk that holds that moment. Every reader of marks reads every line of a
chunk, and a cut takes a chunk's lines up to its end whatever their order.

Views: `blue` and `red` (what a pilot of that side sees), `game_master` (everything).
A new version number is a new FORMAT_VERSION; an older file must stay readable (ticket 01 may tune the format). A
reader skips a line whose type it does not know: the `mark` lines came in version 1, and an older reader passes them by.
"""

import gzip
import json
import logging
import os
import shutil
import threading
import time
import uuid
import zlib
from typing import NamedTuple
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

logger = logging.getLogger(__name__)

FORMAT = "veaf-sitac-recording"
FORMAT_VERSION = 1

VIEWS = ("blue", "red", "game_master")
#: the longest text of a mark (ticket 07)
MARK_TEXT_MAX = 80
#: what moves every few seconds in a view's live tables: written on their own between two whole frames (D12)
FAST_KEYS = ("players", "players_age_seconds", "aircraft", "weapons")

CHUNKS = "chunks"
RADIO = "radio"
MANIFEST = "manifest.json"
CHUNK_PREFIX = "chunk-"
CHUNK_SUFFIX = ".jsonl.gz"


def chunk_name(t: float) -> str:
    return f"{CHUNK_PREFIX}{int(t * 1000):013d}{CHUNK_SUFFIX}"


def chunk_start(name: str) -> float | None:
    if not (name.startswith(CHUNK_PREFIX) and name.endswith(CHUNK_SUFFIX)):
        return None
    digits = name[len(CHUNK_PREFIX) : -len(CHUNK_SUFFIX)]
    return int(digits) / 1000 if digits.isdigit() else None


def list_chunks(folder: Path) -> list[tuple[float, Path]]:
    """The chunks of a folder, oldest first, with the time of their first line."""
    directory = folder / CHUNKS
    if not directory.is_dir():
        return []
    found = []
    for path in directory.iterdir():
        start = chunk_start(path.name)
        if start is not None:
            found.append((start, path))
    return sorted(found)


#: a gzip member's lines are held until the member ends, so that one cut short by a crash is skipped whole; a member
#: larger than this (a whole period cut in one go) gives its lines as they come
MEMBER_HELD_BYTES = 8 * 1024 * 1024
READ_BLOCK = 256 * 1024


def iter_chunk(path: Path):
    """The whole lines of a chunk, read as a stream: one block of the file and one gzip member at a time in memory.

    A gzip member or a line cut short (a crash while writing) ends the reading; the lines of a member cut short are
    skipped, unless it is larger than MEMBER_HELD_BYTES."""
    try:
        source = open(path, "rb")
    except OSError:
        return
    with source:
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
        held = bytearray()  # the current member's output not given yet
        pending = b""  # compressed bytes not fed yet
        while True:
            if not pending:
                try:
                    pending = source.read(READ_BLOCK)
                except OSError:
                    return
                if not pending:
                    return  # the end of the file: a member not finished is cut short, its held lines skipped
            try:
                held += decoder.decompress(pending)
            except zlib.error:
                return
            pending = b""
            if decoder.eof:
                pending = decoder.unused_data
                decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
                if not held.endswith(b"\n") and held:
                    held += b"\n"  # a member always ends a line
                cut = len(held)
            elif len(held) > MEMBER_HELD_BYTES:
                cut = held.rfind(b"\n") + 1
            else:
                continue
            for text in bytes(held[:cut]).split(b"\n"):
                if not text:
                    continue
                try:
                    line = json.loads(text)
                except ValueError:
                    return
                if isinstance(line, dict):
                    yield line
            del held[:cut]


def read_chunk(path: Path) -> list[dict]:
    """Every whole line of a chunk; a gzip member or a line cut short (a crash while writing) ends the reading."""
    return list(iter_chunk(path))


def read_lines(folder: Path, since: float | None = None, until: float | None = None) -> list[dict]:
    """The lines of a folder between two times (inclusive), in order."""
    chunks = list_chunks(folder)
    out: list[dict] = []
    for index, (start, path) in enumerate(chunks):
        following = chunks[index + 1][0] if index + 1 < len(chunks) else None
        if until is not None and start > until:
            break
        if since is not None and following is not None and following <= since:
            continue
        for line in read_chunk(path):
            t = line.get("t")
            if not isinstance(t, (int, float)):
                continue
            if (since is None or t >= since) and (until is None or t <= until):
                out.append(line)
    return out


def _dumps(line: dict) -> bytes:
    return json.dumps(line, separators=(",", ":"), ensure_ascii=False).encode() + b"\n"


@dataclass
class WriterStats:
    """What a writer measured (ticket 01): the JSON before and after gzip, the frames per view, the gzip time."""

    raw_bytes: int = 0
    compressed_bytes: int = 0
    frames: dict[str, int] = field(default_factory=dict)
    compress_ms: float = 0.0

    def add(self, other: "WriterStats") -> None:
        self.raw_bytes += other.raw_bytes
        self.compressed_bytes += other.compressed_bytes
        self.compress_ms += other.compress_ms
        for view, count in other.frames.items():
            self.frames[view] = self.frames.get(view, 0) + count

    def as_dict(self) -> dict:
        return {
            "raw_bytes": self.raw_bytes,
            "compressed_bytes": self.compressed_bytes,
            "frames": dict(self.frames),
            "compress_ms": round(self.compress_ms, 1),
        }


class DiskGuard:
    """The free-space floor (D17): below it nothing more is written, and the log says so once, then once when it is
    back. The free space is read at most every CHECK_SECONDS."""

    CHECK_SECONDS = 30.0

    def __init__(self, root: Path, floor_mb: int, clock=time.monotonic):
        self.root = root
        self.floor = floor_mb * 1024 * 1024
        self.clock = clock
        self._checked_at: float | None = None
        self._ok = True

    def free_bytes(self) -> int:
        return shutil.disk_usage(self.root).free

    def ok(self) -> bool:
        now = self.clock()
        if self._checked_at is not None and now - self._checked_at < self.CHECK_SECONDS:
            return self._ok
        self._checked_at = now
        try:
            free = self.free_bytes()
        except OSError:
            free = 0
        ok = free >= self.floor
        if ok != self._ok:
            if ok:
                logger.warning("SITAC recording: free space back above the floor (%d MB), writing again", free >> 20)
            else:
                logger.warning(
                    "SITAC recording: %d MB free, under the floor of %d MB: nothing more is written",
                    free >> 20,
                    self.floor >> 20,
                )
        self._ok = ok
        return ok


class TrackWriter:
    """Writes the lines of one folder (a recording, or a server's buffer) in chunks of `chunk_seconds`.

    `add` keeps the lines in memory; `flush` compresses them into one gzip member appended to the current chunk; both
    are called from the recorder, `flush` in a thread. The lock lets a cut read the folder while it is being written.
    `keyframe` is asked for the objects and the players at the head of each chunk.
    """

    def __init__(
        self,
        folder: Path,
        *,
        chunk_seconds: float,
        slow_seconds: float,
        guard: DiskGuard | None = None,
        ends: dict[str, float] | None = None,
    ):
        self.folder = folder
        # chunk file name -> time of its last line, kept as the lines come; a buffer shares it with its spans
        self.ends: dict[str, float] = ends if ends is not None else {}
        self.chunk_seconds = chunk_seconds
        self.slow_seconds = slow_seconds
        self.guard = guard
        # held while the files are written or read (a flush, a cut); `_pending_lock` only while the lines change hands
        self.lock = threading.Lock()
        self._pending_lock = threading.Lock()
        self.stats = WriterStats()
        self._pending: list[tuple[Path, dict]] = []
        self._chunk_path: Path | None = None
        self._chunk_started: float | None = None
        self._last_full: dict[str, float] = {}
        self._last_t: float | None = None
        self._resumed_from: float | None = None
        self._mission: tuple[str | None, str | None] | None = None
        (folder / CHUNKS).mkdir(parents=True, exist_ok=True)
        chunks = list_chunks(folder)
        if chunks:
            # a folder written before a restart: the next chunk says from when nothing was written
            last = read_chunk(chunks[-1][1])
            times = [line["t"] for line in last if isinstance(line.get("t"), (int, float))]
            self._resumed_from = max(times) if times else chunks[-1][0]
            self._last_t = self._resumed_from
            self.ends[chunks[-1][1].name] = self._resumed_from

    @property
    def last_t(self) -> float | None:
        return self._last_t

    @property
    def has_chunk(self) -> bool:
        """Whether a chunk was opened: a line may then be added, even past the chunk's length."""
        return self._chunk_path is not None

    def needs_keyframe(self, t: float) -> bool:
        """Whether the next line at *t* opens a chunk, which must begin with the objects and the players."""
        return self._chunk_started is None or t - self._chunk_started >= self.chunk_seconds

    def open_chunk(self, t: float, objects: dict, ucids: list[str], mission: dict | None = None) -> None:
        """Start a chunk at *t* with its keyframe; the lines not flushed yet still go to the chunk before. *mission*:
        `{"name", "theatre"}` when known."""
        self._chunk_started = t
        self._chunk_path = self.folder / CHUNKS / chunk_name(t)
        self._last_full.clear()
        if self._resumed_from is not None:
            self._add({"t": t, "type": "gap", "since": self._resumed_from})
            self._resumed_from = None
        self._add({"t": t, "type": "objects", "data": objects})
        self._add({"t": t, "type": "presence", "ucids": sorted(ucids)})
        self._mission = None
        self.note_mission(t, mission)

    def note_mission(self, t: float, mission: dict | None) -> None:
        """The mission flown at *t*, written at the head of a chunk and when it changes (another mission loaded)."""
        known = (mission.get("name"), mission.get("theatre")) if mission else (None, None)
        if known == (None, None) or known == self._mission or self._chunk_started is None:
            return
        self._mission = known
        self._add({"t": t, "type": "mission", "name": known[0], "theatre": known[1]})

    def _add(self, line: dict) -> None:
        with self._pending_lock:
            self._pending.append((self._chunk_path, line))
        self._last_t = line["t"]
        self.ends[self._chunk_path.name] = line["t"]

    def resume_after(self, t: float) -> None:
        """The folder holds lines up to *t* written elsewhere (a recorder's head cut from a paused buffer): the next
        chunk opens after a `gap` line when it comes later than GAP_SECONDS after it."""
        self._last_t = t
        self._resumed_from = t

    def pause(self) -> None:
        """Nothing more to write for now (D2: nobody left on the server): the next line opens a chunk, after a `gap`
        line that says since when nothing was written."""
        if self._chunk_started is not None:
            self._chunk_started = None
            self._resumed_from = self._last_t

    def add_frame(self, t: float, view: str, data: dict) -> None:
        """A view's live tables at *t*: whole every `slow_seconds` and at the head of a chunk, else their moving part."""
        full = view not in self._last_full or t - self._last_full[view] >= self.slow_seconds
        if full:
            self._last_full[view] = t
            payload = data
        else:
            payload = {k: data[k] for k in FAST_KEYS if k in data}
        self._add({"t": t, "type": "frame", "view": view, "full": full, "data": payload})
        self.stats.frames[view] = self.stats.frames.get(view, 0) + 1

    def add_line(self, line: dict) -> None:
        """Any other line, in the chunk open (`needs_keyframe` false)."""
        self._add(line)

    @property
    def chunk_path(self) -> Path | None:
        """The chunk the lines go to, written or not yet."""
        return self._chunk_path

    def add_past_line(self, line: dict) -> None:
        """A line of a moment already written (ticket 09: a mark at the time shown), in the chunk open, after lines
        later than it: neither the chunk's end nor the time of the last line move back."""
        with self._pending_lock:
            self._pending.append((self._chunk_path, line))

    def has_pending(self) -> bool:
        return bool(self._pending)

    def flush(self) -> None:
        """Compress the pending lines into their chunks, one gzip member each; dropped under the free-space floor.

        Called in a thread: the event loop goes on adding lines meanwhile."""
        with self.lock:
            with self._pending_lock:
                pending, self._pending = self._pending, []
            if not pending:
                return
            if self.guard is not None and not self.guard.ok():
                return
            groups: list[tuple[Path, list[dict]]] = []
            for path, line in pending:
                if groups and groups[-1][0] == path:
                    groups[-1][1].append(line)
                else:
                    groups.append((path, [line]))
            for path, lines in groups:
                raw = b"".join(_dumps(line) for line in lines)
                started = time.perf_counter()
                member = gzip.compress(raw, compresslevel=6, mtime=0)
                self.stats.compress_ms += (time.perf_counter() - started) * 1000
                try:
                    with open(path, "ab") as out:
                        out.write(member)
                        out.flush()
                        os.fsync(out.fileno())
                except OSError:
                    logger.exception("SITAC recording: could not write %s", path)
                    continue
                self.stats.raw_bytes += len(raw)
                self.stats.compressed_bytes += len(member)


def folder_size(folder: Path) -> int:
    return sum(p.stat().st_size for p in folder.rglob("*") if p.is_file())


def new_recording_id() -> str:
    return uuid.uuid4().hex


# ---------------------------------------------------------------------------------------------------------------------
# A period cut out of a folder (the buffer saved, the head of a recorder)
# ---------------------------------------------------------------------------------------------------------------------


def apply_change(objects: dict, line: dict) -> None:
    """Apply one `change` line to an `objects` block (`zones`, `notes`, `cards`, each a list of dicts with an `id`)."""
    collection = {"zone": "zones", "note": "notes", "card": "cards"}.get(line.get("object"))
    if collection is None:
        return
    items = objects.setdefault(collection, [])
    op = line.get("op")
    if op == "clear_before":  # a mission restart: the cards of the earlier runs go
        started = line.get("data", {}).get("started")
        objects[collection] = [c for c in items if not isinstance(started, int) or c.get("started", 0) >= started]
        return
    kept = [item for item in items if item.get("id") != line.get("id")]
    if op in ("create", "update") and isinstance(line.get("data"), dict):
        kept.append(line["data"])
    objects[collection] = kept


def _lines_from(source: Path, since: float, until: float):
    """The lines of *source* up to *until*, from the start of the chunk that holds *since*: each chunk begins with a
    keyframe, so nothing before it is needed. One chunk in memory at a time."""
    chunks = list_chunks(source)
    base = 0
    for index, (start, _path) in enumerate(chunks):
        if start <= since:
            base = index
    for start, path in chunks[base:]:
        if start > until:
            return
        for line in read_chunk(path):
            t = line.get("t")
            if isinstance(t, (int, float)) and t <= until:
                yield line


class _State:
    """What the SITAC showed at a moment, laid line after line from a keyframe: the objects, each view's last whole
    frame with the moving parts written after it, the players present, the mission."""

    def __init__(self, views: tuple[str, ...] | None = None):
        self.views = views
        self.objects: dict = {"zones": [], "notes": [], "cards": []}
        self.frames: dict[str, dict] = {}
        self.frames_t: dict[str, float] = {}  # when each view's last frame was read
        self.present: set[str] = set()
        self.mission: dict | None = None

    def lay(self, line: dict) -> None:
        kind = line.get("type")
        if kind == "objects" and isinstance(line.get("data"), dict):
            self.objects = line["data"]
        elif kind == "change":
            apply_change(self.objects, line)
        elif kind == "frame" and isinstance(line.get("data"), dict):
            if self.views is None or line.get("view") in self.views:
                _lay(self.frames, line)
                self.frames_t[line.get("view")] = line["t"]
        elif kind == "presence":
            self.present = set(line.get("ucids") or [])
        elif kind == "mission":
            self.mission = {"name": line.get("name"), "theatre": line.get("theatre")}

    def keyframe(self, t: float) -> list[dict]:
        """The head of a chunk opened at *t*: the state as whole lines."""
        lines = [
            {"t": t, "type": "objects", "data": self.objects},
            {"t": t, "type": "presence", "ucids": sorted(self.present)},
        ]
        if self.mission:
            lines.append({"t": t, "type": "mission", **self.mission})
        for view in VIEWS:
            if view in self.frames:
                lines.append({"t": t, "type": "frame", "view": view, "full": True, "data": self.frames[view]})
        return lines


class Cut(NamedTuple):
    """What `cut` wrote: its stats, the players seen, the time of its first line (None when the period holds nothing),
    and the mission it opens on (None before the recorder wrote mission lines)."""

    stats: WriterStats
    seen: set[str]
    first_t: float | None
    mission: dict | None


def cut(source: Path, target: Path, since: float, until: float, chunk_seconds: float | None = None) -> Cut:
    """Copy the lines of *source* from *since* to *until* into *target*, read and written as a stream.

    The copy begins with a keyframe made at its first instant on or after *since*: the objects as they were then (the
    chunk's keyframe, and the changes since), and each view's last whole frame with the moving parts written after it
    laid on it. With *chunk_seconds*, it is cut in chunks of that length, each opening on a keyframe, as the recorder
    writes them: the player reads a moment without reading what comes before its chunk (ticket 03).
    """
    stats = WriterStats()
    seen: set[str] = set()
    state = _State()
    first_t: float | None = None
    mission: dict | None = None
    opened: float | None = None
    out = None
    path: Path | None = None
    started = time.perf_counter()

    def write(line: dict) -> None:
        raw = _dumps(line)
        out.write(raw)
        stats.raw_bytes += len(raw)
        if line.get("type") == "frame":
            stats.frames[line["view"]] = stats.frames.get(line["view"], 0) + 1

    def open_at(t: float) -> None:
        nonlocal out, path, opened, mission
        if out is not None:
            out.close()
            stats.compressed_bytes += path.stat().st_size
        (target / CHUNKS).mkdir(parents=True, exist_ok=True)
        path = target / CHUNKS / chunk_name(t)
        out = gzip.open(path, "wb", compresslevel=6)
        if opened is None:
            mission = state.mission
        opened = t
        for line in state.keyframe(t):
            write(line)

    held: list[dict] = []  # the gap and mark lines of the first instant, written after the keyframe
    try:
        for line in _lines_from(source, since, until):
            t, kind = line["t"], line.get("type")
            if t < since:
                state.lay(line)  # the state before the period: the keyframe carries it
                continue
            if first_t is None:
                first_t = t
            if t == first_t and out is None:
                # the state at the first instant: the keyframe carries it too
                if kind in ("gap", "mark"):
                    held.append(line)
                else:
                    state.lay(line)
                if kind == "presence":
                    seen |= state.present
                continue
            if out is None:
                seen |= state.present
                open_at(first_t)
                for kept in held:
                    write(kept)
            elif chunk_seconds is not None and t - opened >= chunk_seconds and kind != "gap":
                open_at(t)
            write(line)
            state.lay(line)
            if kind == "presence":
                seen |= state.present
        if first_t is not None and out is None:
            seen |= state.present
            open_at(first_t)
            for kept in held:
                write(kept)
    finally:
        if out is not None:
            out.close()
            stats.compressed_bytes += path.stat().st_size
    # for a cut, the time of the whole copy: reading, decompressing and compressing again
    stats.compress_ms = (time.perf_counter() - started) * 1000
    return Cut(stats, seen, first_t, mission)


# ---------------------------------------------------------------------------------------------------------------------
# What the player reads (ticket 03)
# ---------------------------------------------------------------------------------------------------------------------


def window(folder: Path, view: str, since: float, until: float) -> dict:
    """A period of a folder for one view, read from the chunk that holds *since*: the state at *since* (the objects,
    the view's whole frame, the players, the mission) and the lines after it up to *until*, the other views' frames
    left out. Nothing after *until* is read."""
    state = _State(views=(view,))
    lines: list[dict] = []
    chunks = list_chunks(folder)
    base = 0
    for index, (start, _path) in enumerate(chunks):
        if start <= since:
            base = index
    for start, path in chunks[base:]:
        if start > until:
            break
        for line in iter_chunk(path):
            t = line.get("t")
            if not isinstance(t, (int, float)):
                continue
            if t > until:
                break
            if t <= since:
                state.lay(line)
            elif line.get("type") != "frame" or line.get("view") == view:
                lines.append(line)
        else:
            continue
        break
    return {
        "objects": state.objects,
        "frame": state.frames.get(view),
        # the player places the aircraft between this frame and the next one by their times
        "frame_t": state.frames_t.get(view) if view in state.frames else None,
        "presence": sorted(state.present),
        "mission": state.mission,
        "lines": lines,
    }


def scan(folder: Path) -> dict:
    """What a recording holds on its time axis, read once whole as a stream: its first and last times, the `gap` lines
    (a restart, a pause of the buffer), the marks and the last mission named. Every line is decoded: the player's routes
    keep the answer per folder (`sitac_replay._scans`), so a saved recording is read this way once."""
    first: float | None = None
    last: float | None = None
    gaps: list[tuple[float, float]] = []
    marks: list[dict] = []
    mission: dict | None = None
    for _start, path in list_chunks(folder):
        for line in iter_chunk(path):
            t = line.get("t")
            if not isinstance(t, (int, float)):
                continue
            first = t if first is None else min(first, t)
            last = t if last is None else max(last, t)
            kind = line.get("type")
            if kind == "gap" and isinstance(line.get("since"), (int, float)):
                gaps.append((line["since"], t))
            elif kind == "mark":
                if (found := mark_of(line)) is not None:
                    marks.append(found)
            elif kind == "mission":
                mission = {"name": line.get("name"), "theatre": line.get("theatre")}
    return {
        "first": first,
        "last": last,
        "gaps": gaps,
        "marks": sorted(marks, key=lambda m: m["t"]),
        "mission": mission,
    }


def mark_of(line: dict) -> dict | None:
    """A `mark` line as the player gets it, None when it is malformed (a file from elsewhere, D19)."""
    t, text, by = line.get("t"), line.get("text"), line.get("by")
    if not isinstance(t, (int, float)) or not isinstance(text, str) or not text:
        return None
    return {"t": t, "text": text[:MARK_TEXT_MAX], "by": by if isinstance(by, str) else None}


def mark_text(raw: str) -> str:
    """A mark's text as typed, made one line: the control characters dropped, the spaces and line breaks collapsed. The
    routes refuse it empty or longer than MARK_TEXT_MAX."""
    return " ".join("".join(c for c in raw if c.isprintable() or c.isspace()).split())


def marks_of(folder: Path) -> list[dict]:
    """The marks of a folder, in time order. Only the lines that hold a mark are decoded as JSON: the others are only
    decompressed."""
    found: list[dict] = []
    needle = b'"type":"mark"'
    for _start, path in list_chunks(folder):
        try:
            with gzip.open(path, "rb") as source:
                for raw in source:
                    if needle not in raw:
                        continue
                    try:
                        line = json.loads(raw)
                    except ValueError:
                        continue
                    if isinstance(line, dict) and line.get("type") == "mark" and (mark := mark_of(line)) is not None:
                        found.append(mark)
        except (OSError, EOFError, zlib.error):
            # a member cut short by a crash ends the reading of that chunk: the marks before it are kept
            continue
    return sorted(found, key=lambda m: m["t"])


def missions_of(folder: Path) -> list[dict]:
    """The `mission` lines of a folder (`{"t", "name", "theatre"}`), in time order. As `marks_of`, only those lines are
    decoded as JSON."""
    found: list[dict] = []
    needle = b'"type":"mission"'
    for _start, path in list_chunks(folder):
        try:
            with gzip.open(path, "rb") as source:
                for raw in source:
                    if needle not in raw:
                        continue
                    try:
                        line = json.loads(raw)
                    except ValueError:
                        continue
                    if (
                        isinstance(line, dict)
                        and line.get("type") == "mission"
                        and isinstance(line.get("t"), (int, float))
                    ):
                        found.append({"t": line["t"], "name": line.get("name"), "theatre": line.get("theatre")})
        except (OSError, EOFError, zlib.error):
            continue
    return sorted(found, key=lambda m: m["t"])


def flight_segments(
    first: float | None, last: float | None, gaps: list[tuple[float, float]]
) -> list[tuple[float, float]]:
    """The stretches of a recording between its gaps, the short ones (under GAP_SECONDS) not counted."""
    if first is None or last is None:
        return []
    out: list[list[float]] = [[first, last]]
    for since, until in sorted(gaps):
        if until - since < GAP_SECONDS or not (out[-1][0] <= since < out[-1][1]):
            continue
        end = out[-1][1]
        out[-1][1] = since
        if until < end:
            out.append([until, end])
    return [(a, b) for a, b in out if b >= a]


def _lay(frames: dict[str, dict], line: dict) -> None:
    """A frame line on a view's last whole frame: a whole one replaces it, a moving part updates it."""
    view = line.get("view")
    if line.get("full"):
        frames[view] = dict(line["data"])
    elif view in frames:
        frames[view] = {**frames[view], **line["data"]}


#: a pause shorter than this between two chunks of a buffer is not shown as a gap
GAP_SECONDS = 30.0


def chunk_end(path: Path) -> float | None:
    """The time of the last line of a chunk, None when it holds none."""
    times = [line["t"] for line in read_chunk(path) if isinstance(line.get("t"), (int, float))]
    return max(times) if times else None


def buffer_spans(folder: Path, ends: dict[str, float]) -> list[tuple[float, float, Path]]:
    """Each chunk of a buffer as (start, time of its last line, path). A chunk is written without a pause: a buffer
    paused opens a new chunk when it goes on. *ends* holds the last times known, by file name; a chunk not in it is
    read once."""
    spans = []
    for start, path in list_chunks(folder):
        end = ends.get(path.name)
        if end is None:
            end = chunk_end(path)  # a chunk pruned meanwhile reads as empty
            if end is None:
                continue
            ends[path.name] = end
        spans.append((start, max(start, end), path))
    return spans


def recorded_since(spans: list[tuple[float, float, Path]], seconds: float) -> float | None:
    """D2: the time from which the spans hold *seconds* of recorded flight up to their last line, the pauses not
    counted; their first time when they hold less. None when there is nothing."""
    if not spans:
        return None
    left = seconds
    following: float | None = None  # the start of the chunk after, when no pause comes between
    for start, end, _path in reversed(spans):
        # a chunk lasts until the next one opens, the step between its last line and it included
        stop = following if following is not None and following - end <= GAP_SECONDS else end
        if stop - start >= left:
            return stop - left
        left -= stop - start
        following = start
    return spans[0][0]


def segments(spans: list[tuple[float, float, Path]], since: float) -> list[tuple[float, float]]:
    """The stretches of flight the spans hold from *since*, split where nothing was written for GAP_SECONDS."""
    out: list[list[float]] = []
    for start, end, _path in spans:
        if end <= since:
            continue
        start = max(start, since)
        if out and start - out[-1][1] <= GAP_SECONDS:
            out[-1][1] = max(out[-1][1], end)
        else:
            out.append([start, end])
    return [(a, b) for a, b in out]


def prune_recorded(folder: Path, ends: dict[str, float], seconds: float) -> int:
    """D2: delete the chunks that end before the last *seconds* of recorded flight. Time while the buffer is paused
    does not count: a buffer nobody wrote in for days keeps its last flight. Returns how many."""
    spans = buffer_spans(folder, ends)
    low = recorded_since(spans, seconds)
    removed = 0
    for _start, end, path in spans[:-1]:
        if low is not None and end < low:
            try:
                path.unlink()
                ends.pop(path.name, None)
                removed += 1
            except OSError:
                logger.warning("SITAC recording: could not delete %s", path)
    return removed


def chunk_holding(chunks: list[tuple[float, Path]], t: float) -> Path | None:
    """The chunk that holds the moment *t*: the last one opened at or before it, else the first one."""
    found = None
    for start, path in sorted(chunks):
        if start <= t or found is None:
            found = path
        if start > t:
            break
    return found


def append_line(path: Path, line: dict) -> int:
    """One line appended to a chunk as a gzip member of its own (ticket 09: a mark at a moment of the past, in a chunk
    no writer writes any more); returns the bytes written."""
    member = gzip.compress(_dumps(line), compresslevel=6, mtime=0)
    with open(path, "ab") as out:
        out.write(member)
        out.flush()
        os.fsync(out.fileno())
    return len(member)


def iso(t: float | datetime | None) -> str | None:
    if t is None:
        return None
    moment = t if isinstance(t, datetime) else datetime.fromtimestamp(t, UTC)
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def write_manifest(folder: Path, manifest: dict) -> None:
    """Write the manifest whole, through a temporary file: a crash never leaves half of one."""
    body = {"format": FORMAT, "version": FORMAT_VERSION, **manifest}
    temporary = folder / (MANIFEST + ".tmp")
    temporary.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(temporary, folder / MANIFEST)


def read_manifest(folder: Path) -> dict | None:
    try:
        return json.loads((folder / MANIFEST).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None

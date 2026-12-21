"""Bookmarks written into a Tacview file as it streams through: one per recorded radio transmission, so Tacview's time
line shows who speaks and on what frequency (« 251.000 AM — Enfield 1-1 (bleus) »).

The ACMI format (Tacview doc, « ACMI flight recordings 2.2 »)
-------------------------------------------------------------

* A text file, UTF-8, `FileType=text/acmi/tacview` then `FileVersion=2.2`, then lines `<object id>,<properties>`.
* `#<seconds>` opens a frame: the lines after it happen that many seconds after the global `ReferenceTime`
  (`0,ReferenceTime=2026-06-01T12:00:00Z`).
* A global event: `0,Event=<type>|<object ids>|<text>`; without object, `0,Event=Bookmark|<text>`. A `Bookmark` is
  « highlighted in the time line and in the event log »; a `Message` is a generic event, shown in the log only. So a
  transmission is a `Bookmark`.
* A comma in a value is escaped `\\,`; a line ending with a backslash goes on on the next line.
* The doc says Tacview « will do its best » to reorder data presented out of order: not a promise. So each bookmark
  goes in a frame of its own, inserted just before the first frame of the file that comes after it, the time line
  kept in order; one later than the file's last frame goes at its end.
* A whole recording is a `.zip.acmi`: a zip holding the text (`….txt.acmi`). It is unzipped, rewritten and zipped
  again as it streams, read through its local header (the zip's directory is at its end): a member it cannot read
  that way (stored, its size after its data) passes untouched, without bookmarks.

Nothing is held whole: the text goes through line by line, the zip piece by piece.
"""

import re
import struct
import zipfile
import zlib
from dataclasses import dataclass, field
from datetime import UTC, datetime

#: the sender's name, typed by the player in SRS, is cut to this many characters (the time line is narrow)
MAX_SENDER = 32

#: the rewritten text is zipped again as small as DCS zips it (zip's default level): on the replay 126 (10.6 MB), 1.6 s
#: against 0.5 s at level 1, which makes the file 16 % bigger (VEAF/website-2026#350)
COMPRESS_LEVEL = 6

SIDE_NAMES = {2: "bleus", 1: "rouges", 0: "neutres"}

_ZIP_MAGIC = b"PK\x03\x04"
_LOCAL_HEADER = struct.Struct("<4s5H3L2H")  # signature, version, flags, method, time, date, crc, sizes, name, extra
_FRAME = re.compile(rb"^#([0-9.]+)\r?$", re.MULTILINE)
_REFERENCE = re.compile(rb"^0,(?:.*[^\\],)?ReferenceTime=([0-9T:.\-]+Z?)", re.MULTILINE)


@dataclass(order=True, frozen=True)
class Bookmark:
    at: datetime  # on the telemetry clock: ReferenceTime + the frame's offset
    text: str = field(compare=False)  # already escaped for the ACMI (`label`)


def _clean(text: str) -> str:
    """A value typed by a player, made safe for a bookmark: one line, no event separator, commas escaped."""
    text = " ".join(text.split())  # newlines and tabs: a new line would end the event
    text = text.replace("\\", "/").replace("|", "/")  # a backslash continues a line, a bar splits the event
    return text.replace(",", "\\,")


def label(transmission: dict) -> str:
    """« 251.000 AM — Enfield 1-1 (bleus) », escaped for the ACMI."""
    mhz = transmission.get("frequency_mhz")
    if isinstance(mhz, int | float) and not isinstance(mhz, bool):
        frequency = f"{mhz:.3f} {transmission.get('modulation') or ''}".strip()
    else:
        frequency = "?"
    sender = str(transmission.get("sender") or "inconnu").strip() or "inconnu"
    if len(sender) > MAX_SENDER:
        sender = sender[: MAX_SENDER - 1] + "…"
    text = f"{frequency} — {sender}"
    side = SIDE_NAMES.get(transmission.get("coalition"))
    if side:
        text += f" ({side})"
    return _clean(text)


def _seconds(value: float) -> str:
    return f"{value:.2f}".rstrip("0").rstrip(".")


def _continues(data: bytes) -> bool:
    """Whether *data*, complete lines, ends with a line that goes on on the next one (a trailing backslash)."""
    return data.endswith((b"\\\n", b"\\\r\n"))


def _reference(raw: bytes) -> datetime | None:
    try:
        moment = datetime.fromisoformat(raw.decode().replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


class _Text:
    """The ACMI text with its bookmarks, line by line."""

    def __init__(self, bookmarks: list[Bookmark]):
        self._waiting = sorted(bookmarks)  # until the ReferenceTime is read
        self._pending: list[tuple[float, str]] = []  # (offset, text), sorted
        self._reference: datetime | None = None
        self._carry = b""  # the last line, not complete yet
        self._continued = False  # whether the line before the carry ends with a backslash
        self._ends_line = True  # whether what was given out ends with a new line
        self.placed = 0  # the bookmarks written so far

    @property
    def _active(self) -> bool:
        return bool(self._waiting or self._pending)

    def feed(self, data: bytes) -> bytes:
        data, self._carry = self._carry + data, b""
        if not self._active:  # every bookmark placed: the rest passes as it comes
            return self._out(data)
        cut = data.rfind(b"\n") + 1
        self._carry = data[cut:]
        return self._out(self._lines(data[:cut]))

    def finish(self) -> bytes:
        out = self._lines(self._carry) if self._active else b""
        self._carry = b""
        tail = b"".join(self._event(offset, text) for offset, text in self._pending)
        self._pending = []
        if tail and not self._ends_line and not out.endswith(b"\n"):
            tail = b"\n" + tail
        return self._out(out + tail)

    def _out(self, data: bytes) -> bytes:
        if data:
            self._ends_line = data.endswith(b"\n")
        return data

    def _event(self, offset: float, text: str) -> bytes:
        self.placed += 1
        return f"#{_seconds(offset)}\n0,Event=Bookmark|{text}\n".encode()

    def _start(self, reference: datetime) -> None:
        self._reference = reference
        for bookmark in self._waiting:
            offset = (bookmark.at - reference).total_seconds()
            if offset >= 0:  # before the file's start: nowhere to show it
                self._pending.append((offset, bookmark.text))
        self._waiting = []

    def _before_next(self, data: bytes) -> bool:
        """Whether every frame of *data* comes no later than the next bookmark, read from its last frame alone: then
        nothing goes in it, and its frames need not be read one by one (a file can have a frame every 20 ms)."""
        where = data.rfind(b"\n#")
        if where < 0 or _continues(data[max(where - 2, 0) : where + 1]):
            return False
        frame = _FRAME.match(data, where + 1)
        try:
            return frame is not None and float(frame.group(1)) <= self._pending[0][0]
        except ValueError:
            return False

    def _lines(self, data: bytes) -> bytes:
        """Complete lines (or the file's last one), the bookmarks inserted before the frames that come after them."""
        if not data:
            return data
        if self._pending and self._before_next(data):
            self._continued = _continues(data)
            return data
        parts = []
        done = 0
        for frame in _FRAME.finditer(data):
            if not self._active:
                break
            begin = frame.start()
            # the three bytes before the frame, not all of them: a copy per frame would be quadratic
            if _continues(data[max(begin - 3, 0) : begin]) if begin else self._continued:
                continue  # the rest of a value written on several lines
            if self._reference is None:
                found = _REFERENCE.search(data, done, begin)
                reference = _reference(found.group(1)) if found else None
                if reference is None:  # no ReferenceTime before the first frame: no bookmark can be placed
                    self._waiting = []
                    break
                self._start(reference)
            try:
                at = float(frame.group(1))
            except ValueError:
                continue
            events = []
            while self._pending and self._pending[0][0] < at:
                events.append(self._event(*self._pending.pop(0)))
            if events:
                parts += [data[done:begin], *events]
                done = begin
        if self._reference is None and self._waiting:
            found = _REFERENCE.search(data, done)
            reference = _reference(found.group(1)) if found else None
            if reference is not None:
                self._start(reference)
        parts.append(data[done:])
        self._continued = _continues(data)
        return b"".join(parts)


class _Buffer:
    """Where zipfile writes the rewritten member: bytes kept until they are given out. Not seekable, so the sizes go
    after the data (data descriptor), as for the download's own zip."""

    def __init__(self):
        self._data = bytearray()

    def write(self, data) -> int:
        self._data += data
        return len(data)

    def flush(self) -> None:
        pass

    def take(self) -> bytes:
        out = bytes(self._data)
        self._data.clear()
        return out


class Rewriter:
    """A Tacview file (text or `.zip.acmi`), given piece by piece, given out with *bookmarks* in it.

    `feed` each piece as it comes and give out what it returns, then what `finish` returns."""

    def __init__(self, bookmarks: list[Bookmark]):
        self._text = _Text(bookmarks) if bookmarks else None
        self._head = b""  # the first bytes, until the kind of file is known
        self._mode = "head" if bookmarks else "pass"
        self._inflater = None
        self._stored_left = 0
        self._buffer = _Buffer()
        self._archive: zipfile.ZipFile | None = None
        self._member = None

    @property
    def placed(self) -> int:
        """How many bookmarks went into the file: none when it could not be read (no ReferenceTime, a zip it cannot
        read as a stream)."""
        return self._text.placed if self._text is not None and self._mode != "pass" else 0

    def feed(self, data: bytes) -> bytes:
        if self._mode == "pass":
            return data
        if self._mode == "text":
            return self._text.feed(data)
        if self._mode == "zip":
            return self._zipped(data)
        self._head += data
        return self._open(final=False)

    def finish(self) -> bytes:
        if self._mode == "head":
            out = self._open(final=True)
            return out + self.finish() if self._mode != "head" else out
        if self._mode == "text":
            return self._text.finish()
        if self._mode == "zip":
            self._member.write(self._text.finish())
            self._member.close()
            self._archive.close()
            self._mode = "done"
            return self._buffer.take()
        return b""

    def _open(self, final: bool) -> bytes:
        """The kind of file, once enough of its head has come."""
        head = self._head
        if not head.startswith(_ZIP_MAGIC[: len(head)]) or (final and len(head) < len(_ZIP_MAGIC)):
            self._mode, self._head = "text", b""
            return self._text.feed(head)
        if len(head) < _LOCAL_HEADER.size:
            return self._pass(head) if final else b""
        _, _, flags, method, _, _, _, packed, unpacked, name_size, extra_size = _LOCAL_HEADER.unpack_from(head)
        start = _LOCAL_HEADER.size + name_size + extra_size
        if len(head) < start:
            return self._pass(head) if final else b""
        sized_after = bool(flags & 0x08)
        if flags & 0x01 or method not in (0, 8) or (method == 0 and sized_after):
            return self._pass(head)  # encrypted, another compression, or a stored member whose end is unknown
        raw_name = head[_LOCAL_HEADER.size : _LOCAL_HEADER.size + name_size]
        name = raw_name.decode("utf-8" if flags & 0x800 else "cp437", errors="replace")
        self._inflater = zlib.decompressobj(-15) if method == 8 else None
        self._stored_left = packed
        self._archive = zipfile.ZipFile(self._buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=COMPRESS_LEVEL)
        big = not sized_after and unpacked > 2**30
        # by name, so the member takes the archive's compression and level
        self._member = self._archive.open(name, "w", force_zip64=big)
        self._mode, self._head = "zip", b""
        return self._zipped(head[start:])

    def _pass(self, data: bytes) -> bytes:
        self._mode, self._head = "pass", b""
        return data

    def _zipped(self, data: bytes) -> bytes:
        if self._inflater is not None:
            if self._inflater.eof:  # the member is read: the rest is the zip's directory
                return b""
            text = self._inflater.decompress(data)
        else:
            text, self._stored_left = data[: self._stored_left], max(self._stored_left - len(data), 0)
        self._member.write(self._text.feed(text))
        return self._buffer.take()

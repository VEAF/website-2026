"""Export and import of the SITAC's recordings (VMCT FEAT-SITAC-FLIGHT-RECORDING 04, D13 and D18).

The storage is the export format (D13): an export is a zip of the recording's folder, entries at its root
(`manifest.json`, `chunks/chunk-<epoch ms>.jsonl.gz`, `radio/<side>-<n>.ogg`, `radio/transmissions.json`), written as
a stream: one block of one file in memory at a time. The chunks and the radio are compressed already, so they are
stored as they are; only the JSON files are deflated.

An import (D18) reads such a zip from a file on disk and checks everything before anything is stored:

* the zip itself (a corrupted file fails its CRC), and nothing but the entries above, by name: no path of the zip ever
  leaves the folder it is unpacked in;
* the manifest: the format, and a version this site reads; a newer version is refused with a clear message;
* the sizes: what the zip says it unpacks to, and what it really unpacks to, against a bound;
* every chunk: gzip and JSON lines, each with its time; a member cut short at the end of a chunk is what a crash of the
  recorder leaves, and is read as the player reads it (skipped);
* the radio named by the manifest is there, and `transmissions.json` is a list.

Pure functions on files: the routes (`api/sitac_recordings_admin.py`) call them in a thread.
"""

import json
import math
import re
import shutil
import stat
import time
import zipfile
import zlib
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

from app.services import sitac_radio, sitac_store

#: where an import is received and checked, under SITAC_RECORDINGS_DIR: the same disk as the recordings, so that the
#: checked folder moves into place in one rename
IMPORTS = "imports"
#: an import left there by a restart is deleted by the retention's job after this long
IMPORT_STALE_SECONDS = 3600
#: the names a recording's zip may hold; anything else is refused, which leaves no room for a path out of the folder
CHUNK_ENTRY = re.compile(r"^chunks/chunk-\d{13}\.jsonl\.gz$")
RADIO_ENTRY = re.compile(r"^radio/[A-Za-z0-9_-]{1,48}\.ogg$")
FOLDER_ENTRIES = {f"{sitac_store.CHUNKS}/", f"{sitac_store.RADIO}/"}
#: files compressed already: stored in the zip as they are
STORED_SUFFIXES = (".gz", ".ogg")
#: what the export reads and the import writes at a time
BLOCK = 256 * 1024
#: one gzip member of a chunk held whole while it is checked: the recorder flushes a few seconds at a time, a cut
#: writes a whole chunk (five minutes) in one; far more than either is not a recording
MEMBER_MAX_BYTES = 64 * 1024 * 1024
#: the JSON lines of a recording are about ten times its gzip; what all its chunks decompress to is bounded at this
#: many times what the import may unpack
RAW_FACTOR = 20
#: the times a line may carry (epoch seconds): 2000 to 2100; anything else is not a recording of this site
T_MIN, T_MAX = 946_684_800, 4_102_444_800
#: a manifest is a few kB
MANIFEST_MAX_BYTES = 1024 * 1024


class ImportRefused(Exception):
    """A file the import does not take: `reason` is the key the page translates, `message` says it in French."""

    def __init__(self, reason: str, message: str, status_code: int = 422, **extra):
        super().__init__(message)
        self.reason = reason
        self.message = message
        self.status_code = status_code
        self.extra = extra

    def detail(self) -> dict:
        return {"reason": self.reason, "message": self.message, **self.extra}


# --- export --------------------------------------------------------------------------------------------------------


def export_entries(folder: Path) -> list[tuple[str, Path]]:
    """The files of a recording's folder that its export holds, the manifest first, by their name in the zip."""
    entries: list[tuple[str, Path]] = []
    manifest = folder / sitac_store.MANIFEST
    if manifest.is_file():
        entries.append((sitac_store.MANIFEST, manifest))
    for _start, path in sitac_store.list_chunks(folder):
        entries.append((f"{sitac_store.CHUNKS}/{path.name}", path))
    radio = folder / sitac_store.RADIO
    if radio.is_dir():
        for path in sorted(radio.iterdir()):
            name = f"{sitac_store.RADIO}/{path.name}"
            if path.is_file() and (RADIO_ENTRY.match(name) or name == sitac_radio.TRANSMISSIONS):
                entries.append((name, path))
    return entries


class _Sink:
    """What zipfile writes to: no seek, so it writes each file's sizes after its data (a data descriptor); the bytes
    written are taken away as they come."""

    def __init__(self):
        self._parts: list[bytes] = []

    def write(self, data) -> int:
        self._parts.append(bytes(data))
        return len(data)

    def flush(self) -> None:
        pass

    def take(self) -> bytes:
        out = b"".join(self._parts)
        self._parts.clear()
        return out


def iter_zip(folder: Path) -> Iterator[bytes]:
    """The zip of a recording's folder, block after block (StreamingResponse runs it in a thread)."""
    sink = _Sink()
    with zipfile.ZipFile(sink, "w", allowZip64=True) as archive:
        for name, path in export_entries(folder):
            info = zipfile.ZipInfo.from_file(path, name)
            info.compress_type = zipfile.ZIP_STORED if name.endswith(STORED_SUFFIXES) else zipfile.ZIP_DEFLATED
            with open(path, "rb") as source, archive.open(info, "w") as target:
                while block := source.read(BLOCK):
                    target.write(block)
                    if data := sink.take():
                        yield data
            if data := sink.take():
                yield data
    if data := sink.take():
        yield data


# --- import --------------------------------------------------------------------------------------------------------


@dataclass
class Imported:
    """What an import found in a file it took: the manifest, the time axis, the mission, the players seen."""

    manifest: dict
    version: int
    first: float
    last: float
    mission: dict | None
    ucids: set[str] = field(default_factory=set)
    radio_tracks: int = 0
    size_bytes: int = 0


def _corrupted(what: str) -> ImportRefused:
    return ImportRefused("import_corrupted", f"Le fichier est abîmé ({what}) : rien n'a été importé.")


def _entries(archive: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    """The files of the zip, each name checked; the folders' own entries are skipped."""
    seen: set[str] = set()
    files = []
    for info in archive.infolist():
        name = info.filename
        if name in FOLDER_ENTRIES:
            continue
        allowed = (
            name == sitac_store.MANIFEST
            or name == sitac_radio.TRANSMISSIONS
            or CHUNK_ENTRY.match(name)
            or RADIO_ENTRY.match(name)
        )
        if not allowed or name in seen:
            raise ImportRefused(
                "import_unexpected_entry",
                f"Ce n'est pas un enregistrement de la SITAC : « {name[:80]} » n'a rien à faire dans le fichier.",
            )
        if info.flag_bits & 0x1:
            raise ImportRefused("import_encrypted", "Le fichier est chiffré : il ne peut pas être importé.")
        if stat.S_ISLNK(info.external_attr >> 16):
            raise ImportRefused("import_unexpected_entry", f"« {name[:80]} » est un lien, pas un fichier.")
        seen.add(name)
        files.append(info)
    return files


def check_manifest(manifest: object) -> int:
    """The version of a manifest this site reads; refused otherwise, a newer version with its own message."""
    if not isinstance(manifest, dict) or manifest.get("format") != sitac_store.FORMAT:
        raise ImportRefused("import_not_a_recording", "Ce fichier n'est pas un enregistrement de la SITAC.")
    version = manifest.get("version")
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise ImportRefused("import_not_a_recording", "Ce fichier n'est pas un enregistrement de la SITAC.")
    if version > sitac_store.FORMAT_VERSION:
        raise ImportRefused(
            "import_newer_version",
            f"Cet enregistrement est au format {version}, plus récent que celui que ce site sait lire "
            f"({sitac_store.FORMAT_VERSION}) : mets le site à jour avant de l'importer.",
            version=version,
            supported=sitac_store.FORMAT_VERSION,
        )
    _check_shape(manifest)
    return version


def _bad_manifest(what: str) -> ImportRefused:
    return ImportRefused("import_bad_manifest", f"Le manifeste de l'enregistrement est incohérent ({what}).")


def _check_shape(manifest: dict) -> None:
    """What the player reads of the manifest has the type it expects: a recording that would fail every time it is
    opened is refused now."""
    for key in ("server", "mission"):
        block = manifest.get(key)
        if block is None:
            continue
        if not isinstance(block, dict):
            raise _bad_manifest(key)
        for field_name in ("name", "dcsbot_name", "theatre"):
            if block.get(field_name) is not None and not isinstance(block.get(field_name), str):
                raise _bad_manifest(f"{key}.{field_name}")
    views = manifest.get("views")
    if views is not None and (
        not isinstance(views, list) or not views or any(v not in sitac_store.VIEWS for v in views)
    ):
        raise _bad_manifest("views")
    for key in ("origin", "by"):
        if manifest.get(key) is not None and not isinstance(manifest.get(key), str):
            raise _bad_manifest(key)


def _unpack(archive: zipfile.ZipFile, info: zipfile.ZipInfo, target: Path, left: int) -> int:
    """Write one entry under *target*, counting what it really unpacks to; returns the bytes written."""
    path = target / info.filename
    path.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    try:
        with archive.open(info) as source, open(path, "wb") as out:
            while block := source.read(BLOCK):
                written += len(block)
                if written > left:
                    raise ImportRefused("import_too_large", "Le fichier décompressé est trop gros.", status_code=413)
                out.write(block)
    except (zipfile.BadZipFile, zlib.error, EOFError, NotImplementedError) as exc:
        # a CRC that does not match, a stream cut short, an unknown compression; a disk error is ours and goes on
        raise _corrupted(info.filename) from exc
    return written


def _check_chunk(path: Path, found: dict, raw_max: int) -> None:
    """Every gzip member and every line of a chunk, strictly; a member cut short at the end is skipped (a crash).

    What a member decompresses to is bounded before it is allocated (a few bytes of gzip can stand for gigabytes), and
    so is what all the chunks of the import decompress to (*raw_max*, counted in `found["raw"]`)."""
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    held = bytearray()
    with open(path, "rb") as source:
        pending = b""
        while True:
            if not pending:
                pending = source.read(BLOCK)
                if not pending:
                    break
            room = MEMBER_MAX_BYTES + 1 - len(held)
            try:
                out = decoder.decompress(pending, room)
            except zlib.error as exc:
                raise _corrupted(path.name) from exc
            held += out
            found["raw"] += len(out)
            if len(held) > MEMBER_MAX_BYTES or found["raw"] > raw_max:
                raise ImportRefused("import_too_large", "Le fichier décompressé est trop gros.", status_code=413)
            pending = decoder.unconsumed_tail
            if decoder.eof:
                pending = decoder.unused_data
                decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
                _check_lines(bytes(held), path.name, found)
                held.clear()
    # what is left is a member cut short: the player skips it too


def _check_lines(member: bytes, name: str, found: dict) -> None:
    for text in member.split(b"\n"):
        if not text.strip():
            continue
        try:
            line = json.loads(text)
        except ValueError as exc:
            raise _corrupted(name) from exc
        t = line.get("t") if isinstance(line, dict) else None
        if not isinstance(t, (int, float)) or isinstance(t, bool) or not math.isfinite(t) or not T_MIN <= t <= T_MAX:
            raise _corrupted(name)
        found["first"] = t if found["first"] is None else min(found["first"], t)
        found["last"] = t if found["last"] is None else max(found["last"], t)
        kind = line.get("type")
        if kind == "presence" and isinstance(line.get("ucids"), list):
            found["ucids"].update(u for u in line["ucids"] if isinstance(u, str) and u)
        elif kind == "mission":
            found["mission"] = {"name": line.get("name"), "theatre": line.get("theatre")}


def check_and_unpack(zip_path: Path, target: Path, max_unpacked: int, free_bytes: int | None = None) -> Imported:
    """Check a recording's zip and unpack it into *target* (a new folder). Raises ImportRefused, *target* left for the
    caller to delete. *free_bytes*: what the disk may take, the free-space floor taken off (D17)."""
    try:
        archive = zipfile.ZipFile(zip_path)
    except (zipfile.BadZipFile, OSError) as exc:
        raise ImportRefused("import_not_a_zip", "Ce fichier n'est pas un zip, ou il est abîmé.") from exc
    with archive:
        files = _entries(archive)
        names = {info.filename: info for info in files}
        if sitac_store.MANIFEST not in names:
            raise ImportRefused("import_not_a_recording", "Ce fichier n'est pas un enregistrement de la SITAC.")
        if names[sitac_store.MANIFEST].file_size > MANIFEST_MAX_BYTES:
            raise ImportRefused("import_not_a_recording", "Ce fichier n'est pas un enregistrement de la SITAC.")
        try:
            manifest = json.loads(archive.read(names[sitac_store.MANIFEST]))
        except (zipfile.BadZipFile, zlib.error, EOFError, ValueError) as exc:
            raise _corrupted(sitac_store.MANIFEST) from exc
        version = check_manifest(manifest)
        if not any(CHUNK_ENTRY.match(name) for name in names):
            raise ImportRefused("import_empty", "Cet enregistrement ne contient aucune image de la carte.")
        announced = sum(info.file_size for info in files)
        if announced > max_unpacked:
            raise ImportRefused("import_too_large", "Le fichier décompressé est trop gros.", status_code=413)
        if free_bytes is not None and announced > free_bytes:
            raise ImportRefused(
                "import_disk_full", "Il n'y a plus assez de place sur le disque du site.", status_code=507
            )
        target.mkdir(parents=True)
        left = max_unpacked
        for info in files:
            left -= _unpack(archive, info, target, left)

    found: dict = {"first": None, "last": None, "mission": None, "ucids": set(), "raw": 0}
    for _start, path in sitac_store.list_chunks(target):
        _check_chunk(path, found, max_unpacked * RAW_FACTOR)
    if found["first"] is None:
        raise ImportRefused("import_empty", "Cet enregistrement ne contient aucune image de la carte.")

    tracks = manifest.get("radio") or []
    if not isinstance(tracks, list):
        raise _bad_manifest("radio")
    for track in tracks:
        name = track.get("file") if isinstance(track, dict) else None
        if not isinstance(name, str) or not RADIO_ENTRY.match(name) or not (target / name).is_file():
            raise ImportRefused("import_bad_manifest", "Le manifeste nomme une piste radio absente du fichier.")
    transmissions = target / sitac_radio.TRANSMISSIONS
    if transmissions.exists():
        try:
            index = json.loads(transmissions.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise _corrupted(sitac_radio.TRANSMISSIONS) from exc
        if not isinstance(index, list):
            raise _corrupted(sitac_radio.TRANSMISSIONS)

    return Imported(
        manifest=manifest,
        version=version,
        first=found["first"],
        last=found["last"],
        mission=found["mission"],
        ucids=found["ucids"],
        radio_tracks=len(tracks),
        size_bytes=sitac_store.folder_size(target),
    )


def remove(path: Path) -> None:
    shutil.rmtree(path, ignore_errors=True)


def purge_stale_imports(root: Path, now: float | None = None) -> int:
    """Delete what a restart left in the imports' folder; returns how many."""
    folder = root / IMPORTS
    if not folder.is_dir():
        return 0
    now = now or time.time()
    removed = 0
    for path in folder.iterdir():
        try:
            if now - path.stat().st_mtime > IMPORT_STALE_SECONDS:
                remove(path)
                removed += 1
        except OSError:
            continue
    return removed

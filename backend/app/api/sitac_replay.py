"""The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): the list of the recordings and of the buffers, and what
the player reads of one of them, a period at a time.

Who reads what, enforced here on every route (the pages only hide what is refused anyway):

* a saved recording follows the rule of the Replays page (D10): a member sees only the recordings where one of their
  aircraft flew, matched by the UCID of their linked DCS player, never by name; ROLE_REPLAYS_ALL and ROLE_ADMIN see
  them all, and so does ROLE_SITAC_RECORDINGS_ADMIN, who exports, imports and deletes them (ticket 04,
  `sitac_recordings_admin.py`). A recording someone may not read is answered 404, as one that does not exist;
* the rolling buffer of a server is ROLE_SITAC_BUFFER's (or an admin's), D8;
* every view (blue, red, game master) to whoever may read the recording, during the mission too (D9).

The player never reads a recording whole: it asks a window of WINDOW_MAX_S at most, which the backend reads from the
chunk that holds its start (each chunk opens on a keyframe), one chunk in memory at a time, in a thread.

The radio: a saved recording plays its own copy (D14), one mixed track per side, through a link signed for that
recording (an audio element cannot send the JWT; the link lets the browser ask the parts it needs). A buffer plays its
radio straight from the SRS gateway (D14a), one transmission at a time, as the gateway stored it.
"""

import asyncio
import gzip
import json
import logging
import math
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import FileResponse, StreamingResponse
from jose import JWTError, jwt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from app.auth.dependencies import get_current_user
from app.auth.permissions import (
    can_admin_sitac_recordings,
    can_open_replays,
    can_record_sitac,
    can_see_all_replays,
    can_watch_sitac_buffer,
)
from app.config import settings
from app.database import get_db
from app.models.dcs import Player, Server
from app.models.sitac_recording import SitacRecording
from app.models.user import User
from app.api.sitac_recording import mark_text_or_refuse
from app.schemas.sitac_recording import MarkOut
from app.schemas.sitac_replay import (
    RecordingMarkIn,
    BufferItemOut,
    BufferRadioOut,
    RadioTrackOut,
    RecordingItemOut,
    RecordingRadioOut,
    ReplayInfoOut,
    ReplayListOut,
    SegmentOut,
    TransmissionOut,
)
from app.services import dcsbot as dcsbot_service
from app.services import sitac_radio, sitac_store, srs_gateway
from app.services.replay_radio import SIDES
from app.services.sitac_recorder import Recorder, get_recorder

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/sitac-replay", tags=["sitac-replay"])

PAGE_SIZE_MAX = 100
#: the longest period one window spans: two minutes of flight are a few hundred kB of JSON for one view
WINDOW_MAX_S = 600.0
#: the player keeps a radio link for the whole evening it watches; each use checks the rights again
RADIO_LINK_SECONDS = 12 * 3600
RADIO_TOKEN_TYPE = "sitac_radio"
#: a buffer's transmission may be listened to once it was listed to its reader, for this long
HEARD_SECONDS = 3600.0
NOT_FOUND = "Enregistrement introuvable"


# --- who reads what ------------------------------------------------------------------------------------------------


async def _own_ucid(db: AsyncSession, user: User) -> str | None:
    """The UCID of the visitor's linked DCS player, or None."""
    if user.player_id is None:
        return None
    player = await db.get(Player, user.player_id)
    return player.ucid if player is not None and player.ucid else None


def _sees_all(user: User) -> bool:
    return can_see_all_replays(user) or can_admin_sitac_recordings(user)


def _may_read(row: SitacRecording, user: User, ucid: str | None) -> bool:
    """D10: ROLE_REPLAYS_ALL (or an admin) reads them all, and the recordings admin (D8) who manages them; a member,
    those where their DCS player held a slot."""
    if _sees_all(user):
        return True
    return can_open_replays(user) and ucid is not None and ucid in (row.ucids or [])


async def _readable(db: AsyncSession, user: User, recording_id: int) -> SitacRecording:
    row = await db.get(SitacRecording, recording_id)
    if row is None or not _may_read(row, user, await _own_ucid(db, user)):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return row


def _recorder() -> Recorder:
    recorder = get_recorder()
    if recorder is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail={"reason": "recording_unavailable"})
    return recorder


async def _buffer_server(db: AsyncSession, user: User, server_id: int) -> Server:
    """A recorded server whose buffer the visitor may watch (ROLE_SITAC_BUFFER)."""
    if not can_watch_sitac_buffer(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "buffer_role_needed"})
    server = await db.get(Server, server_id)
    if server is None or not server.sitac_recording or not server.dcsbot_name:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail={"reason": "unknown_buffer"})
    return server


# --- the list ------------------------------------------------------------------------------------------------------


def _item(row: SitacRecording) -> RecordingItemOut:
    return RecordingItemOut(
        id=row.id,
        server_name=row.server_name,
        mission=row.mission,
        theatre=row.theatre,
        origin=row.origin,
        status=row.status,
        started_at=sitac_store.iso(_aware(row.started_at)),
        ended_at=sitac_store.iso(_aware(row.ended_at)) if row.ended_at else None,
        by=row.user_nickname,
        radio_status=row.radio_status,
        size_bytes=row.size_bytes or 0,
        keep=bool(row.keep),
    )


def _marks(marks: list[dict]) -> list[MarkOut]:
    return [MarkOut(t=sitac_store.iso(m["t"]), text=m["text"], by=m.get("by")) for m in marks]


def _segments(segments: list[tuple[float, float]]) -> list[SegmentOut]:
    return [SegmentOut(since=sitac_store.iso(a), until=sitac_store.iso(b)) for a, b in segments]


async def _buffer_mission(recorder, server_id: int, held) -> tuple[str | None, str | None]:
    """The mission and theatre a buffer recorded, from its own `mission` lines (FIX-SITE-DOC-REVIEW-6-44 06): the
    missions in order when it spans several, the last one's theatre. The mission flying now only for a buffer written
    before those lines; nothing for an empty buffer."""
    if held is None:
        return None, None
    missions = await recorder.buffer_missions(server_id, held[0], held[1])
    if not missions:
        state = recorder.servers.get(server_id)
        return (state.mission, state.theatre) if state else (None, None)
    names = [m["name"] for m in missions if m["name"]]
    return (" → ".join(names) or None), missions[-1]["theatre"]


async def _buffer_items(db: AsyncSession) -> list[BufferItemOut]:
    recorder = get_recorder()
    if recorder is None:
        return []
    servers = (
        (await db.execute(select(Server).where(Server.sitac_recording.is_(True)).order_by(Server.name))).scalars().all()
    )
    items = []
    for server in servers:
        if not server.dcsbot_name:
            continue
        held = await recorder.buffer(server.id)
        mission, theatre = await _buffer_mission(recorder, server.id, held)
        item = BufferItemOut(server_id=server.id, server_name=server.name, mission=mission, theatre=theatre)
        if held is not None:
            item.since, item.until = sitac_store.iso(held[0]), sitac_store.iso(held[1])
            item.segments = _segments(held[2])
        items.append(item)
    return items


def _length(row: SitacRecording) -> float | None:
    return (_aware(row.ended_at) - _aware(row.started_at)).total_seconds() if row.ended_at else None


#: what the list may be sorted on (`sort=-size` for the reverse); a recording without the value comes last
SORTS = {
    "started_at": lambda row: _aware(row.started_at),
    "server": lambda row: row.server_name.lower(),
    "mission": lambda row: (row.mission or "").lower() or None,
    "duration": _length,
    "origin": lambda row: row.origin,
    "size": lambda row: row.size_bytes or 0,
}


def _sorted(rows: list[SitacRecording], sort: str | None) -> list[SitacRecording]:
    """`rows` come newest first, and equal ones stay so."""
    value = SORTS.get((sort or "").removeprefix("-"))
    if value is None:
        return rows
    known = [row for row in rows if value(row) is not None]
    return sorted(known, key=value, reverse=sort.startswith("-")) + [row for row in rows if value(row) is None]


@router.get("", response_model=ReplayListOut)
async def list_replays(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=PAGE_SIZE_MAX),
    server: str | None = Query(None, max_length=255),
    sort: str | None = Query(None, max_length=32),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """The saved recordings the visitor may read (D10), newest first unless `sort` says otherwise; the buffers for ROLE_SITAC_BUFFER."""
    manager = can_admin_sitac_recordings(user)
    readers = can_open_replays(user) or manager
    watcher = can_watch_sitac_buffer(user)
    if not readers and not watcher:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Réservé aux membres")
    ucid = await _own_ucid(db, user)
    out = ReplayListOut(
        see_all=_sees_all(user), has_player=ucid is not None, can_watch_buffer=watcher, can_manage=manager
    )
    if readers:
        query = select(SitacRecording).order_by(SitacRecording.started_at.desc(), SitacRecording.id.desc())
        # the UCIDs are a JSON list: a month of recordings is read and sorted here, not by the database
        rows = [row for row in (await db.execute(query)).scalars().all() if _may_read(row, user, ucid)]
        out.servers = sorted({row.server_name for row in rows}, key=str.lower)
        rows = _sorted([row for row in rows if not server or row.server_name == server], sort)
        out.total = len(rows)
        out.items = [_item(row) for row in rows[skip : skip + limit]]
    if watcher:
        out.buffers = await _buffer_items(db)
    return out


# --- a saved recording ---------------------------------------------------------------------------------------------

#: what a scan of a recording found, by folder: its size and its time of change say whether it is still right (a
#: recording being written grows)
_scans: dict[str, tuple[tuple[int, float], dict]] = {}
SCANS_KEPT = 64


def _scan(folder: Path) -> dict:
    chunks = sitac_store.list_chunks(folder)
    signature = (sum(p.stat().st_size for _t, p in chunks), max((p.stat().st_mtime for _t, p in chunks), default=0.0))
    known = _scans.get(str(folder))
    if known is not None and known[0] == signature:
        return known[1]
    found = sitac_store.scan(folder)
    if len(_scans) >= SCANS_KEPT:
        _scans.pop(next(iter(_scans)))
    _scans[str(folder)] = (signature, found)
    return found


def forget_scan(folder: Path) -> None:
    """A recording deleted: its scan goes too."""
    _scans.pop(str(folder), None)


def _folder(row: SitacRecording) -> Path:
    return _recorder().recording_folder(row.folder)


@router.get("/recordings/{recording_id}", response_model=ReplayInfoOut)
async def recording_info(recording_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    row = await _readable(db, user, recording_id)
    folder = _folder(row)
    found = await asyncio.to_thread(_scan, folder)
    manifest = await asyncio.to_thread(sitac_store.read_manifest, folder) or {}
    mission = found["mission"] or {}
    radio = row.radio_status
    return ReplayInfoOut(
        kind="recording",
        id=row.id,
        server_name=row.server_name,
        key=_key(manifest),
        mission=mission.get("name") or row.mission,
        theatre=mission.get("theatre") or row.theatre,
        status=row.status,
        origin=row.origin,
        by=row.user_nickname,
        since=sitac_store.iso(found["first"]) if found["first"] is not None else None,
        until=sitac_store.iso(found["last"]) if found["last"] is not None else None,
        segments=_segments(sitac_store.flight_segments(found["first"], found["last"], found["gaps"])),
        views=list(manifest.get("views") or sitac_store.VIEWS),
        radio=radio,
        radio_note=row.radio_note,
        marks=_marks(found.get("marks") or []),
        can_mark=can_record_sitac(user) and row.ended_at is not None,
        window_s=WINDOW_MAX_S,
    )


@router.post("/recordings/{recording_id}/marks", response_model=MarkOut, status_code=status.HTTP_201_CREATED)
async def recording_mark(
    recording_id: int, data: RecordingMarkIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """Ticket 09: a mark added to a saved recording at the time shown in its player, with the visitor's name. The same
    rights and text as a mark dropped live (ticket 07, ROLE_SITAC_RECORDER); the moment must be in the recording. It
    goes at the end of the chunk that holds it (`sitac_store`: the readers of marks read every line)."""
    if not can_record_sitac(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "recorder_role_needed"})
    text = mark_text_or_refuse(data.text)
    row = await _readable(db, user, recording_id)
    if row.ended_at is None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"reason": "recording_running"})
    folder = _folder(row)
    found = await asyncio.to_thread(_scan, folder)
    first, last = found["first"], found["last"]
    if first is None or last is None or not math.isfinite(data.at) or not first <= data.at <= last:
        raise HTTPException(status_code=422, detail={"reason": "outside_recording"})
    line = {"t": round(data.at, 3), "type": "mark", "text": text, "by": user.nickname}

    def write() -> int:
        path = sitac_store.chunk_holding(sitac_store.list_chunks(folder), line["t"])
        if path is None:
            raise FileNotFoundError(folder)
        return sitac_store.append_line(path, line)

    try:
        written = await asyncio.to_thread(write)
    except OSError as exc:
        logger.exception("SITAC recording %s: could not write a mark", row.id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail={"reason": "mark_not_written"}
        ) from exc
    row.size_bytes = (row.size_bytes or 0) + written
    await db.commit()
    logger.info("SITAC recording %s: %s added a mark at %s", row.id, user.nickname, sitac_store.iso(line["t"]))
    mark = sitac_store.mark_of(line)
    return MarkOut(t=sitac_store.iso(mark["t"]), text=mark["text"], by=mark["by"])


def _key(manifest: dict) -> str | None:
    bot_name = (manifest.get("server") or {}).get("dcsbot_name")
    return f"{dcsbot_service.SERVER_KEY_PREFIX}{bot_name}" if bot_name else None


# the buffer's end read a moment ago: the transmission that runs on past it is still heard
BUFFER_RADIO_SLACK_S = 30


def _period(view: str, since: float, until: float) -> None:
    if view not in sitac_store.VIEWS:
        raise HTTPException(status_code=422, detail={"reason": "unknown_view"})
    _bounded(since, until)


def _bounded(since: float, until: float, longest: float = WINDOW_MAX_S) -> None:
    """A period of `longest` seconds at most. NaN and infinity pass FastAPI's float and fail every comparison: a window
    from `nan` would read the whole recording."""
    if not (math.isfinite(since) and math.isfinite(until)) or until <= since or until - since > longest + 1:
        raise HTTPException(status_code=422, detail={"reason": "bad_period"})


async def _window(folder: Path, view: str, since: float, until: float) -> Response:
    """A window as gzipped JSON: frames of one view are a few hundred kB for two minutes, a tenth of it compressed.
    The players' UCIDs (`presence`) never leave the backend."""

    def work() -> bytes:
        read = sitac_store.window(folder, view, since, until)
        read.pop("presence", None)
        read["lines"] = [line for line in read["lines"] if line.get("type") != "presence"]
        body = json.dumps({"since": since, "until": until, **read}, separators=(",", ":"), ensure_ascii=False)
        return gzip.compress(body.encode(), compresslevel=5)

    content = await asyncio.to_thread(work)
    return Response(
        content=content,
        media_type="application/json",
        headers={"Content-Encoding": "gzip", "Cache-Control": "private, no-store"},
    )


@router.get("/recordings/{recording_id}/window")
async def recording_window(
    recording_id: int,
    view: str = Query(...),
    since: float = Query(...),
    until: float = Query(...),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """The state of the recording at `since` for one view, and its lines up to `until` (epoch seconds)."""
    _period(view, since, until)
    row = await _readable(db, user, recording_id)
    return await _window(_folder(row), view, since, until)


def _radio_token(user: User, recording_id: int) -> str:
    payload = {
        "sub": str(user.id),
        "type": RADIO_TOKEN_TYPE,
        "rid": recording_id,
        "exp": datetime.now(UTC) + timedelta(seconds=RADIO_LINK_SECONDS),
    }
    return jwt.encode(payload, settings.JWT_SECRET.get_secret_value(), algorithm=settings.JWT_ALGORITHM)


@router.get("/recordings/{recording_id}/radio", response_model=RecordingRadioOut)
async def recording_radio(
    recording_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """D14: the recording's own radio, one track per side and part, each behind a link signed for the visitor; and who
    spoke when, to light the aircraft that speaks."""
    row = await _readable(db, user, recording_id)
    folder = _folder(row)
    manifest = await asyncio.to_thread(sitac_store.read_manifest, folder) or {}
    token = _radio_token(user, row.id)
    tracks = []
    for track in manifest.get("radio") or []:
        name = track.get("file") if isinstance(track, dict) else None
        if not isinstance(name, str) or not _radio_file(folder, name):
            continue
        tracks.append(
            RadioTrackOut(
                side=str(track.get("side")),
                since=str(track.get("since")),
                until=str(track.get("until")),
                url=f"/api/sitac-replay/recordings/{row.id}/radio-file?file={name}&token={token}",
            )
        )
    return RecordingRadioOut(tracks=tracks, transmissions=await asyncio.to_thread(_saved_transmissions, folder))


def _radio_file(folder: Path, name: str) -> Path | None:
    """A track of the folder's radio, by its name in the manifest; nothing outside `radio/`."""
    if not name.startswith(f"{sitac_store.RADIO}/") or not name.endswith(".ogg") or ".." in name or "\\" in name:
        return None
    path = folder / name
    return path if path.is_file() else None


def _saved_transmissions(folder: Path) -> list[TransmissionOut]:
    try:
        read = json.loads((folder / sitac_radio.TRANSMISSIONS).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    return _transmissions(read if isinstance(read, list) else [])


def _transmissions(read: list) -> list[TransmissionOut]:
    out = []
    for t in read:
        if not isinstance(t, dict) or not isinstance(t.get("id"), int):
            continue
        if not isinstance(t.get("started_at"), str) or not isinstance(t.get("ended_at"), str):
            continue
        out.append(
            TransmissionOut(
                id=t["id"],
                started_at=t["started_at"],
                ended_at=t["ended_at"],
                coalition=t.get("coalition") if isinstance(t.get("coalition"), int) else None,
                sender=t.get("sender") if isinstance(t.get("sender"), str) else None,
                unit=t.get("unit") if isinstance(t.get("unit"), str) else None,
                frequency_mhz=t.get("frequency_mhz") if isinstance(t.get("frequency_mhz"), (int, float)) else None,
                modulation=t.get("modulation") if isinstance(t.get("modulation"), str) else None,
                kind=t.get("kind") if isinstance(t.get("kind"), str) else None,
            )
        )
    return out


@router.get("/recordings/{recording_id}/radio-file")
async def recording_radio_file(
    recording_id: int,
    file: str = Query(..., max_length=64),
    token: str = Query(..., max_length=2048),
    db: AsyncSession = Depends(get_db),
):
    """A track of the recording's radio, through the link the player was given; the rights are checked again. The
    browser asks the parts it plays (HTTP ranges)."""
    try:
        payload = jwt.decode(token, settings.JWT_SECRET.get_secret_value(), algorithms=[settings.JWT_ALGORITHM])
    except JWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Lien expiré ou invalide") from exc
    if payload.get("type") != RADIO_TOKEN_TYPE or payload.get("rid") != recording_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Lien expiré ou invalide")
    user = await db.get(User, int(payload["sub"]))
    if user is None or user.disabled:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Lien expiré ou invalide")
    row = await _readable(db, user, recording_id)
    path = _radio_file(_folder(row), file)
    if path is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return FileResponse(path, media_type="audio/ogg", headers={"Cache-Control": "private, max-age=3600"})


# --- a buffer ------------------------------------------------------------------------------------------------------


@router.get("/buffers/{server_id}", response_model=ReplayInfoOut)
async def buffer_info(server_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """What the buffer of a server holds now; the player reads it again as the buffer goes on."""
    server = await _buffer_server(db, user, server_id)
    recorder = _recorder()
    held = await recorder.buffer(server.id)
    mission, theatre = await _buffer_mission(recorder, server.id, held)
    gateway = srs_gateway.is_enabled()
    return ReplayInfoOut(
        kind="buffer",
        id=server.id,
        server_name=server.name,
        key=f"{dcsbot_service.SERVER_KEY_PREFIX}{server.dcsbot_name}",
        mission=mission,
        theatre=theatre,
        since=sitac_store.iso(held[0]) if held else None,
        until=sitac_store.iso(held[1]) if held else None,
        segments=_segments(held[2]) if held else [],
        views=list(sitac_store.VIEWS),
        radio="gateway" if gateway else "none",
        radio_note=None if gateway else "La radio enregistrée n'est pas disponible sur ce site.",
        can_save=can_record_sitac(user) and not server.sitac_recording_off,
        can_mark=can_record_sitac(user) and not server.sitac_recording_off,
        marks=_marks(await recorder.buffer_marks(server.id, held[0])) if held else [],
        window_s=WINDOW_MAX_S,
    )


@router.get("/buffers/{server_id}/window")
async def buffer_window(
    server_id: int,
    view: str = Query(...),
    since: float = Query(...),
    until: float = Query(...),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    _period(view, since, until)
    server = await _buffer_server(db, user, server_id)
    return await _window(_recorder().buffer_folder(server.id), view, since, until)


#: server id -> transmission id -> until when it may be listened to: only what the gateway listed for that server's
#: buffer is served, never any transmission of the gateway by its number
_heard: dict[int, dict[int, float]] = {}


def _remember(server_id: int, ids: list[int]) -> None:
    now = time.monotonic()
    known = {i: until for i, until in _heard.get(server_id, {}).items() if until > now}
    for i in ids:
        known[i] = now + HEARD_SECONDS
    _heard[server_id] = known


def _flights_between(
    segments: list[tuple[float, float]], since: float, until: float
) -> list[tuple[datetime, datetime]]:
    """The stretches of flight of a buffer inside a period, the last one of the buffer longer by the slack."""
    ends = [end for _start, end in segments[:-1]] + [end + BUFFER_RADIO_SLACK_S for _start, end in segments[-1:]]
    cut = [(max(start, since), min(end, until)) for (start, _end), end in zip(segments, ends, strict=True)]
    return [(datetime.fromtimestamp(a, UTC), datetime.fromtimestamp(b, UTC)) for a, b in cut if b > a]


def _coalitions(side: str) -> tuple[int, ...]:
    return next((c for name, _label, c in SIDES if name == side), ())


@router.get("/buffers/{server_id}/radio", response_model=BufferRadioOut)
async def buffer_radio(
    server_id: int,
    since: float = Query(...),
    until: float = Query(...),
    side: str = Query("blue", pattern="^(blue|red)$"),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """D14a: who spoke on the server between `since` and `until` (epoch seconds), on one side's radios (the neutral
    ones with both, as in the Tacview download), straight from the SRS gateway. Only within what the buffer holds:
    ROLE_SITAC_BUFFER is the right to the last two hours, not to the 30 days of radio the gateway keeps (D8). The whole
    buffer may be asked at once (ticket 11: the radio on the time bar), whatever its length: it holds two hours of flight,
    and its pauses (nobody on the server) can spread it over days. Only its flights are read, the pauses left out: what
    was said meanwhile is not in the buffer, and the gateway refuses a period over 24 h."""
    _bounded(since, until, math.inf)
    server = await _buffer_server(db, user, server_id)
    if not srs_gateway.is_enabled():
        return BufferRadioOut(note="La radio enregistrée n'est pas disponible sur ce site.")
    held = await get_recorder().buffer(server.id)
    if held is None:
        return BufferRadioOut()
    during = _flights_between(held[2], since, until)
    if not during:
        return BufferRadioOut()
    port = await sitac_radio.srs_port(server.dcsbot_name)
    if isinstance(port, str):
        return BufferRadioOut(note=port)
    try:
        read = await sitac_radio.transmissions_during(port, during)
    except srs_gateway.RecordingError as exc:
        return BufferRadioOut(note=exc.reason)
    if read is None:
        return BufferRadioOut(note="La radio de ce serveur n'est pas enregistrée.")
    coalitions = _coalitions(side)
    found = _transmissions([t for t in read if t.get("coalition") in coalitions])
    _remember(server.id, [t.id for t in found])
    return BufferRadioOut(transmissions=found)


@router.get("/buffers/{server_id}/radio/{transmission_id}")
async def buffer_radio_audio(
    server_id: int, transmission_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """One transmission of a buffer, as the gateway stored it (Ogg Opus, a few seconds): only one listed for it."""
    server = await _buffer_server(db, user, server_id)
    if _heard.get(server.id, {}).get(transmission_id, 0.0) <= time.monotonic():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail={"reason": "unknown_transmission"})
    try:
        audio = await srs_gateway.open_audio(transmission_id)
    except srs_gateway.RecordingError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail={"reason": exc.reason}) from exc
    if audio is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail={"reason": "unknown_transmission"})
    return StreamingResponse(
        audio.body(),
        media_type="audio/ogg",
        headers={"Cache-Control": "private, max-age=3600"},
        background=BackgroundTask(audio.aclose),
    )


def _aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)

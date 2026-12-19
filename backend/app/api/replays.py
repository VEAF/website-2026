"""Tacview replays: the recordings of the VEAF servers (DCSServerBot 3.0.5.7, /api/v1/replays), relayed.

Two levels, enforced here on every route (the page only hides what is refused anyway):

* a member (status 2-8) sees ONLY their own flights: the recordings where an aircraft resolved to the UCID of their
  linked DCS player, only their own aircraft in a recording, and only their own flight to download — never the whole
  file. Matching is the bot's `player_ucid`, exact: never a pilot name. Without a linked player, nothing.
* ROLE_REPLAYS_ALL (tied to a Discord role by the admin) and ROLE_ADMIN see everything: every recording and aircraft,
  the whole file, and the pilot search. A holder of that role may open the page without being a member.

The download: the browser cannot send the JWT on a plain link, so the page first asks for a link signed for this
recording (and flight) only, valid DOWNLOAD_LINK_SECONDS. Following it checks the rights again, then streams the file
from the bot through the site, never held in memory.

When the SRS gateway recorded the radio of that period, the download is a zip: the `.acmi`, then one radio track per
side, mixed by the gateway (services/replay_radio.py). The radio of a flight covers the period of that flight, every
side: the rights are those of the file it goes with.
"""

import logging
import math
from datetime import UTC, date, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from jose import JWTError, jwt
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.background import BackgroundTask

from app.auth.dependencies import get_current_user
from app.auth.permissions import can_open_replays, can_see_all_replays
from app.config import settings
from app.database import get_db
from app.models.dcs import Player
from app.models.user import User
from app.schemas.replays import (
    ReplayAircraftOut,
    ReplayContextOut,
    ReplayDetailOut,
    ReplayDownloadLinkOut,
    ReplayListOut,
    ReplayPilotOut,
    ReplayRadioOut,
    ReplayRadioTrackOut,
    ReplayRecordingOut,
)
from app.services import dcsbot as dcsbot_service
from app.services import replay_radio, srs_gateway
from app.services.dcsbot import ReplayBotError

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/replays", tags=["replays"])

PAGE_SIZE_MAX = 100
DOWNLOAD_LINK_SECONDS = 60
DOWNLOAD_TOKEN_TYPE = "replay_download"
NOT_FOUND = "Enregistrement introuvable"


def require_replays(user: User = Depends(get_current_user)) -> User:
    """Members, ROLE_REPLAYS_ALL and admins; anyone else gets 403, an anonymous visitor the 401 of the login."""
    if not can_open_replays(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Réservé aux membres")
    return user


def _http_error(exc: ReplayBotError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.message)


async def _own_ucid(db: AsyncSession, user: User) -> str | None:
    """The UCID of the visitor's linked DCS player, or None."""
    if user.player_id is None:
        return None
    player = await db.get(Player, user.player_id)
    return player.ucid if player is not None and player.ucid else None


def _ended_at(row: dict) -> str | None:
    """The end of a recording: the file's last write (`mtime`, epoch seconds), as naive ISO in UTC like `recorded_at`.
    `duration` is Tacview's flight time without the pauses, so start + duration says nothing of when the run ended."""
    mtime = row.get("mtime")
    if not isinstance(mtime, int | float) or isinstance(mtime, bool) or not math.isfinite(mtime) or mtime <= 0:
        return None
    return datetime.fromtimestamp(mtime, UTC).replace(tzinfo=None).isoformat(timespec="seconds")


def _recording(row: dict) -> ReplayRecordingOut:
    return ReplayRecordingOut(
        id=row["id"],
        server_name=row.get("server_name"),
        title=row.get("title"),
        size=row.get("size") or 0,
        duration=row.get("duration") or 0,
        recorded_at=row.get("recording_time") or row.get("reference_time"),
        ended_at=_ended_at(row),
        aircraft=row.get("aircraft") or 0,
    )


def _aircraft(row: dict, ucid: str | None) -> ReplayAircraftOut:
    fields = {k: v for k, v in row.items() if k in ReplayAircraftOut.model_fields and k != "mine" and v is not None}
    return ReplayAircraftOut(**fields, mine=ucid is not None and row.get("player_ucid") == ucid)


async def _detail(recording_id: int) -> tuple[dict, list[dict]]:
    """The bot's recording row and its aircraft rows. Raises HTTPException."""
    try:
        data = await dcsbot_service.get_replay(recording_id)
    except ReplayBotError as exc:
        raise _http_error(exc) from exc
    recording = data.get("recording")
    if not isinstance(recording, dict) or not isinstance(recording.get("id"), int):
        raise HTTPException(status_code=503, detail="bot_error")
    aircraft = [a for a in data.get("aircraft") or [] if isinstance(a, dict) and isinstance(a.get("object_id"), int)]
    return recording, aircraft


@router.get("/context", response_model=ReplayContextOut)
async def replay_context(user: User = Depends(require_replays), db: AsyncSession = Depends(get_db)):
    """The servers to filter on, whether the visitor has a linked DCS player, and whether they see everything."""
    servers = await dcsbot_service.get_servers() or []
    names = sorted({s["name"] for s in servers if isinstance(s, dict) and isinstance(s.get("name"), str)})
    return ReplayContextOut(
        servers=names, has_player=await _own_ucid(db, user) is not None, can_see_all=can_see_all_replays(user)
    )


@router.get("", response_model=ReplayListOut)
async def list_replays(
    pilot: str | None = None,
    server_name: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    mine: bool = False,
    show_empty: bool = False,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=PAGE_SIZE_MAX)] = 25,
    user: User = Depends(require_replays),
    db: AsyncSession = Depends(get_db),
):
    """One page of the recordings, newest first. A member gets only those they flew in; `mine` asks the same of
    ROLE_REPLAYS_ALL. `pilot` (a name) is for ROLE_REPLAYS_ALL only.

    The recordings nobody flew in (a mission restart leaves one every morning) are left out by the bot, paging and
    total included; `show_empty` brings them back for ROLE_REPLAYS_ALL only (a member has no flight in them).
    """
    see_all = can_see_all_replays(user)
    if pilot and not see_all:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Filtre par pilote non autorisé")
    ucid = None
    if mine or not see_all:
        ucid = await _own_ucid(db, user)
        if ucid is None:
            return ReplayListOut(rows=[], total=0, offset=offset, limit=limit)
        pilot = None
    try:
        data = await dcsbot_service.get_replays(
            ucid=ucid,
            pilot=pilot.strip() if pilot else None,
            server_name=server_name,
            date_from=date_from.isoformat() if date_from else None,
            date_to=date_to.isoformat() if date_to else None,
            offset=offset,
            limit=limit,
            hide_empty=not (show_empty and see_all),
        )
    except ReplayBotError as exc:
        raise _http_error(exc) from exc
    rows = [_recording(r) for r in data.get("rows") or [] if isinstance(r, dict) and isinstance(r.get("id"), int)]
    return ReplayListOut(
        rows=rows,
        total=data.get("total") or 0,
        offset=data.get("offset") or 0,
        limit=data.get("limit") or limit,
        indexed=data.get("indexed", True) is not False,
    )


@router.get("/pilots", response_model=list[ReplayPilotOut])
async def search_pilots(
    query: Annotated[str, Query(min_length=2, max_length=64)], user: User = Depends(require_replays)
):
    """The pilot names the recordings carry that contain *query*, most flown first (ROLE_REPLAYS_ALL only)."""
    if not can_see_all_replays(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Recherche de pilote non autorisée")
    try:
        data = await dcsbot_service.get_replay_pilots(query.strip())
    except ReplayBotError as exc:
        raise _http_error(exc) from exc
    return [
        ReplayPilotOut(name=p["name"], hits=p.get("hits") or 0)
        for p in data.get("pilots") or []
        if isinstance(p, dict) and isinstance(p.get("name"), str)
    ]


@router.get("/{recording_id}", response_model=ReplayDetailOut)
async def get_replay(recording_id: int, user: User = Depends(require_replays), db: AsyncSession = Depends(get_db)):
    """One recording and its aircraft; a member gets only their own aircraft, and a 404 for a recording they did not
    fly in."""
    recording, aircraft = await _detail(recording_id)
    ucid = await _own_ucid(db, user)
    rows = [_aircraft(a, ucid) for a in aircraft]
    if not can_see_all_replays(user):
        rows = [a for a in rows if a.mine]
        if not rows:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return ReplayDetailOut(recording=_recording(recording), aircraft=rows)


async def _authorize_download(db: AsyncSession, user: User, recording_id: int, flight: int | None) -> None:
    """Raise unless *user* may download this recording (flight None) or this flight of it.

    ROLE_REPLAYS_ALL may take anything. A member may take only one of their own flights: the whole file holds
    everyone, and a flight id is checked against the recording's aircraft and their `player_ucid`.
    """
    if can_see_all_replays(user):
        return
    if flight is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Seul ton vol peut être téléchargé")
    ucid = await _own_ucid(db, user)
    _, aircraft = await _detail(recording_id)
    if ucid is None or not any(a["object_id"] == flight and a.get("player_ucid") == ucid for a in aircraft):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Ce vol n'est pas le tien")


async def _radio_plan(user: User, recording_id: int, flight: int | None) -> replay_radio.RadioPlan:
    """The radio a download of this recording (or flight) carries. Raises HTTPException only when the bot cannot give
    the recording."""
    if not srs_gateway.is_enabled():  # not one more bot read for a radio the site does not offer
        return replay_radio.RadioPlan(reason=replay_radio.NO_GATEWAY)
    recording, aircraft = await _detail(recording_id)
    row = None
    if flight is not None:
        row = next((a for a in aircraft if a["object_id"] == flight), None)
        if row is None:
            return replay_radio.RadioPlan(reason="Ce vol n'est pas dans l'enregistrement.")
    return await replay_radio.plan(user, recording, row)


@router.get("/{recording_id}/radio", response_model=ReplayRadioOut)
async def replay_radio_of(
    recording_id: int,
    flight: int | None = None,
    user: User = Depends(require_replays),
    db: AsyncSession = Depends(get_db),
):
    """Whether the download of this recording (or flight) carries the recorded radio, and if not, why. Same rights as
    the download."""
    await _authorize_download(db, user, recording_id, flight)
    radio = await _radio_plan(user, recording_id, flight)
    return ReplayRadioOut(
        tracks=[ReplayRadioTrackOut(side=t.side, transmissions=t.transmissions) for t in radio.tracks],
        reason=radio.reason,
    )


def _download_token(user: User, recording_id: int, flight: int | None) -> str:
    payload = {
        "sub": str(user.id),
        "type": DOWNLOAD_TOKEN_TYPE,
        "rid": recording_id,
        "flight": flight,
        "exp": datetime.now(UTC) + timedelta(seconds=DOWNLOAD_LINK_SECONDS),
    }
    return jwt.encode(payload, settings.JWT_SECRET.get_secret_value(), algorithm=settings.JWT_ALGORITHM)


@router.post("/{recording_id}/download-link", response_model=ReplayDownloadLinkOut)
async def download_link(
    recording_id: int,
    flight: int | None = None,
    user: User = Depends(require_replays),
    db: AsyncSession = Depends(get_db),
):
    """A link to download the recording (or one flight of it) as a plain file, valid DOWNLOAD_LINK_SECONDS."""
    await _authorize_download(db, user, recording_id, flight)
    token = _download_token(user, recording_id, flight)
    return ReplayDownloadLinkOut(url=f"/api/replays/{recording_id}/download?token={token}")


@router.get("/{recording_id}/download")
async def download_replay(recording_id: int, token: str, db: AsyncSession = Depends(get_db)):
    """The recording's file, or one flight of it, streamed from the bot; needs a link from /download-link."""
    try:
        payload = jwt.decode(token, settings.JWT_SECRET.get_secret_value(), algorithms=[settings.JWT_ALGORITHM])
    except JWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Lien expiré ou invalide") from exc
    if payload.get("type") != DOWNLOAD_TOKEN_TYPE or payload.get("rid") != recording_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Lien expiré ou invalide")
    user = await db.get(User, int(payload["sub"]))
    if user is None or user.disabled or not can_open_replays(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Réservé aux membres")
    flight = payload.get("flight") if isinstance(payload.get("flight"), int) else None
    # the rights again, when the file is asked for and not only when the link was made
    await _authorize_download(db, user, recording_id, flight)
    try:
        radio = await _radio_plan(user, recording_id, flight)
    except HTTPException:
        # the bot could not give the recording's details: the file goes as before, its own read says what is wrong
        radio = replay_radio.RadioPlan(reason="Le bot ne donne pas les détails de cet enregistrement.")
    try:
        download = await dcsbot_service.open_replay_download(recording_id, flight)
    except ReplayBotError as exc:
        raise _http_error(exc) from exc
    fallback = f"replay-{recording_id}{f'-{flight}' if flight is not None else ''}.acmi"
    if radio.tracks:
        acmi = replay_radio.acmi_name(download.content_disposition, fallback)
        headers = {"Content-Disposition": f'attachment; filename="{replay_radio.zip_name(acmi)}"'}
        # no Content-Length: the zip is made as it goes; the generator closes the bot connection itself
        return StreamingResponse(
            replay_radio.zip_body(download, acmi, radio), media_type="application/zip", headers=headers
        )
    headers = {"Content-Disposition": download.content_disposition or f'attachment; filename="{fallback}"'}
    if download.content_length:
        headers["Content-Length"] = download.content_length
    # the background task also closes the bot connection when the visitor stops the download half-way
    return StreamingResponse(
        download.body(), media_type=download.media_type, headers=headers, background=BackgroundTask(download.aclose)
    )

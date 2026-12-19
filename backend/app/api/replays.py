"""Tacview replays: the recordings of the VEAF servers, for the members (status 2-8).

The bot (DCSServerBot 3.0.5.7) indexes the Tacview files and serves them under /api/v1/replays; this module relays
those reads and the download. The bot's own page lets anyone download, so the site is the members' way in.

« Mes vols »: the bot filters the list by pilot NAME only (a contains match), not by UCID, and its aircraft rows carry
no UCID. The visitor's pilot names come from their linked DCS player: the name the bot knows for that UCID, then the
player's nickname on the site. A flight is « mine » when its pilot is one of those names, case aside.

The download: the browser cannot send the JWT on a plain link, so the page first asks for a link signed for this
recording (and flight) only, valid DOWNLOAD_LINK_SECONDS, and the browser then downloads it as any file, streamed
from the bot through the site, never held in memory.
"""

import logging
from datetime import UTC, date, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask
from jose import JWTError, jwt
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.dependencies import get_current_user
from app.config import settings
from app.database import get_db
from app.models.user import User
from app.schemas.replays import (
    ReplayAircraftOut,
    ReplayContextOut,
    ReplayDetailOut,
    ReplayDownloadLinkOut,
    ReplayListOut,
    ReplayPilotOut,
    ReplayRecordingOut,
)
from app.services import dcsbot as dcsbot_service
from app.services.dcsbot import ReplayBotError

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/replays", tags=["replays"])

PAGE_SIZE_MAX = 100
DOWNLOAD_LINK_SECONDS = 60
DOWNLOAD_TOKEN_TYPE = "replay_download"


def require_member(user: User = Depends(get_current_user)) -> User:
    """Members only (status 2-8): a cadet or a guest is refused, an anonymous visitor gets the 401 of the login."""
    if not user.is_member:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Réservé aux membres")
    return user


def _http_error(exc: ReplayBotError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.message)


async def _pilot_names(db: AsyncSession, user: User) -> tuple[bool, list[str]]:
    """Whether the visitor has a linked DCS player, and the names they fly under, the bot's own first."""
    loaded = (await db.execute(select(User).where(User.id == user.id).options(selectinload(User.player)))).scalar_one()
    player = loaded.player
    if player is None:
        return False, []
    names: list[str] = []
    profile = await dcsbot_service.get_stats_pilot(player.ucid)
    if isinstance(profile, dict) and profile.get("found") and isinstance(profile.get("name"), str):
        names.append(profile["name"])
    if player.nickname:
        names.append(player.nickname)
    seen: set[str] = set()
    unique = []
    for name in (n.strip() for n in names):
        if name and name.lower() not in seen:
            seen.add(name.lower())
            unique.append(name)
    return True, unique


def _recording(row: dict) -> ReplayRecordingOut:
    return ReplayRecordingOut(
        id=row["id"],
        server_name=row.get("server_name"),
        title=row.get("title"),
        size=row.get("size") or 0,
        duration=row.get("duration") or 0,
        recorded_at=row.get("recording_time") or row.get("reference_time"),
        aircraft=row.get("aircraft") or 0,
    )


def _aircraft(row: dict, names: set[str]) -> ReplayAircraftOut:
    fields = {k: v for k, v in row.items() if k in ReplayAircraftOut.model_fields and k != "mine" and v is not None}
    pilot = row.get("pilot")
    return ReplayAircraftOut(**fields, mine=isinstance(pilot, str) and pilot.strip().lower() in names)


@router.get("/context", response_model=ReplayContextOut)
async def replay_context(user: User = Depends(require_member), db: AsyncSession = Depends(get_db)):
    """The servers to filter on and the visitor's pilot name, for « Mes vols »."""
    servers = await dcsbot_service.get_servers() or []
    names = sorted({s["name"] for s in servers if isinstance(s, dict) and isinstance(s.get("name"), str)})
    has_player, pilot_names = await _pilot_names(db, user)
    return ReplayContextOut(servers=names, has_player=has_player, pilot_name=pilot_names[0] if pilot_names else None)


@router.get("", response_model=ReplayListOut)
async def list_replays(
    pilot: str | None = None,
    server_name: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    mine: bool = False,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int, Query(ge=1, le=PAGE_SIZE_MAX)] = 25,
    user: User = Depends(require_member),
    db: AsyncSession = Depends(get_db),
):
    """One page of the recordings, newest first. `mine` searches the visitor's own pilot name instead of `pilot`."""
    if mine:
        _, names = await _pilot_names(db, user)
        if not names:
            return ReplayListOut(rows=[], total=0, offset=offset, limit=limit)
        pilot = names[0]
    try:
        data = await dcsbot_service.get_replays(
            pilot=pilot.strip() if pilot else None,
            server_name=server_name,
            date_from=date_from.isoformat() if date_from else None,
            date_to=date_to.isoformat() if date_to else None,
            offset=offset,
            limit=limit,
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
async def search_pilots(query: Annotated[str, Query(min_length=2, max_length=64)], _: User = Depends(require_member)):
    """The pilot names the recordings carry that contain *query*, most flown first."""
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
async def get_replay(recording_id: int, user: User = Depends(require_member), db: AsyncSession = Depends(get_db)):
    """One recording and its aircraft; `mine` marks the visitor's own flights."""
    try:
        data = await dcsbot_service.get_replay(recording_id)
    except ReplayBotError as exc:
        raise _http_error(exc) from exc
    recording = data.get("recording")
    if not isinstance(recording, dict) or not isinstance(recording.get("id"), int):
        raise HTTPException(status_code=503, detail="bot_error")
    _, own = await _pilot_names(db, user)
    names = {n.lower() for n in own}
    aircraft = [
        _aircraft(a, names)
        for a in data.get("aircraft") or []
        if isinstance(a, dict) and isinstance(a.get("object_id"), int)
    ]
    return ReplayDetailOut(recording=_recording(recording), aircraft=aircraft)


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
async def download_link(recording_id: int, flight: int | None = None, user: User = Depends(require_member)):
    """A link to download the recording (or one flight of it) as a plain file, valid DOWNLOAD_LINK_SECONDS."""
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
    # still a member when the file is asked for, not only when the link was made
    if user is None or user.disabled or not user.is_member:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Réservé aux membres")
    flight = payload.get("flight")
    try:
        download = await dcsbot_service.open_replay_download(recording_id, flight if isinstance(flight, int) else None)
    except ReplayBotError as exc:
        raise _http_error(exc) from exc
    headers = {}
    fallback = f"replay-{recording_id}{f'-{flight}' if flight is not None else ''}.acmi"
    headers["Content-Disposition"] = download.content_disposition or f'attachment; filename="{fallback}"'
    if download.content_length:
        headers["Content-Length"] = download.content_length
    # the background task also closes the bot connection when the visitor stops the download half-way
    return StreamingResponse(
        download.body(), media_type=download.media_type, headers=headers, background=BackgroundTask(download.aclose)
    )

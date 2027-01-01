"""A mission (.miz) sent from the site to a DCS server, through the bot.

A mission's scripts may run code on the server's machine: only ROLE_MISSION_UPLOAD (the Discord role « DCS Mission »,
mapped by the admin) and ROLE_ADMIN come in, the Discord roles are read again before each upload, and every upload is
written down (`MissionUpload`). Only the servers ticked in Administration > Serveurs take one, in a folder that is
already there, and a mission of the same name is replaced only when asked. Nothing is loaded: the mission joins the
server's folder, and `/mission load` on Discord starts it.
"""

import asyncio
import hashlib
import logging
import re
import tempfile
import zipfile
from datetime import datetime
from typing import BinaryIO

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.auth.permissions import ROLE_MISSION_UPLOAD, can_upload_missions
from app.config import settings
from app.database import get_db
from app.models.dcs import MissionUpload, Server
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from app.services import discord_roles
from app.services.dcsbot import MissionBotError
from app.services.discord_role_sync import sync_user_roles
from app.services.discord_roles import DiscordUnavailableError

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/mission-upload", tags=["mission-upload"])

RECENT = 10
# A file name Windows takes as it is: no path, no drive, none of its reserved characters
FILENAME = re.compile(r'[^<>:"/\\|?*\x00-\x1f]{1,150}\.miz', re.IGNORECASE)


class UploadServerOut(BaseModel):
    id: int
    name: str


class UploadOut(BaseModel):
    at: datetime
    server_name: str
    user_nickname: str
    path: str
    size_bytes: int
    confirmed: bool

    model_config = {"from_attributes": True}


class UploadPageOut(BaseModel):
    servers: list[UploadServerOut]
    max_mb: int
    recent: list[UploadOut]


class ServerMissionsOut(BaseModel):
    # "" is the missions directory itself
    folders: list[str]
    missions: list[str]


class UploadedOut(BaseModel):
    path: str


def _refused(status_code: int, reason: str, message: str) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"reason": reason, "message": message})


def _require_uploader(user: User = Depends(get_current_user)) -> User:
    if not can_upload_missions(user):
        raise _refused(status.HTTP_403_FORBIDDEN, "mission_role_needed", "Il faut le rôle Discord « DCS Mission ».")
    return user


async def _check_discord_again(db: AsyncSession, user: User) -> None:
    """Read the user's Discord roles now, past the cache. Refused when the right is Discord's and Discord is silent."""
    if user.is_admin or not user.discord_id:
        return
    mapped = await db.execute(select(DiscordRoleMapping.id).where(DiscordRoleMapping.role == ROLE_MISSION_UPLOAD))
    if mapped.first() is None and ROLE_MISSION_UPLOAD not in user.discord_synced_roles.split(","):
        return  # given by hand: Discord has no say
    discord_roles.forget_member(user.discord_id)
    try:
        await discord_roles.get_member_role_ids(user.discord_id)
    except DiscordUnavailableError as exc:
        logger.warning("Mission upload refused to user %s, Discord cannot be asked: %s", user.id, exc)
        raise _refused(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "discord_unavailable",
            "Discord ne répond pas : impossible de vérifier ton rôle. Réessaie dans quelques minutes.",
        ) from exc
    if await sync_user_roles(db, user):
        await db.commit()
        await db.refresh(user)
    _require_uploader(user)


async def _server(db: AsyncSession, server_id: int) -> tuple[Server, str]:
    """The server and its name for the bot, when it takes missions."""
    server = await db.get(Server, server_id)
    if server is None or not server.mission_upload or not server.dcsbot_name:
        raise _refused(status.HTTP_404_NOT_FOUND, "unknown_server", "Ce serveur ne reçoit pas de missions.")
    return server, server.dcsbot_name


def _bot_failure(exc: MissionBotError) -> HTTPException:
    if exc.reason == "file_exists":
        return _refused(status.HTTP_409_CONFLICT, "file_exists", "Une mission du même nom existe déjà.")
    if exc.reason == "bot_unreachable":
        message = "Le bot des serveurs ne répond pas. Réessaie dans quelques minutes."
    elif exc.reason == "bot_too_old":
        message = "Le bot des serveurs doit être mis à jour pour recevoir des missions."
    else:
        message = f"Le bot a refusé : {exc.message}" if exc.message else "Le bot a refusé la mission."
    return _refused(status.HTTP_502_BAD_GATEWAY, exc.reason, message)


@router.get("", response_model=UploadPageOut)
async def upload_page(user: User = Depends(_require_uploader), db: AsyncSession = Depends(get_db)):
    """The servers that take missions, and the last missions sent."""
    servers = await db.execute(
        select(Server).where(Server.mission_upload, Server.dcsbot_name.is_not(None)).order_by(Server.name)
    )
    recent = await db.execute(select(MissionUpload).order_by(MissionUpload.id.desc()).limit(RECENT))
    return UploadPageOut(
        servers=[UploadServerOut(id=s.id, name=s.name) for s in servers.scalars()],
        max_mb=settings.MISSION_UPLOAD_MAX_MB,
        recent=[UploadOut.model_validate(u) for u in recent.scalars()],
    )


@router.get("/servers/{server_id}", response_model=ServerMissionsOut)
async def server_missions(server_id: int, user: User = Depends(_require_uploader), db: AsyncSession = Depends(get_db)):
    """The folders of a server and the missions already there."""
    _, bot_name = await _server(db, server_id)
    try:
        folders, missions = await dcsbot_service.get_missions(bot_name)
    except MissionBotError as exc:
        raise _bot_failure(exc) from exc
    return ServerMissionsOut(folders=["", *folders], missions=missions)


@router.post("/servers/{server_id}", response_model=UploadedOut, status_code=status.HTTP_201_CREATED)
async def upload(
    server_id: int,
    request: Request,
    filename: str = Query(max_length=154),
    folder: str = Query("", max_length=255),
    overwrite: bool = Query(False),
    user: User = Depends(_require_uploader),
    db: AsyncSession = Depends(get_db),
):
    """The body is the .miz itself. A right just taken away on Discord is gone here too."""
    await _check_discord_again(db, user)
    if not FILENAME.fullmatch(filename):
        raise _refused(422, "bad_filename", "Le nom du fichier doit finir par .miz, sans caractère spécial.")
    server, bot_name = await _server(db, server_id)
    limit = settings.MISSION_UPLOAD_MAX_MB * 1024 * 1024
    announced = request.headers.get("content-length")
    if announced and announced.isdigit() and int(announced) > limit:
        raise _too_large()
    path = f"{folder}/{filename}" if folder else filename
    row = MissionUpload(
        server_id=server.id, server_name=server.name, user_id=user.id, user_nickname=user.nickname, path=path
    )
    # the file may take minutes to come: no database connection is kept meanwhile
    await db.commit()
    with tempfile.TemporaryFile() as file:
        digest = hashlib.sha256()
        size = 0
        async for block in request.stream():
            size += len(block)
            if size > limit:
                raise _too_large()
            digest.update(block)
            await asyncio.to_thread(file.write, block)
        if not await asyncio.to_thread(_is_mission, file):
            raise _refused(422, "not_a_mission", "Ce fichier n'est pas une mission DCS : il est vide ou abîmé.")
        file.seek(0)
        try:
            folders, _ = await dcsbot_service.get_missions(bot_name)
            if folder and folder not in folders:
                raise _refused(422, "unknown_folder", "Ce dossier n'existe pas sur le serveur.")
        except MissionBotError as exc:
            raise _bot_failure(exc) from exc
        row.size_bytes, row.sha256 = size, digest.hexdigest()
        db.add(row)
        await db.commit()
        try:
            await dcsbot_service.upload_mission(bot_name, folder, filename, file, overwrite=overwrite)
        except MissionBotError as exc:
            if exc.status_code >= 500:  # no answer, or none from the bot itself: the mission may be there
                raise _refused(
                    status.HTTP_502_BAD_GATEWAY,
                    "not_confirmed",
                    "Le bot n'a pas confirmé le dépôt. Regarde si la mission est sur le serveur avant de recommencer.",
                ) from exc
            await db.delete(row)
            await db.commit()
            raise _bot_failure(exc) from exc
    row.confirmed = True
    await db.commit()
    logger.info("Mission %r (%s bytes) sent to server %s by user %s", path, size, server_id, user.id)
    return UploadedOut(path=path)


def _too_large() -> HTTPException:
    return _refused(
        status.HTTP_413_CONTENT_TOO_LARGE,
        "too_large",
        f"La mission dépasse {settings.MISSION_UPLOAD_MAX_MB} Mo, la taille que le bot accepte.",
    )


def _is_mission(file: BinaryIO) -> bool:
    """A .miz is a zip that holds a `mission` file."""
    try:
        with zipfile.ZipFile(file) as archive:
            return "mission" in archive.namelist()
    except (zipfile.BadZipFile, ValueError, OSError):
        return False

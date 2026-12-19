"""The SITAC's recordings managed (VMCT FEAT-SITAC-FLIGHT-RECORDING 04), all for ROLE_SITAC_RECORDINGS_ADMIN (or an
admin), D8: export a recording as one zip of its folder (D13), import such a zip (D18), delete a recording, keep one past
the retention (D15).

The export is a link signed for one recording and a few minutes: the browser downloads it straight to the disk, and
the zip is written as it is sent (`services/sitac_archive.py`). The import reads the request's body as it comes, to a
file of its own under the recordings' folder, stops past SITAC_RECORDING_IMPORT_MAX_MB, then checks the zip whole
before the recording joins the list. Opening a file from one's PC (D19) is the page's alone: nothing comes here.
"""

import asyncio
import logging
import os
import re
import shutil
import time
import unicodedata
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from jose import JWTError, jwt
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.sitac_replay import NOT_FOUND, forget_scan
from app.auth.dependencies import get_current_user
from app.auth.permissions import can_admin_sitac_recordings
from app.config import settings
from app.database import get_db
from app.models.dcs import Server
from app.models.sitac_recording import SitacRecording, SitacRecordingLog
from app.models.user import User
from app.services import sitac_archive, sitac_store
from app.services.sitac_recorder import Recorder, get_recorder

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/sitac-replay/recordings", tags=["sitac-replay"])

EXPORT_TOKEN_TYPE = "sitac_export"
#: the link is used at once by the browser that asked it
EXPORT_LINK_SECONDS = 300
#: where an import is received and checked, under SITAC_RECORDINGS_DIR: the same disk as the recordings, so that the
#: checked folder moves into place in one rename
IMPORTS = "imports"
#: an import left there by a restart is deleted by the retention's job after this long
IMPORT_STALE_SECONDS = 3600

_import_lock = asyncio.Lock()


class KeepIn(BaseModel):
    keep: bool


class ExportLinkOut(BaseModel):
    url: str


class ImportedOut(BaseModel):
    id: int


def _require_admin_role(user: User) -> User:
    if not can_admin_sitac_recordings(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "recordings_admin_role_needed"})
    return user


def _recorder() -> Recorder:
    recorder = get_recorder()
    if recorder is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail={"reason": "recording_unavailable"})
    return recorder


async def _row(db: AsyncSession, recording_id: int) -> SitacRecording:
    row = await db.get(SitacRecording, recording_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return row


def _log(db: AsyncSession, user: User, row: SitacRecording, action: str, detail: str | None = None) -> None:
    db.add(
        SitacRecordingLog(
            server_id=row.server_id, user_id=user.id, user_nickname=user.nickname, action=action, detail=detail
        )
    )


def _label(row: SitacRecording) -> str:
    return f"#{row.id} {row.server_name} {sitac_store.iso(_aware(row.started_at))}"[:255]


# --- export --------------------------------------------------------------------------------------------------------


@router.post("/{recording_id}/export-link", response_model=ExportLinkOut)
async def export_link(recording_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """A link that downloads the recording's zip, signed for the visitor and this recording, for a few minutes."""
    _require_admin_role(user)
    row = await _row(db, recording_id)
    if row.status != "saved":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"reason": "recording_in_progress"})
    payload = {
        "sub": str(user.id),
        "type": EXPORT_TOKEN_TYPE,
        "rid": row.id,
        "exp": datetime.now(UTC) + timedelta(seconds=EXPORT_LINK_SECONDS),
    }
    token = jwt.encode(payload, settings.JWT_SECRET.get_secret_value(), algorithm=settings.JWT_ALGORITHM)
    return ExportLinkOut(url=f"/api/sitac-replay/recordings/{row.id}/export?token={token}")


def export_filename(row: SitacRecording) -> str:
    """`sitac-<server>-<start, UTC>.zip`, ASCII only: the name the browser gives the file."""
    ascii_name = unicodedata.normalize("NFKD", row.server_name).encode("ascii", "ignore").decode()
    server = re.sub(r"[^A-Za-z0-9]+", "-", ascii_name).strip("-").lower() or "serveur"
    return f"sitac-{server[:40]}-{_aware(row.started_at).strftime('%Y%m%d-%H%M')}.zip"


@router.get("/{recording_id}/export")
async def export(recording_id: int, token: str = Query(..., max_length=2048), db: AsyncSession = Depends(get_db)):
    """The recording's folder as one zip, written as it is sent; the rights are checked again."""
    try:
        payload = jwt.decode(token, settings.JWT_SECRET.get_secret_value(), algorithms=[settings.JWT_ALGORITHM])
    except JWTError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Lien expiré ou invalide") from exc
    if payload.get("type") != EXPORT_TOKEN_TYPE or payload.get("rid") != recording_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Lien expiré ou invalide")
    user = await db.get(User, int(payload["sub"]))
    if user is None or user.disabled:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Lien expiré ou invalide")
    _require_admin_role(user)
    row = await _row(db, recording_id)
    if row.status != "saved":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"reason": "recording_in_progress"})
    folder = _recorder().recording_folder(row.folder)
    if not (folder / sitac_store.MANIFEST).is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    logger.info("SITAC recording %s exported by %s", row.id, user.nickname)
    return StreamingResponse(
        sitac_archive.iter_zip(folder),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{export_filename(row)}"',
            "Cache-Control": "private, no-store",
        },
    )


# --- import --------------------------------------------------------------------------------------------------------


def _max_bytes() -> int:
    return settings.SITAC_RECORDING_IMPORT_MAX_MB * 1024 * 1024


def _too_large() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
        detail={
            "reason": "import_too_large",
            "message": f"Le fichier dépasse {settings.SITAC_RECORDING_IMPORT_MAX_MB} Mo, la taille qu'un import accepte.",
        },
    )


def _free_bytes(root: Path) -> int:
    return shutil.disk_usage(root).free - settings.SITAC_RECORDING_MIN_FREE_MB * 1024 * 1024


@router.post("/import", response_model=ImportedOut, status_code=status.HTTP_201_CREATED)
async def import_recording(
    request: Request, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """D18: the body is the zip of an exported recording (`application/zip`). Checked whole before anything is stored;
    it then lists and plays like any other."""
    _require_admin_role(user)
    recorder = _recorder()
    limit = _max_bytes()
    announced = request.headers.get("content-length")
    if announced and announced.isdigit() and int(announced) > limit:
        raise _too_large()
    work = recorder.root / IMPORTS / sitac_store.new_recording_id()
    work.mkdir(parents=True)
    try:
        async with _import_lock:
            received = work / "upload.zip"
            size = 0
            with open(received, "wb") as out:
                async for block in request.stream():
                    size += len(block)
                    if size > limit:
                        raise _too_large()
                    out.write(block)
            if size == 0:
                raise HTTPException(
                    status_code=422, detail={"reason": "import_empty_file", "message": "Le fichier est vide."}
                )
            unpacked = work / "recording"
            try:
                found = await asyncio.to_thread(
                    sitac_archive.check_and_unpack,
                    received,
                    unpacked,
                    limit * 2,
                    await asyncio.to_thread(_free_bytes, recorder.root),
                )
            except sitac_archive.ImportRefused as exc:
                logger.info("SITAC import by %s refused: %s", user.nickname, exc.reason)
                raise HTTPException(status_code=exc.status_code, detail=exc.detail()) from exc
            row = await _store(db, recorder, user, unpacked, found)
    finally:
        await asyncio.to_thread(sitac_archive.remove, work)
    logger.info("SITAC recording %s imported by %s (%s bytes)", row.id, user.nickname, row.size_bytes)
    return ImportedOut(id=row.id)


async def _store(
    db: AsyncSession, recorder: Recorder, user: User, unpacked: Path, found: sitac_archive.Imported
) -> SitacRecording:
    """Move the checked folder into place, under a name of its own, and index it."""
    manifest = found.manifest
    server_info = manifest.get("server") if isinstance(manifest.get("server"), dict) else {}
    bot_name = server_info.get("dcsbot_name") if isinstance(server_info.get("dcsbot_name"), str) else None
    server = None
    if bot_name:
        server = (await db.execute(select(Server).where(Server.dcsbot_name == bot_name))).scalar_one_or_none()
    mission = found.mission or (manifest.get("mission") if isinstance(manifest.get("mission"), dict) else None) or {}
    name = sitac_store.new_recording_id()
    target = recorder.recording_folder(name)
    target.parent.mkdir(parents=True, exist_ok=True)
    await asyncio.to_thread(os.replace, unpacked, target)
    try:
        row = SitacRecording(
            folder=name,
            server_id=server.id if server else None,
            server_name=_text(server_info.get("name")) or (server.name if server else None) or "Serveur inconnu",
            origin="import",
            status="saved",
            format_version=found.version,
            mission=_text(mission.get("name")),
            theatre=_text(mission.get("theatre"), 64),
            started_at=datetime.fromtimestamp(found.first, UTC),
            ended_at=datetime.fromtimestamp(found.last, UTC),
            user_id=user.id,
            user_nickname=user.nickname,
            ucids=sorted(found.ucids),
            stats=manifest.get("stats") if isinstance(manifest.get("stats"), dict) else {},
            size_bytes=found.size_bytes,
            radio_status="saved" if found.radio_tracks else "none",
        )
        db.add(row)
        await db.flush()
        _log(db, user, row, "import", _label(row))
        await db.commit()
    except Exception:
        await asyncio.to_thread(sitac_archive.remove, target)
        raise
    return row


def _text(value: object, length: int = 255) -> str | None:
    return value[:length] if isinstance(value, str) and value else None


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
                sitac_archive.remove(path)
                removed += 1
        except OSError:
            continue
    return removed


# --- delete, keep --------------------------------------------------------------------------------------------------


@router.delete("/{recording_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_recording(
    recording_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """The recording's folder and row. Not while it is written, nor while its radio is copied into it."""
    _require_admin_role(user)
    recorder = _recorder()
    row = await _row(db, recording_id)
    if row.status != "saved":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"reason": "recording_in_progress"})
    if row.radio_status == "pending":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"reason": "radio_pending"})
    folder = recorder.recording_folder(row.folder)
    _log(db, user, row, "delete", _label(row))
    await db.delete(row)
    await db.commit()
    await asyncio.to_thread(sitac_archive.remove, folder)
    forget_scan(folder)
    logger.info("SITAC recording %s deleted by %s", recording_id, user.nickname)


@router.patch("/{recording_id}", status_code=status.HTTP_204_NO_CONTENT)
async def keep_recording(
    recording_id: int, data: KeepIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """D15: keep the recording past the retention, or let it go with it again."""
    _require_admin_role(user)
    row = await _row(db, recording_id)
    if row.keep != data.keep:
        row.keep = data.keep
        _log(db, user, row, "keep" if data.keep else "unkeep", _label(row))
        await db.commit()


def _aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)

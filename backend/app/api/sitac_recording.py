"""The SITAC's recording, from the map of a server (VMCT FEAT-SITAC-FLIGHT-RECORDING 02).

Everyone who opens the map sees whether it records (the red dot). ROLE_SITAC_RECORDER (or an admin) turns the master
switch (D3), saves from the buffer (D4), starts and stops the recorder (D5) and writes the schedules (D6);
ROLE_SITAC_BUFFER (or an admin) sees what the buffer holds, to watch it (ticket 03).

The map's key names the server: `server:<bot name>`, or a campaign's key, whose server the bot names.
"""

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_user_if_token
from app.auth.permissions import can_record_sitac, can_watch_sitac_buffer
from app.config import settings
from app.database import get_db
from app.models.dcs import Player, Server
from app.models.sitac_recording import SitacRecordingLog, SitacRecordingSchedule
from app.models.user import User
from app.schemas.sitac_recording import (
    BufferOut,
    BufferSegment,
    MarkIn,
    MarkOut,
    RecordingStatusOut,
    RunOut,
    SavedOut,
    SaveBufferIn,
    ScheduleIn,
    ScheduleOut,
    StartIn,
    StopIn,
    SwitchIn,
    hhmm,
    minutes_of,
)
from app.services import dcsbot as dcsbot_service
from app.services import sitac_store
from app.services.sitac_recorder import Recorder, RecorderError, get_recorder

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/sitac-recording", tags=["sitac-recording"])


async def _server(key: str, db: AsyncSession) -> Server | None:
    """The site's server a map's key names, None when the site knows none."""
    name = dcsbot_service.server_of_key(key)
    if name is None:
        try:
            campaigns = await dcsbot_service.get_campaign_list()
        except dcsbot_service.CampaignBotError:
            return None
        entry = next((c for c in campaigns if c.get("key") == key), None)
        name = entry.get("server_name") if entry else None
    if not isinstance(name, str) or not name:
        return None
    return (await db.execute(select(Server).where(Server.dcsbot_name == name))).scalar_one_or_none()


def _recorder() -> Recorder:
    recorder = get_recorder()
    if recorder is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail={"reason": "recording_unavailable"})
    return recorder


def _require_recorder_role(user: User | None) -> User:
    if user is None or not can_record_sitac(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "recorder_role_needed"})
    return user


async def _recorded_server(key: str, db: AsyncSession) -> Server:
    server = await _server(key, db)
    if server is None or not server.sitac_recording:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"reason": "recording_disabled"})
    return server


def _refused(exc: RecorderError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail={"reason": exc.reason})


def _run(data: dict | None) -> RunOut | None:
    return RunOut(**data) if data else None


def _schedule_out(s: SitacRecordingSchedule) -> ScheduleOut:
    return ScheduleOut(
        id=s.id,
        days=list(s.days),
        start=hhmm(s.start_minute),
        end=hhmm(s.end_minute),
        label=s.label,
        created_by=s.created_by_nickname,
    )


@router.get("/status", response_model=RecordingStatusOut)
async def get_status(
    key: str = Query(min_length=1, max_length=255),
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    recorder = get_recorder()
    server = await _server(key, db)
    if recorder is None or server is None or not server.sitac_recording:
        return RecordingStatusOut(available=False)
    runs = recorder.status(server.id)
    out = RecordingStatusOut(
        available=True,
        off=server.sitac_recording_off,
        recording=not server.sitac_recording_off and (runs["recorder"] is not None or runs["schedule"] is not None),
        can_record=can_record_sitac(user),
        can_watch_buffer=can_watch_sitac_buffer(user),
    )
    if out.can_record or out.can_watch_buffer:
        out.server_id = server.id
        out.buffering = runs["buffering"]
        out.buffer_minutes = settings.SITAC_RECORDING_BUFFER_MINUTES
        held = await recorder.buffer(server.id)
        if held is not None:
            since, until, segments = held
            out.buffer = BufferOut(
                since=sitac_store.iso(since),
                until=sitac_store.iso(until),
                segments=[BufferSegment(since=sitac_store.iso(a), until=sitac_store.iso(b)) for a, b in segments],
            )
    if out.can_record:
        out.auto_stop_minutes = settings.SITAC_RECORDING_AUTO_STOP_MINUTES
        out.recorder, out.schedule = _run(runs["recorder"]), _run(runs["schedule"])
        schedules = (
            await db.execute(
                select(SitacRecordingSchedule)
                .where(SitacRecordingSchedule.server_id == server.id)
                .order_by(SitacRecordingSchedule.id)
            )
        ).scalars()
        out.schedules = [_schedule_out(s) for s in schedules]
    return out


@router.post("/switch", status_code=status.HTTP_204_NO_CONTENT)
async def switch(data: SwitchIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)):
    """D3: « Désactiver l'enregistrement » (off) or turn it back on; logged with who did it."""
    author = _require_recorder_role(user)
    recorder = _recorder()
    server = await _recorded_server(data.key, db)
    if server.sitac_recording_off != data.off:
        server.sitac_recording_off = data.off
        db.add(
            SitacRecordingLog(
                server_id=server.id,
                user_id=author.id,
                user_nickname=author.nickname,
                action="switch_off" if data.off else "switch_on",
            )
        )
        await db.commit()
        logger.info("SITAC recording of %s turned %s by %s", server.name, "off" if data.off else "on", author.nickname)
        await recorder.set_off(server.id, data.off, author)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/save", response_model=SavedOut, status_code=status.HTTP_201_CREATED)
async def save_buffer(
    data: SaveBufferIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)
):
    """D4: keep all the buffer, or the period of it from `since` to `until`."""
    author = _require_recorder_role(user)
    recorder = _recorder()
    server = await _recorded_server(data.key, db)
    since = data.since.timestamp() if data.since else None
    until = data.until.timestamp() if data.until else None
    try:
        return SavedOut(id=await recorder.save_buffer(server.id, author, since, until))
    except RecorderError as exc:
        raise _refused(exc) from exc


@router.post("/start", response_model=SavedOut, status_code=status.HTTP_201_CREATED)
async def start(data: StartIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)):
    """D5: start the recorder, with the buffer from `since` as its head."""
    author = _require_recorder_role(user)
    recorder = _recorder()
    server = await _recorded_server(data.key, db)
    player = await db.get(Player, author.player_id) if author.player_id is not None else None
    try:
        recording_id = await recorder.start_recorder(
            server.id, author, data.since.timestamp() if data.since else None, player.ucid if player else None
        )
    except RecorderError as exc:
        raise _refused(exc) from exc
    return SavedOut(id=recording_id)


@router.post("/stop", response_model=SavedOut)
async def stop(data: StopIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)):
    """Stop the recorder, or the schedules' recording until they close."""
    author = _require_recorder_role(user)
    recorder = _recorder()
    server = await _recorded_server(data.key, db)
    try:
        return SavedOut(id=await recorder.stop(server.id, author, data.origin))
    except RecorderError as exc:
        raise _refused(exc) from exc


def mark_text_or_refuse(raw: str) -> str:
    """The mark's text made one line; a 422 with its reason when it is empty or too long."""
    text = sitac_store.mark_text(raw)
    if not text:
        raise HTTPException(status_code=422, detail={"reason": "mark_empty"})
    if len(text) > sitac_store.MARK_TEXT_MAX:
        raise HTTPException(status_code=422, detail={"reason": "mark_too_long", "max": sitac_store.MARK_TEXT_MAX})
    return text


@router.post("/mark", response_model=MarkOut, status_code=status.HTTP_201_CREATED)
async def mark(data: MarkIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)):
    """Ticket 07: a mark on the timeline, now, in the buffer and in the recordings being made; refused while the
    buffer is paused (nobody on the server). Ticket 09: with `at`, at that moment of the buffer, the time shown to
    someone looking back (the live map shifted, the buffer's player)."""
    author = _require_recorder_role(user)
    text = mark_text_or_refuse(data.text)
    recorder = _recorder()
    server = await _recorded_server(data.key, db)
    try:
        dropped = await recorder.mark(server.id, author, text, data.at)
    except RecorderError as exc:
        raise _refused(exc) from exc
    return MarkOut(t=sitac_store.iso(dropped["t"]), text=dropped["text"], by=dropped["by"])


@router.post("/schedules", response_model=ScheduleOut, status_code=status.HTTP_201_CREATED)
async def create_schedule(
    data: ScheduleIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)
):
    """D6: days of the week, a start and an end, Paris time; an end at or before the start ends the next day."""
    author = _require_recorder_role(user)
    server = await _recorded_server(data.key, db)
    start_minute, end_minute = minutes_of(data.start), minutes_of(data.end)
    if start_minute == end_minute:
        raise HTTPException(status_code=422, detail={"reason": "empty_schedule"})
    schedule = SitacRecordingSchedule(
        server_id=server.id,
        days=data.days,
        start_minute=start_minute,
        end_minute=end_minute,
        label=(data.label or "").strip() or None,
        created_by_nickname=author.nickname,
    )
    db.add(schedule)
    db.add(
        SitacRecordingLog(
            server_id=server.id,
            user_id=author.id,
            user_nickname=author.nickname,
            action="schedule_add",
            detail=f"{data.days} {data.start}-{data.end}",
        )
    )
    await db.commit()
    await db.refresh(schedule)
    recorder = get_recorder()
    if recorder is not None:
        await recorder.reload()
    return _schedule_out(schedule)


@router.delete("/schedules/{schedule_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_schedule(
    schedule_id: int,
    key: str = Query(min_length=1, max_length=255),
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    author = _require_recorder_role(user)
    server = await _server(key, db)
    schedule = await db.get(SitacRecordingSchedule, schedule_id)
    if server is None or schedule is None or schedule.server_id != server.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail={"reason": "unknown_schedule"})
    await db.delete(schedule)
    db.add(
        SitacRecordingLog(
            server_id=server.id,
            user_id=author.id,
            user_nickname=author.nickname,
            action="schedule_delete",
            detail=f"{schedule.days} {hhmm(schedule.start_minute)}-{hhmm(schedule.end_minute)}",
        )
    )
    await db.commit()
    recorder = get_recorder()
    if recorder is not None:
        await recorder.reload()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

"""Campaign save history (FEAT-CAMPAIGN-SAVE-HISTORY): the copies, their frozen map, the restore and its log.

Game masters and campaign admins only. A game master restores only while no player is connected (the bot checks);
an admin restores even with players, and may warn them first.
The folder is a network share that may hang: every read runs in a worker thread, never in the event loop.
"""

import time

from starlette.concurrency import run_in_threadpool

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.auth.dependencies import get_current_user
from app.models.user import User
from app.services import campaign_history as history
from app.services import dcsbot as dcsbot_service
from app.services.dcsbot import CampaignBotError

router = APIRouter(prefix="/campaign-history", tags=["campaign-history"])


class RestoreIn(BaseModel):
    copy_id: str = Field(alias="copy", max_length=64)
    # the admin's options; ignored for a game master, who never warns and never waits
    warn: bool = False
    delay: int = Field(default=120, ge=0, le=900)


def _role(user: User) -> str:
    role = history.history_role(user)
    if role is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "game_master_only"})
    return role


def _error(exc: history.HistoryError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail={"reason": exc.reason})


def _page(items: list, skip: int, limit: int) -> dict:
    return {"items": items[skip : skip + limit], "total": len(items)}


@router.get("")
async def list_campaigns(user: User = Depends(get_current_user)) -> dict:
    _role(user)
    try:
        return {"campaigns": await run_in_threadpool(history.list_campaigns)}
    except history.HistoryError as exc:
        raise _error(exc) from exc


@router.get("/{key}/copies")
async def list_copies(
    key: str,
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(get_current_user),
) -> dict:
    _role(user)
    try:
        return _page(await run_in_threadpool(history.list_copies, key, time.time()), skip, limit)
    except history.HistoryError as exc:
        raise _error(exc) from exc


@router.get("/{key}/copy")
async def get_copy(key: str, copy: str = Query(..., max_length=64), user: User = Depends(get_current_user)) -> dict:
    _role(user)
    try:
        return await run_in_threadpool(history.read_copy, key, copy)
    except history.HistoryError as exc:
        raise _error(exc) from exc


@router.get("/{key}/restores")
async def list_restores(
    key: str,
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(get_current_user),
) -> dict:
    _role(user)
    try:
        return _page(await run_in_threadpool(history.read_restores, key), skip, limit)
    except history.HistoryError as exc:
        raise _error(exc) from exc


@router.post("/{key}/restore", status_code=status.HTTP_202_ACCEPTED)
async def restore(key: str, data: RestoreIn, user: User = Depends(get_current_user)):
    role = _role(user)
    try:
        if not await run_in_threadpool(history.copy_exists, key, data.copy_id):
            raise history.HistoryError(404, "unknown_copy")
    except history.HistoryError as exc:
        raise _error(exc) from exc
    warn = role == "admin" and data.warn
    try:
        answer = await dcsbot_service.restore_campaign_copy(
            key, data.copy_id, role=role, by=user.nickname, warn=warn, delay=data.delay if warn else 0
        )
    except CampaignBotError as exc:
        raise HTTPException(status_code=exc.status_code, detail={"reason": exc.reason}) from exc
    return JSONResponse(answer, status_code=status.HTTP_202_ACCEPTED)

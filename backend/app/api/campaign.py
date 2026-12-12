"""Campaign map (SITAC): the bot's campaign plugin data, in the view the visitor's role allows."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_user_if_token, require_admin
from app.database import get_db
from app.models.dcs import Server
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.user import User
from app.schemas.campaign import (
    CampaignListOut,
    CampaignOut,
    CampaignSitacOut,
    DiscordRoleMappingIn,
    DiscordRoleMappingListOut,
    DiscordRoleMappingOut,
)
from app.services import dcsbot as dcsbot_service
from app.services.dcsbot import CampaignBotError
from app.services.campaign_view import restrict_sitac, view_for
from app.services.discord_role_sync import MAPPABLE_ROLES

logger = logging.getLogger(__name__)

router = APIRouter(tags=["campaign"])


def _bot_error(exc: CampaignBotError) -> HTTPException:
    headers = {"Retry-After": "5"} if exc.status_code == 503 else None
    return HTTPException(status_code=exc.status_code, detail={"reason": exc.reason}, headers=headers)


@router.get("/dcsbot/campaigns", response_model=CampaignListOut)
async def list_campaigns(db: AsyncSession = Depends(get_db)):
    try:
        found = await dcsbot_service.get_campaign_list()
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc
    labels = dict(
        (await db.execute(select(Server.dcsbot_name, Server.name).where(Server.dcsbot_name.is_not(None)))).all()
    )
    campaigns = []
    for entry in found:
        if not isinstance(entry.get("key"), str):
            continue
        campaigns.append(
            CampaignOut(
                key=entry["key"],
                server_name=str(entry.get("server_name") or ""),
                campaign=str(entry.get("campaign") or entry["key"]),
                theatre=entry.get("theatre"),
                kind=entry.get("kind"),
                updated_at=entry.get("updated_at"),
                server_status=entry.get("server_status"),
                server_label=labels.get(entry.get("server_name")),
            )
        )
    return CampaignListOut(campaigns=campaigns)


def _require_game_master(user: User | None) -> None:
    """The live feed is the game master's alone: it shows both sides, every second."""
    if view_for(user) != "full":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "game_master_only"})


# Declared before the SITAC route: its `{key:path}` would take `<key>/live` as a key
@router.post("/dcsbot/campaigns/{key:path}/live/lease")
async def open_campaign_lease(key: str, user: User | None = Depends(get_user_if_token)) -> dict:
    _require_game_master(user)
    try:
        return await dcsbot_service.open_campaign_lease(key)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc


@router.get("/dcsbot/campaigns/{key:path}/live")
async def get_campaign_live(key: str, user: User | None = Depends(get_user_if_token)) -> dict:
    _require_game_master(user)
    try:
        return await dcsbot_service.get_campaign_live(key)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc


@router.get("/dcsbot/campaigns/{key:path}", response_model=CampaignSitacOut)
async def get_campaign(key: str, user: User | None = Depends(get_user_if_token)):
    # No `view` parameter on purpose: a visitor cannot ask for more than their role gives
    view = view_for(user)
    try:
        data = await dcsbot_service.get_campaign_sitac(key, view)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc
    # The site's own choice is what the page is told, whatever the bot echoes
    # and the block is trimmed to what that view allows, whatever the bot answered
    return CampaignSitacOut(**{**data, "key": key, "view": view, "sitac": restrict_sitac(data["sitac"], view)})


# --- Admin: Discord role -> website role ---

admin_router = APIRouter(prefix="/admin/discord-roles", tags=["admin-discord-roles"])


@admin_router.get("", response_model=DiscordRoleMappingListOut)
async def list_mappings(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    query = select(DiscordRoleMapping)
    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar_one()
    rows = await db.execute(query.order_by(DiscordRoleMapping.id).offset(skip).limit(limit))
    return DiscordRoleMappingListOut(
        items=[DiscordRoleMappingOut.model_validate(m) for m in rows.scalars()], total=total
    )


@admin_router.post("", response_model=DiscordRoleMappingOut, status_code=status.HTTP_201_CREATED)
async def create_mapping(
    data: DiscordRoleMappingIn, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    if data.role not in MAPPABLE_ROLES:
        raise HTTPException(status_code=422, detail=f"Role must be one of {', '.join(MAPPABLE_ROLES)}")
    existing = await db.execute(
        select(DiscordRoleMapping).where(
            DiscordRoleMapping.discord_role_id == data.discord_role_id, DiscordRoleMapping.role == data.role
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This Discord role already gives this role")
    mapping = DiscordRoleMapping(discord_role_id=data.discord_role_id, label=data.label.strip(), role=data.role)
    db.add(mapping)
    try:
        await db.commit()
    except IntegrityError:
        # a concurrent request inserted the same pair between the check and the insert
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This Discord role already gives this role")
    await db.refresh(mapping)
    return mapping


@admin_router.delete("/{mapping_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_mapping(mapping_id: int, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    mapping = await db.get(DiscordRoleMapping, mapping_id)
    if mapping is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Mapping not found")
    await db.delete(mapping)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

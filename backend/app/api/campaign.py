"""Campaign map (SITAC): the bot's campaign plugin data, in the view the visitor's role allows."""

import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_optional_user, require_admin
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
from app.services.discord_role_sync import MAPPABLE_ROLES, ROLE_CAMPAIGN_MAP

logger = logging.getLogger(__name__)

router = APIRouter(tags=["campaign"])


def view_for(user: User | None) -> Literal["public", "full"]:
    """The only place that picks the view: `full` for a user holding the gating role, `public` otherwise.

    Nothing the visitor sends (query string, header) takes part in this decision.
    """
    return "full" if user is not None and user.has_role(ROLE_CAMPAIGN_MAP) else "public"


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


@router.get("/dcsbot/campaigns/{key:path}", response_model=CampaignSitacOut)
async def get_campaign(key: str, user: User | None = Depends(get_optional_user)):
    # No `view` parameter on purpose: a visitor cannot ask for more than their role gives
    view = view_for(user)
    try:
        data = await dcsbot_service.get_campaign_sitac(key, view)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc
    # The site's own choice is what the page is told, whatever the bot echoes
    return CampaignSitacOut(**{**data, "key": key, "view": view})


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
        select(DiscordRoleMapping).where(DiscordRoleMapping.discord_role_id == data.discord_role_id)
    )
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This Discord role is already mapped")
    mapping = DiscordRoleMapping(discord_role_id=data.discord_role_id, label=data.label.strip(), role=data.role)
    db.add(mapping)
    await db.commit()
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

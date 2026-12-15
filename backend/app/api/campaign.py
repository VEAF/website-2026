"""Campaign map (SITAC): the bot's campaign plugin data, in the view the visitor's role allows."""

import logging
from typing import Literal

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
    CampaignActionIn,
    CampaignListOut,
    CampaignOut,
    CampaignSitacOut,
    DiscordRoleMappingIn,
    DiscordRoleMappingListOut,
    DiscordRoleMappingOut,
)
from app.services import dcsbot as dcsbot_service
from app.services.dcsbot import CampaignBotError
from app.auth.permissions import can_listen_radio
from app.services.campaign_view import action_role, join_hint, live_view_for, may_play_red, restrict_sitac, view_for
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
                # private unless the bot says false (dcsbot.campaign_is_private)
                private=entry.get("private") is not False,
            )
        )
    return CampaignListOut(campaigns=campaigns)


def server_side(key: str, side: Literal["blue", "red"], user: User | None) -> str | None:
    """The side a server map is read and acted on for, None for a campaign (its players' side is its own to say).

    403 for the red side but for the controller and the game master."""
    if dcsbot_service.server_of_key(key) is None:
        return None
    if side == "red" and not may_play_red(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "side_forbidden"})
    return side


async def _require_live_view(key: str, user: User | None) -> str:
    """The view of the live feed the user reads on that campaign: `full` for the game master, `advanced` for a base
    pilot; 403 for anyone else."""
    view = live_view_for(user, private=await dcsbot_service.campaign_is_private(key))
    if view is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "realtime_forbidden"})
    return view


# Declared before the SITAC route: its `{key:path}` would take `<key>/live` as a key
@router.post("/dcsbot/campaigns/{key:path}/live/lease")
async def open_campaign_lease(key: str, user: User | None = Depends(get_user_if_token)) -> dict:
    view = await _require_live_view(key, user)
    try:
        return await dcsbot_service.open_campaign_lease(key, view)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc


@router.get("/dcsbot/campaigns/{key:path}/live")
async def get_campaign_live(
    key: str, side: Literal["blue", "red"] = "blue", user: User | None = Depends(get_user_if_token)
) -> dict:
    view = await _require_live_view(key, user)
    asked = server_side(key, side, user)
    try:
        return await dcsbot_service.get_campaign_live(key, view, asked)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc


@router.post("/dcsbot/campaigns/{key:path}/action")
async def run_campaign_action(
    key: str, action: CampaignActionIn, user: User | None = Depends(get_user_if_token)
) -> dict:
    """Run a marker command or a campaign menu action in the campaign's mission, for the user's level on it.

    A base pilot of the campaign acts at the level the in-game table gives his Discord id (the bot reads it), the game
    master at 90. The answer is the mission's: `ok` true when it ran, else `reason` and the `message` it told the side.
    """
    role = action_role(user, private=await dcsbot_service.campaign_is_private(key))
    if user is None or role is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "campaign_role_needed"})
    body = action.model_dump(by_alias=True, exclude_none=True, exclude={"side"})
    side = server_side(key, action.side, user)
    if side is not None:
        body["side"] = side
    try:
        return await dcsbot_service.run_campaign_action(key, user.nickname, role, body, user.discord_id)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc


@router.get("/dcsbot/campaigns/{key:path}/point")
async def get_campaign_point(
    key: str,
    lat: float = Query(..., ge=-90, le=90),
    lon: float = Query(..., ge=-180, le=180),
    user: User | None = Depends(get_user_if_token),
) -> dict:
    """DCS's terrain elevation, MGRS and lat/lon of a point of the campaign's map (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION),
    from the base pilot up, as the bot asks it to the campaign's server."""
    role = action_role(user, private=await dcsbot_service.campaign_is_private(key))
    if user is None or role is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "campaign_role_needed"})
    try:
        return await dcsbot_service.get_campaign_point(key, user.nickname, role, lat, lon)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc


@router.get("/dcsbot/campaigns/{key:path}", response_model=CampaignSitacOut)
async def get_campaign(key: str, user: User | None = Depends(get_user_if_token)):
    # No `view` parameter on purpose: a visitor cannot ask for more than their role gives
    private = await dcsbot_service.campaign_is_private(key)
    view = view_for(user, private=private)
    server = dcsbot_service.server_of_key(key)
    try:
        if server is not None:
            data = await dcsbot_service.get_server_sitac(server)
        else:
            data = await dcsbot_service.get_campaign_sitac(key, view)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc
    # The site's own choice is what the page is told, whatever the bot echoes
    # and the block is trimmed to what that view allows, whatever the bot answered
    return CampaignSitacOut(
        **{
            **data,
            "key": key,
            "view": view,
            "realtime": live_view_for(user, private=private) is not None,
            "private": private,
            "action_role": action_role(user, private=private),
            "join": join_hint(user, private=private),
            "radio": user is not None and can_listen_radio(user, private=private),
            "sitac": restrict_sitac(data["sitac"], view),
        }
    )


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

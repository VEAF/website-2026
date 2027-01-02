"""Campaign map (SITAC): the bot's campaign plugin data, in the view the visitor's role allows."""

import logging
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_user_if_token, require_admin
from app.database import get_db
from app.models.dcs import Player, Server
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.user import User
from app.schemas.campaign import (
    CampaignActionIn,
    CampaignListOut,
    CampaignOut,
    CampaignSitacOut,
    DiscordGuildRoleOut,
    DiscordRoleMappingIn,
    DiscordRoleMappingListOut,
    DiscordRoleMappingOut,
    DiscordStatusChangeOut,
    DiscordStatusPreviewOut,
    DiscordStatusRoles,
    DiscordStatusUserOut,
)
from app.services import dcsbot as dcsbot_service
from app.services.dcsbot import CampaignBotError
from app.auth.permissions import ROLE_CADETS, ROLE_MISSION_UPLOAD, can_listen_radio
from app.services.campaign_view import action_role, join_hint, live_view_for, may_choose_side, restrict_sitac, view_for
from app.services.discord_role_sync import GUEST_ROLE_ID, MAPPABLE_ROLES
from app.services.discord_roles import DiscordUnavailableError, get_guild_roles, waiting_for_discord
from app.services.discord_status_sync import (
    PREVIEW_MAX_SECONDS,
    STATUS_ROLE_CADET,
    STATUS_ROLE_MEMBER,
    STATUS_ROLES,
    StatusRoles,
    load_status_roles,
    preview_status_sync,
    roles_exist,
)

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


async def server_side(
    key: str, side: Literal["blue", "red"] | None, user: User | None, db: AsyncSession, *, or_blue: bool = True
) -> str | None:
    """The side a server map is read and acted on for, None for a campaign (its players' side is its own to say).

    The controller and the game master choose it, blue unless they say. Everyone else has the side of the slot his DCS
    player holds (VMCT FEAT-SITAC-PILOT-SIDE-BY-SLOT), found by the UCID linked to his account, never by his name: 403
    `side_forbidden` when he asks for another. A bot that does not answer gives blue, or its error when the user asked
    for red, or with *or_blue* false."""
    if dcsbot_service.server_of_key(key) is None:
        return None
    if may_choose_side(user):
        return side or "blue"
    try:
        own = await _slot_side(key, user, db)
    except CampaignBotError as exc:
        # red may well be his: « the bot does not answer », not « forbidden »
        if side == "red" or not or_blue:
            raise _bot_error(exc) from exc
        own = "blue"
    if side is not None and side != own:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "side_forbidden"})
    return own


async def _slot_side(key: str, user: User | None, db: AsyncSession) -> str:
    if user is None:
        return "blue"
    player = await db.get(Player, user.player_id) if user.player_id is not None else None
    return await dcsbot_service.get_slot_side(key, player.ucid if player else None)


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
    key: str,
    side: Literal["blue", "red"] | None = None,
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """The live tables; on a server map, for the side the controller or the game master asks, else the one of the
    pilot's slot: the answer's `side` says which."""
    view = await _require_live_view(key, user)
    asked = await server_side(key, side, user, db, or_blue=False)
    try:
        return await dcsbot_service.get_campaign_live(key, view, asked)
    except CampaignBotError as exc:
        raise _bot_error(exc) from exc


@router.post("/dcsbot/campaigns/{key:path}/action")
async def run_campaign_action(
    key: str,
    action: CampaignActionIn,
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Run a marker command or a campaign menu action in the campaign's mission, for the user's level on it.

    A base pilot of the campaign acts at the level the in-game table gives his Discord id (the bot reads it), the game
    master at 90. The answer is the mission's: `ok` true when it ran, else `reason` and the `message` it told the side.
    """
    role = action_role(user, private=await dcsbot_service.campaign_is_private(key))
    if user is None or role is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "campaign_role_needed"})
    body = action.model_dump(by_alias=True, exclude_none=True, exclude={"side"})
    side = await server_side(key, action.side, user, db)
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
async def get_campaign(key: str, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)):
    # No `view` parameter on purpose: a visitor cannot ask for more than their role gives
    private = await dcsbot_service.campaign_is_private(key)
    view = view_for(user, private=private)
    server = dcsbot_service.server_of_key(key)
    try:
        if server is not None:
            data = await dcsbot_service.get_server_sitac(server)
            if view != "public":
                # the side the page starts on, and follows while its real time is off; not said when the bot does not
                # answer, so that a page open on red stays there
                try:
                    data["sitac"]["player_side"] = await server_side(key, None, user, db, or_blue=False)
                except HTTPException:
                    del data["sitac"]["player_side"]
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
    query = select(DiscordRoleMapping).where(DiscordRoleMapping.role.not_in(STATUS_ROLES))
    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar_one()
    rows = await db.execute(query.order_by(DiscordRoleMapping.id).offset(skip).limit(limit))
    return DiscordRoleMappingListOut(
        items=[DiscordRoleMappingOut.model_validate(m) for m in rows.scalars()], total=total
    )


@admin_router.get("/guild", response_model=list[DiscordGuildRoleOut])
async def list_guild_roles(user: User = Depends(require_admin)):
    """The VEAF Discord server's roles, for the admin's dropdown; 503 when Discord cannot be asked."""
    try:
        return await get_guild_roles()
    except DiscordUnavailableError as exc:
        logger.warning("Discord guild roles unavailable: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Discord ne répond pas : réessayez dans un moment."
        )


@admin_router.post("", response_model=DiscordRoleMappingOut, status_code=status.HTTP_201_CREATED)
async def create_mapping(
    data: DiscordRoleMappingIn, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    if data.role not in MAPPABLE_ROLES:
        raise HTTPException(status_code=422, detail=f"Role must be one of {', '.join(MAPPABLE_ROLES)}")
    if data.role == ROLE_MISSION_UPLOAD and data.discord_role_id == GUEST_ROLE_ID:
        raise HTTPException(
            status_code=422, detail="Le dépôt de missions ne se donne pas à tout le monde : choisis un rôle Discord"
        )
    if data.role == ROLE_CADETS and data.discord_role_id == GUEST_ROLE_ID:
        raise HTTPException(
            status_code=422, detail="La gestion des cadets ne se donne pas à tout le monde : choisis un rôle Discord"
        )
    existing = await db.execute(
        select(DiscordRoleMapping).where(
            DiscordRoleMapping.discord_role_id == data.discord_role_id, DiscordRoleMapping.role == data.role
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ce rôle Discord donne déjà ce rôle.")
    mapping = DiscordRoleMapping(discord_role_id=data.discord_role_id, label=data.label.strip(), role=data.role)
    db.add(mapping)
    try:
        await db.commit()
    except IntegrityError:
        # a concurrent request inserted the same pair between the check and the insert
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ce rôle Discord donne déjà ce rôle.")
    await db.refresh(mapping)
    return mapping


async def _checked_status_roles(data: DiscordStatusRoles) -> StatusRoles:
    """The two roles, once Discord confirmed them: a wrong id would make guests of everyone."""
    if data.cadet_role_id == data.member_role_id:
        raise HTTPException(status_code=422, detail="Choisis deux rôles Discord différents")
    roles = StatusRoles(cadet=data.cadet_role_id, member=data.member_role_id)
    try:
        known = await roles_exist(roles)
    except DiscordUnavailableError as exc:
        logger.warning("Discord guild roles unavailable: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Discord ne répond pas : réessayez dans un moment."
        )
    if not known:
        raise HTTPException(status_code=422, detail="Un de ces rôles n'existe pas sur le Discord VEAF")
    return roles


# Before /{mapping_id}, which would read "status" as an id
@admin_router.get("/status", response_model=DiscordStatusRoles | None)
async def get_status_roles(user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """The two Discord roles the site status follows, null when it follows none."""
    roles = await load_status_roles(db)
    return DiscordStatusRoles(cadet_role_id=roles.cadet, member_role_id=roles.member) if roles else None


@admin_router.post("/status/preview", response_model=DiscordStatusPreviewOut)
async def preview_status(
    data: DiscordStatusRoles, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    """Who would change status with these two roles; changes nothing."""
    with waiting_for_discord(PREVIEW_MAX_SECONDS):
        preview = await preview_status_sync(db, await _checked_status_roles(data))
    return DiscordStatusPreviewOut(
        changes=[
            DiscordStatusChangeOut(
                user_id=c.user.id,
                nickname=c.user.nickname,
                from_status=c.user.status_as_string,
                to_status=User.STATUSES[c.status],
            )
            for c in preview.changes
        ],
        unlinked=[
            DiscordStatusUserOut(user_id=u.id, nickname=u.nickname, status=u.status_as_string) for u in preview.unlinked
        ],
        unread=preview.unread,
    )


@admin_router.put("/status", response_model=DiscordStatusRoles)
async def set_status_roles(
    data: DiscordStatusRoles, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    """Make the site status follow these two roles, from the next sync (login, or within the hour)."""
    roles = await _checked_status_roles(data)
    await db.execute(delete(DiscordRoleMapping).where(DiscordRoleMapping.role.in_(STATUS_ROLES)))
    db.add(DiscordRoleMapping(discord_role_id=roles.cadet, role=STATUS_ROLE_CADET))
    db.add(DiscordRoleMapping(discord_role_id=roles.member, role=STATUS_ROLE_MEMBER))
    await db.commit()
    logger.info("Site status now follows Discord roles %s, set by user %s", roles, user.id)
    return data


@admin_router.delete("/status", status_code=status.HTTP_204_NO_CONTENT)
async def clear_status_roles(user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    """Back to a status given by hand; every account keeps the one it has."""
    await db.execute(delete(DiscordRoleMapping).where(DiscordRoleMapping.role.in_(STATUS_ROLES)))
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@admin_router.delete("/{mapping_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_mapping(mapping_id: int, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    mapping = await db.get(DiscordRoleMapping, mapping_id)
    if mapping is None or mapping.role in STATUS_ROLES:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Correspondance introuvable.")
    await db.delete(mapping)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

import asyncio
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.dcsbot import parse_bot_block
from app.api.dependencies import resolve_user, resolve_user_by_nickname
from app.auth.dependencies import get_current_user, get_user_if_token
from app.auth.permissions import can_listen_radio
from app.database import get_db
from app.models.module import Module
from app.models.user import User, UserModule
from app.schemas.dcs import DcsPlayerModuleKillsOut, DcsPlayerStatsOut, UserDcsStatsOut
from app.schemas.dcs_stats import (
    PilotAircraftOut,
    PilotCarrierOut,
    PilotSessionOut,
    PilotStandingOut,
    PilotTotalsOut,
    UserSiteStatsOut,
)
from app.schemas.user import (
    UserMe,
    UserModuleActiveUpdate,
    UserModuleLevelUpdate,
    UserModuleOut,
    UserModuleUpdateResponse,
    UserProfileOut,
    UserPublic,
    UserUpdate,
)
from app.services import dcsbot as dcsbot_service
from app.services import radio_rules

router = APIRouter(prefix="/users", tags=["users"])


def _build_user_module_out(um: UserModule) -> UserModuleOut:
    """Build a UserModuleOut from a UserModule with its loaded module relationship."""
    mod = um.module
    return UserModuleOut(
        id=um.id,
        module_id=um.module_id,
        module_name=mod.name if mod else None,
        module_code=mod.code if mod else None,
        module_long_name=mod.long_name if mod else None,
        module_type=mod.type if mod else None,
        module_type_as_string=mod.type_as_string if mod else None,
        module_period=mod.period if mod else None,
        module_period_as_string=mod.period_as_string if mod else None,
        active=um.active,
        level=um.level,
        level_as_string=um.level_as_string,
    )


@router.get("/me", response_model=UserMe)
async def get_me(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(User).where(User.id == user.id).options(selectinload(User.modules).selectinload(UserModule.module))
    )
    user = result.scalar_one()

    return UserMe(
        id=user.id,
        nickname=user.nickname,
        email=user.email,
        status=user.status,
        status_as_string=user.status_as_string,
        sim_dcs=user.sim_dcs,
        sim_bms=user.sim_bms,
        discord=user.discord,
        discord_linked=user.discord_id is not None,
        forum=user.forum,
        created_at=user.created_at,
        roles=user.get_roles_list(),
        need_presentation=user.need_presentation,
        cadet_flights=user.cadet_flights,
        modules=[_build_user_module_out(um) for um in user.modules],
        # On a public server: the radio page and its link; each server's own right comes with /radio/servers
        can_send_radio=await radio_rules.may_send_radio(db, user, private=False),
        can_listen_radio=can_listen_radio(user, private=False),
    )


@router.put("/me", response_model=UserPublic)
async def update_me(data: UserUpdate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if data.discord is not None:
        user.discord = data.discord
    if data.forum is not None:
        user.forum = data.forum
    if data.sim_dcs is not None:
        user.sim_dcs = data.sim_dcs
    if data.sim_bms is not None:
        user.sim_bms = data.sim_bms

    user.updated_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(user)

    return UserPublic(
        id=user.id,
        nickname=user.nickname,
        status=user.status,
        status_as_string=user.status_as_string,
        sim_dcs=user.sim_dcs,
        sim_bms=user.sim_bms,
        discord=user.discord,
        forum=user.forum,
        created_at=user.created_at,
    )


@router.put("/me/modules/{module_id}/level", response_model=UserModuleUpdateResponse)
async def update_my_module_level(
    module_id: int,
    data: UserModuleLevelUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    module = await db.get(Module, module_id)
    if module is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Module introuvable.")

    if data.level == UserModule.LEVEL_INSTRUCTOR and not user.is_member:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Le niveau instructeur est réservé aux membres."
        )

    result = await db.execute(
        select(UserModule).where(UserModule.user_id == user.id, UserModule.module_id == module_id)
    )
    user_module = result.scalar_one_or_none()

    if data.level != UserModule.LEVEL_UNKNOWN:
        if user_module is None:
            user_module = UserModule(user_id=user.id, module_id=module_id)
            db.add(user_module)
        user_module.level = data.level
        user_module.active = True
        await db.commit()
        await db.refresh(user_module)
        return UserModuleUpdateResponse(
            module_id=module_id,
            active=user_module.active,
            level=user_module.level,
            level_as_string=user_module.level_as_string,
        )
    else:
        if user_module is not None:
            await db.delete(user_module)
            await db.commit()
        return UserModuleUpdateResponse(
            module_id=module_id, active=False, level=0, level_as_string="inconnu", deleted=True
        )


@router.put("/me/modules/{module_id}/active", response_model=UserModuleUpdateResponse)
async def update_my_module_active(
    module_id: int,
    data: UserModuleActiveUpdate,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    module = await db.get(Module, module_id)
    if module is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Module introuvable.")

    result = await db.execute(
        select(UserModule).where(UserModule.user_id == user.id, UserModule.module_id == module_id)
    )
    user_module = result.scalar_one_or_none()

    if user_module is None:
        user_module = UserModule(user_id=user.id, module_id=module_id)
        if module.type in Module.TYPES_WITH_LEVEL:
            user_module.level = UserModule.LEVEL_ROOKIE
        else:
            user_module.level = UserModule.LEVEL_MISSION
        db.add(user_module)

    user_module.active = data.active
    await db.commit()
    await db.refresh(user_module)

    return UserModuleUpdateResponse(
        module_id=module_id,
        active=user_module.active,
        level=user_module.level,
        level_as_string=user_module.level_as_string,
    )


def _require_visible(user: User, viewer: User | None) -> None:
    """A closed account has no public page any more, as it has no place in the roster; an admin still opens it."""
    if user.disabled and not (viewer is not None and viewer.is_admin):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utilisateur introuvable.")


def _build_user_profile_out(user: User, viewer: User | None = None) -> UserProfileOut:
    out = UserProfileOut(
        id=user.id,
        nickname=user.nickname,
        status=user.status,
        status_as_string=user.status_as_string,
        sim_dcs=user.sim_dcs,
        sim_bms=user.sim_bms,
        discord=user.discord,
        forum=user.forum,
        created_at=user.created_at,
        modules=[_build_user_module_out(um) for um in user.modules],
    )
    if user.is_cadet and viewer is not None and viewer.is_member:
        out.need_presentation = user.need_presentation
        out.cadet_flights = user.cadet_flights
    return out


@router.get("/by-nickname/{nickname}", response_model=UserProfileOut)
async def get_user_by_nickname(
    user: User = Depends(resolve_user_by_nickname),
    viewer: User | None = Depends(get_user_if_token),
):
    _require_visible(user, viewer)
    return _build_user_profile_out(user, viewer)


@router.get("/{user_id}", response_model=UserProfileOut)
async def get_user(
    user: User = Depends(resolve_user),
    viewer: User | None = Depends(get_user_if_token),
):
    _require_visible(user, viewer)
    return _build_user_profile_out(user, viewer)


@router.get("/{user_id}/dcs-stats", response_model=UserDcsStatsOut)
async def get_user_dcs_stats(
    user_id: int, viewer: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)
):
    result = await db.execute(select(User).where(User.id == user_id).options(selectinload(User.player)))
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utilisateur introuvable.")
    _require_visible(user, viewer)
    if user.player is None:
        return UserDcsStatsOut(has_player=False)

    nicknames = tuple(dict.fromkeys(n for n in (user.player.nickname, user.nickname) if n))
    raw = await dcsbot_service.get_player_stats(user.player.ucid, user.discord_id, nicknames)
    if raw is None:
        return UserDcsStatsOut(has_player=True)

    fields = {k: raw[k] for k in DcsPlayerStatsOut.model_fields if k != "kills_by_module" and raw.get(k) is not None}
    kills_by_module = [
        DcsPlayerModuleKillsOut(module=m["module"], kills=m.get("kills"))
        for m in raw.get("killsByModule") or []
        if m.get("module")
    ]
    return UserDcsStatsOut(has_player=True, stats=DcsPlayerStatsOut(**fields, kills_by_module=kills_by_module))


CARRIER_TRAPS_SHOWN = 10


def _blocks(model, items) -> list:
    """Every entry of *items* that parses as *model*; anything else is skipped."""
    parsed = (parse_bot_block(model, item) for item in items or [] if isinstance(item, dict))
    return [item for item in parsed if item is not None]


@router.get("/{user_id}/dcs-site-stats", response_model=UserSiteStatsOut)
async def get_user_dcs_site_stats(
    user_id: int,
    viewer: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    """The pilot's record from the bot's site statistics: per aircraft, recent sessions, standing, carrier.

    The recent sessions (when and where the pilot flew) are a presence record: members only.
    """
    result = await db.execute(select(User).where(User.id == user_id).options(selectinload(User.player)))
    user = result.scalar_one_or_none()
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utilisateur introuvable.")
    _require_visible(user, viewer)
    if user.player is None:
        return UserSiteStatsOut(has_player=False)

    pilot, carrier = await asyncio.gather(
        dcsbot_service.get_stats_pilot(user.player.ucid),
        dcsbot_service.get_stats_carrier_pilot(user.player.ucid),
    )
    out = UserSiteStatsOut(has_player=True)

    # The bot answers {"profile", "standing", "progress"}, and 404 for a pilot who never flew there.
    pilot = pilot if isinstance(pilot, dict) else {}
    profile = pilot.get("profile") if isinstance(pilot.get("profile"), dict) else {}
    if profile.get("found"):
        out.totals = parse_bot_block(PilotTotalsOut, profile.get("totals"))
        out.per_aircraft = _blocks(PilotAircraftOut, profile.get("per_aircraft"))
        if viewer is not None and viewer.is_member:
            out.recent = _blocks(PilotSessionOut, profile.get("recent"))
        standing = parse_bot_block(PilotStandingOut, pilot.get("standing"))
        out.standing = standing if standing and standing.place else None

    if carrier and isinstance(carrier.get("totals"), dict):
        record = parse_bot_block(PilotCarrierOut, carrier)
        if record is not None and record.totals.traps > 0:
            record.traps = record.traps[:CARRIER_TRAPS_SHOWN]
            out.carrier = record
    return out

"""The Discord role « Cadet VEAF », given and taken back from the site by the cadets' coordinator.

Only ROLE_CADETS (the coordinator's Discord role, mapped by the admin) and ROLE_ADMIN come in. The role is the one the
admin picked for the cadets in Administration > Rôles Discord: no request can name another. The coordinator's own
Discord roles are read again before each change. Discord's audit log keeps who asked; when the person has a site
account, its status follows at once and the recruitment history keeps it too.
"""

import logging

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.auth.permissions import ROLE_CADETS, can_manage_cadets
from app.database import get_db
from app.models.user import User
from app.services import discord_roles
from app.services.discord_role_sync import reread_discord_right, sync_user_roles
from app.services.discord_roles import DiscordRefusedError, DiscordUnavailableError
from app.services.discord_status_sync import StatusRoles, load_status_roles

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/cadets", tags=["cadets"])

MAX_FOUND = 20
DISCORD_ID = Path(pattern=r"^[0-9]{15,20}$")


class CadetsPageOut(BaseModel):
    # False until an admin picks the cadets' and the members' Discord roles
    ready: bool


class DiscordMemberOut(BaseModel):
    discord_id: str
    name: str
    username: str
    is_cadet: bool
    is_member: bool
    site_nickname: str | None


def _refused(status_code: int, reason: str, message: str) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"reason": reason, "message": message})


def _require_coordinator(user: User = Depends(get_current_user)) -> User:
    if not can_manage_cadets(user):
        raise _refused(status.HTTP_403_FORBIDDEN, "cadets_role_needed", "Cette page est réservée au coordinateur.")
    return user


def _discord_silent(exc: DiscordUnavailableError) -> HTTPException:
    logger.warning("Cadet role: Discord cannot be asked: %s", exc)
    return _refused(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        "discord_unavailable",
        "Discord ne répond pas. Réessaie dans quelques minutes.",
    )


async def _status_roles(db: AsyncSession) -> StatusRoles:
    roles = await load_status_roles(db)
    if roles is None:
        raise _refused(
            status.HTTP_409_CONFLICT,
            "not_ready",
            "Un administrateur doit d'abord choisir le rôle des cadets dans Administration > Rôles Discord.",
        )
    return roles


def _member_out(member: dict, roles: StatusRoles, site_nickname: str | None) -> DiscordMemberOut:
    account = member["user"]
    held = member.get("roles", [])
    return DiscordMemberOut(
        discord_id=account["id"],
        name=member.get("nick") or account.get("global_name") or account["username"],
        username=account["username"],
        is_cadet=roles.cadet in held,
        is_member=roles.member in held,
        site_nickname=site_nickname,
    )


@router.get("", response_model=CadetsPageOut)
async def cadets_page(user: User = Depends(_require_coordinator), db: AsyncSession = Depends(get_db)):
    return CadetsPageOut(ready=await load_status_roles(db) is not None)


@router.get("/search", response_model=list[DiscordMemberOut])
async def search(
    q: str = Query(min_length=2, max_length=32),
    user: User = Depends(_require_coordinator),
    db: AsyncSession = Depends(get_db),
):
    """The people of the VEAF Discord whose name starts with `q`, bots left out."""
    roles = await _status_roles(db)
    try:
        found = await discord_roles.search_members(q, MAX_FOUND)
    except DiscordUnavailableError as exc:
        raise _discord_silent(exc) from exc
    people = [m for m in found if not m["user"].get("bot")]
    rows = await db.execute(
        select(User.discord_id, User.nickname).where(User.discord_id.in_([m["user"]["id"] for m in people]))
    )
    nicknames = {discord_id: nickname for discord_id, nickname in rows}
    return [_member_out(m, roles, nicknames.get(m["user"]["id"])) for m in people]


async def _change(db: AsyncSession, user: User, discord_id: str, *, given: bool) -> DiscordMemberOut:
    try:
        await reread_discord_right(db, user, ROLE_CADETS)
        _require_coordinator(user)
        roles = await _status_roles(db)
        member = await discord_roles.get_member(discord_id)
        if member is None or member["user"].get("bot"):
            raise _refused(status.HTTP_404_NOT_FOUND, "unknown_member", "Cette personne n'est pas sur le Discord VEAF.")
        held = set(member.get("roles", []))
        if given and roles.member in held:
            raise _refused(status.HTTP_409_CONFLICT, "already_member", "Cette personne est déjà membre de la VEAF.")
        if (roles.cadet in held) != given:
            what = "donné" if given else "retiré"
            await discord_roles.set_member_role(
                discord_id, roles.cadet, given=given, reason=f"veaf.org : {what} par {user.nickname}"
            )
            logger.info(
                "Cadet role %s: Discord member %s, by user %s", "given" if given else "taken", discord_id, user.id
            )
    except DiscordUnavailableError as exc:
        raise _discord_silent(exc) from exc
    except DiscordRefusedError as exc:
        logger.error("Cadet role: Discord refused: %s", exc)
        raise _refused(
            status.HTTP_502_BAD_GATEWAY,
            "discord_refused",
            "Discord refuse ce changement. Le robot du site doit avoir la permission « Gérer les rôles » "
            "et un rôle placé au-dessus de celui des cadets : préviens un administrateur.",
        ) from exc
    member["roles"] = [*(held - {roles.cadet}), *([roles.cadet] if given else [])]
    account = (await db.execute(select(User).where(User.discord_id == discord_id))).scalar_one_or_none()
    nickname = account.nickname if account else None
    if account and not account.disabled:
        # Discord silent here: the hourly sync brings the account in line
        discord_roles.forget_member(discord_id)
        await sync_user_roles(db, account, validator=user)
        await db.commit()
    return _member_out(member, roles, nickname)


@router.put("/{discord_id}", response_model=DiscordMemberOut)
async def give_cadet_role(
    discord_id: str = DISCORD_ID, user: User = Depends(_require_coordinator), db: AsyncSession = Depends(get_db)
):
    return await _change(db, user, discord_id, given=True)


@router.delete("/{discord_id}", response_model=DiscordMemberOut)
async def take_cadet_role(
    discord_id: str = DISCORD_ID, user: User = Depends(_require_coordinator), db: AsyncSession = Depends(get_db)
):
    return await _change(db, user, discord_id, given=False)

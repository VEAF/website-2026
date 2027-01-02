"""Site status (guest, cadet, member) that follows the Discord roles « Cadet VEAF » and « Membre VEAF ».

The admin picks the two Discord roles on the page Rôles Discord. They are stored in `discord_role_mapping` under two
pseudo website roles, so nothing happens until both are chosen. What the status never follows:
- an office status (secretary, treasurer, president and their deputies): an admin gives and takes it;
- an account without a linked Discord id, which keeps its status;
- anything when Discord does not answer, or no longer has one of the two roles: an outage or a deleted role never
  takes a status away.
"""

import asyncio
import logging
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.recruitment import RecruitmentEvent
from app.models.user import User
from app.services.discord_roles import (
    DiscordUnavailableError,
    forget_guild_roles,
    get_guild_roles,
    get_member_role_ids,
)

logger = logging.getLogger(__name__)

# Stored in `discord_role_mapping.role`; never written in `User.roles`
STATUS_ROLE_CADET = "STATUS_CADET"
STATUS_ROLE_MEMBER = "STATUS_MEMBER"
STATUS_ROLES = (STATUS_ROLE_CADET, STATUS_ROLE_MEMBER)

# The preview asks Discord about every linked account in one request: a few at a time
_PREVIEW_CONCURRENCY = 5
# How long a preview waits for Discord's rate limit (waiting_for_discord), its check of the roles included: it then
# answers with what it has, before the proxies' 60 s. Asked again, it goes on from there: the answers stay 3 minutes in
# discord_roles' cache.
PREVIEW_MAX_SECONDS = 40.0

_EVENT_TYPES = {
    User.STATUS_CADET: RecruitmentEvent.TYPE_TO_APPLY,
    User.STATUS_MEMBER: RecruitmentEvent.TYPE_PROMOTE,
    User.STATUS_GUEST: RecruitmentEvent.TYPE_GUEST,
}


@dataclass(frozen=True)
class StatusRoles:
    """The ids of the two Discord roles the status follows."""

    cadet: str
    member: str


@dataclass(frozen=True)
class StatusChange:
    user: User
    status: int


@dataclass(frozen=True)
class StatusPreview:
    changes: list[StatusChange]
    unlinked: list[User]  # cadets and members without a linked Discord: they keep their status
    unread: int  # accounts Discord did not answer for, or not in time


def status_roles_of(mappings: Iterable[DiscordRoleMapping]) -> StatusRoles | None:
    """The two roles among the mappings; None unless both are there (one alone would demote the other's holders)."""
    ids = {m.role: m.discord_role_id for m in mappings if m.role in STATUS_ROLES}
    if len(ids) < len(STATUS_ROLES):
        return None
    return StatusRoles(cadet=ids[STATUS_ROLE_CADET], member=ids[STATUS_ROLE_MEMBER])


async def load_status_roles(db: AsyncSession) -> StatusRoles | None:
    rows = await db.execute(select(DiscordRoleMapping).where(DiscordRoleMapping.role.in_(STATUS_ROLES)))
    return status_roles_of(rows.scalars())


async def roles_exist(roles: StatusRoles) -> bool:
    """Whether the Discord server still has both roles. Raises DiscordUnavailableError when it cannot be asked."""
    known = {r["id"] for r in await get_guild_roles()}
    return {roles.cadet, roles.member} <= known


def target_status(current: int, held: Iterable[str], roles: StatusRoles) -> int:
    """The status the held Discord roles give; « Membre VEAF » wins over « Cadet VEAF »."""
    if current in User.STATUSES_OFFICE:
        return current
    if roles.member in held:
        return User.STATUS_MEMBER
    if roles.cadet in held:
        return User.STATUS_CADET
    # « inconnu » is a guest too: a new account is not rewritten for nothing
    return current if current in User.STATUSES_GUEST else User.STATUS_GUEST


async def sync_user_status(
    db: AsyncSession,
    user: User,
    roles: StatusRoles | None,
    *,
    checked: bool = False,
    validator: User | None = None,
) -> bool:
    """Bring the user's status in line with their Discord roles; True when it changed (the caller commits).

    `checked`: the caller has just seen that the Discord server still has both roles. `validator`: who changed the
    Discord role from the site, if it was changed there.
    The row is locked before it is written, so the caller must not go on to other slow work before committing.
    """
    if roles is None or not user.discord_id or user.disabled:
        return False
    try:
        held = await get_member_role_ids(user.discord_id)
        if target_status(user.status, held, roles) == user.status:
            return False
        # Read after the member's roles and past the cache: a role just deleted looks like one the member lost
        if not checked:
            forget_guild_roles()
            if not await roles_exist(roles):
                logger.warning("Discord status sync skipped: a role it follows is no longer on the Discord server")
                return False
    except DiscordUnavailableError as exc:
        logger.warning("Discord status sync skipped for user %s: %s", user.id, exc)
        return False
    # An admin may have changed the account while Discord was answering
    await db.flush()
    await db.refresh(user, attribute_names=["status", "disabled", "discord_id"], with_for_update=True)
    if user.disabled or not user.discord_id:
        return False
    new = target_status(user.status, held, roles)
    if new == user.status:
        return False
    was_guest = user.is_guest
    old_label = user.status_as_string
    user.status = new
    if user.is_cadet and was_guest:
        user.need_presentation = True
    now = datetime.now(UTC)
    user.updated_at = now
    change = f"{old_label} → {user.status_as_string}"
    db.add(
        RecruitmentEvent(
            user=user,
            type=_EVENT_TYPES[new],
            event_at=now,
            validator_id=validator.id if validator else None,
            comment=f"selon le rôle Discord : {change}",
        )
    )
    logger.info("Discord status sync: user %s %s", user.id, change)
    return True


async def preview_status_sync(db: AsyncSession, roles: StatusRoles) -> StatusPreview:
    """What following these two roles would change, without changing anything."""
    query = select(User).where(User.disabled.is_(False)).order_by(User.nickname)
    users = list((await db.execute(query)).scalars())
    limit = asyncio.Semaphore(_PREVIEW_CONCURRENCY)

    async def held_by(discord_id: str) -> frozenset[str] | None:
        async with limit:
            try:
                return await get_member_role_ids(discord_id)
            except DiscordUnavailableError as exc:
                logger.warning("Discord status preview: %s", exc)
                return None

    linked = [u for u in users if u.discord_id]
    held = await asyncio.gather(*(held_by(u.discord_id) for u in linked))
    changes = []
    for user, role_ids in zip(linked, held, strict=True):
        if role_ids is None:
            continue
        new = target_status(user.status, role_ids, roles)
        if new != user.status:
            changes.append(StatusChange(user=user, status=new))
    return StatusPreview(
        changes=changes,
        unlinked=[u for u in users if not u.discord_id and (u.is_cadet or u.is_member)],
        unread=sum(r is None for r in held),
    )

"""Website roles granted by Discord roles, through the admin's Discord role -> website role table.

A website role that appears in the table is *managed by Discord*: a sync grants it to the members who
hold a mapped Discord role and removes it from the others. A role that is in no row of the table stays
under the admin's hand (users admin). Only the roles in MAPPABLE_ROLES can be mapped, so a Discord role
can never hand out ROLE_ADMIN.

The same sync brings the site status (guest, cadet, member) in line: see services.discord_status_sync.
"""

import logging
from datetime import UTC, datetime

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.permissions import (
    ROLE_CADETS,
    ROLE_MISSION_UPLOAD,
    ROLE_RADIO,
    ROLE_RADIO_LISTEN,
    ROLE_REPLAYS_ALL,
    ROLE_SITAC_BUFFER,
    ROLE_SITAC_RECORDER,
    ROLE_SITAC_RECORDINGS_ADMIN,
)
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.user import User
from app.services.discord_roles import (
    DiscordUnavailableError,
    forget_guild_roles,
    forget_member,
    get_member_role_ids,
    waiting_for_discord,
)
from app.services.discord_status_sync import (
    STATUS_ROLES,
    roles_exist,
    status_roles_of,
    sync_user_status,
    target_status,
)

logger = logging.getLogger(__name__)

# Campaign map role ladder, lowest first: visitor, advanced pilot, game master. A user holding several gets the highest.
ROLE_CAMPAIGN_MAP = "ROLE_CAMPAIGN_MAP"
ROLE_CAMPAIGN_ADVANCED = "ROLE_CAMPAIGN_ADVANCED"
ROLE_CAMPAIGN_GAMEMASTER = "ROLE_CAMPAIGN_GAMEMASTER"
# « Contrôleur » (GCI and air traffic control): the advanced pilot's map, in real time (FEAT-CAMPAIGN-SITAC-CONTROLLER).
# Beside the ladder rather than on it: it gives the `advanced` view, like the advanced pilot, plus the real-time switch.
ROLE_CAMPAIGN_CONTROLLER = "ROLE_CAMPAIGN_CONTROLLER"
CAMPAIGN_ROLES = (ROLE_CAMPAIGN_MAP, ROLE_CAMPAIGN_ADVANCED, ROLE_CAMPAIGN_CONTROLLER, ROLE_CAMPAIGN_GAMEMASTER)
# No longer read by anything, kept for the mappings that still name them: the first to go when `User.roles` is full
OBSOLETE_ROLES = (ROLE_CAMPAIGN_MAP, ROLE_CAMPAIGN_ADVANCED)
# Campaign admin: restores a campaign save even with players connected (a game master only without). Not on the map
# ladder above: it changes what a user may do with the save history, not what the map shows.
ROLE_CAMPAIGN_ADMIN = "ROLE_CAMPAIGN_ADMIN"
MAPPABLE_ROLES = (
    *CAMPAIGN_ROLES,
    ROLE_CAMPAIGN_ADMIN,
    ROLE_RADIO,
    ROLE_RADIO_LISTEN,
    ROLE_REPLAYS_ALL,
    ROLE_SITAC_RECORDER,
    ROLE_SITAC_BUFFER,
    ROLE_SITAC_RECORDINGS_ADMIN,
    ROLE_MISSION_UPLOAD,
    ROLE_CADETS,
)
# « Invité »: a virtual Discord role every user holds, Discord role or not, linked to Discord or not. Stored in
# `discord_role_mapping.discord_role_id` like a Discord role id (never all digits, so never a real one).
GUEST_ROLE_ID = "guest"
# How long the hourly sync waits for Discord's rate limit, over all its accounts: under the 3 minutes an answer stays
# in discord_roles' cache
_SYNC_ALL_MAX_WAIT = 150.0


def _split(roles: str) -> list[str]:
    return [r.strip() for r in roles.split(",") if r.strip()] if roles else []


async def sync_user_roles(
    db: AsyncSession,
    user: User,
    mappings: list[DiscordRoleMapping] | None = None,
    *,
    status_checked: bool = False,
    validator: User | None = None,
) -> bool:
    """Bring the user's status and Discord-managed website roles in line with their Discord roles.

    Returns True when something changed (the caller commits). `status_checked`: the caller has just seen that the
    Discord server still has the roles the status follows. `validator`: who changed the Discord role from the site,
    for the recruitment history.
    """
    if mappings is None:
        mappings = list((await db.execute(select(DiscordRoleMapping))).scalars())
    status_changed = await sync_user_status(
        db, user, status_roles_of(mappings), checked=status_checked, validator=validator
    )
    roles_changed = await _sync_website_roles(user, [m for m in mappings if m.role not in STATUS_ROLES])
    return status_changed or roles_changed


async def preview_sync(
    db: AsyncSession, *, discord_id: str, status: int, roles: list[str], synced_roles: str
) -> tuple[int, list[str]]:
    """The status and the website roles an account in this state would have after a sync; changes nothing.

    Raises DiscordUnavailableError.
    """
    mappings = list((await db.execute(select(DiscordRoleMapping))).scalars())
    if not mappings and not synced_roles:
        return status, roles
    held = await get_member_role_ids(discord_id)
    # Never added to the session: the sync's own rules, on a copy
    copy = User(discord_id=discord_id, roles=",".join(roles), discord_synced_roles=synced_roles)
    await _sync_website_roles(copy, [m for m in mappings if m.role not in STATUS_ROLES])
    status_roles = status_roles_of(mappings)
    if status_roles is not None:
        new = target_status(status, held, status_roles)
        if new != status and await roles_exist(status_roles):
            status = new
    return status, _split(copy.roles)


async def reread_discord_right(db: AsyncSession, user: User, role: str) -> None:
    """Bring the user's roles in line with Discord now, past the cache, before a use of `role`, a strong right.

    Does nothing when Discord has no say: an admin, no linked Discord, a role given by hand. The caller then checks
    the right again. Raises DiscordUnavailableError when the right is Discord's and Discord is silent.
    """
    if user.is_admin or not user.discord_id:
        return
    mapped = await db.execute(select(DiscordRoleMapping.id).where(DiscordRoleMapping.role == role))
    if mapped.first() is None and role not in _split(user.discord_synced_roles):
        return
    forget_member(user.discord_id)
    await get_member_role_ids(user.discord_id)
    if await sync_user_roles(db, user):
        await db.commit()
        await db.refresh(user)


async def _sync_website_roles(user: User, mappings: list[DiscordRoleMapping]) -> bool:
    """The website roles' part of sync_user_roles; True when they changed.

    Every user also holds « Invité » (GUEST_ROLE_ID).
    What the sync takes back:
    - from a Discord member, every role a mapping manages and that his Discord roles no longer give, even one given by
      hand (a role listed in the mappings is Discord's), and every role it gave itself whose mapping is gone;
    - from a user without a linked Discord id, only the roles it gave itself (`discord_synced_roles`): the roles of
      « Invité » come and go with its mapping, a role given by hand stays.
    An unreachable Discord changes nothing: an outage never removes a role.
    """
    synced = set(_split(user.discord_synced_roles))
    if not mappings and not synced:
        return False
    guest = {m.role for m in mappings if m.discord_role_id == GUEST_ROLE_ID}
    if not user.discord_id:
        granted = guest
        removable = synced
    else:
        try:
            held = await get_member_role_ids(user.discord_id)
        except DiscordUnavailableError as exc:
            logger.warning("Discord role sync skipped for user %s: %s", user.id, exc)
            return False
        granted = guest | {m.role for m in mappings if m.discord_role_id in held}
        removable = {m.role for m in mappings} | synced
    current = _split(user.roles)
    new = [r for r in current if r not in removable or r in granted]
    new += sorted(granted - set(new))
    if len(",".join(new)) > User.roles.type.length:
        new = [r for r in new if r not in OBSOLETE_ROLES]
    # What the sync gave: what it added now, and what it had given and still gives (a role held by hand before is
    # not the sync's)
    new_synced = ",".join(sorted((synced & granted) | (granted - set(current))))
    changed = set(new) != set(current)
    if not changed and new_synced == user.discord_synced_roles:
        return False
    user.discord_synced_roles = new_synced
    if changed:
        user.roles = ",".join(new)
        user.updated_at = datetime.now(UTC)
        logger.info("Discord role sync: user %s roles %s -> %s", user.id, current, new)
    return True


async def _read_members(db: AsyncSession) -> None:
    """Put the Discord roles of every linked account in the cache, waiting for Discord's rate limit."""
    query = select(User.discord_id).where(User.disabled.is_(False), User.discord_id.is_not(None))
    discord_ids = list((await db.execute(query)).scalars())
    await db.commit()  # no transaction stays open during the waits
    with waiting_for_discord(_SYNC_ALL_MAX_WAIT):
        for discord_id in discord_ids:
            try:
                await get_member_role_ids(discord_id)
            except DiscordUnavailableError as exc:
                logger.warning("Discord member roles not read, left for the next sync: %s", exc)


async def _status_roles_still_exist(mappings: list[DiscordRoleMapping]) -> bool:
    roles = status_roles_of(mappings)
    if roles is None:
        return True
    forget_guild_roles()
    try:
        with waiting_for_discord(10):
            known = await roles_exist(roles)
        if known:
            return True
        logger.warning("Discord status sync skipped: a role it follows is no longer on the Discord server")
    except DiscordUnavailableError as exc:
        logger.warning("Discord status sync skipped: %s", exc)
    return False


async def sync_all_users(db: AsyncSession) -> int:
    """Sync every user with a linked Discord id or roles the sync gave, every user when « Invité » is mapped.

    Returns how many changed. Discord is read first, which may take minutes; the accounts and the mappings are loaded
    only then, so that what an admin changed meanwhile counts.
    """
    if (
        await db.execute(select(DiscordRoleMapping.id).where(DiscordRoleMapping.discord_role_id != GUEST_ROLE_ID))
    ).first():
        await _read_members(db)
    mappings = list((await db.execute(select(DiscordRoleMapping))).scalars())
    if not await _status_roles_still_exist(mappings):
        mappings = [m for m in mappings if m.role not in STATUS_ROLES]
    query = select(User).where(User.disabled.is_(False))
    if not any(m.discord_role_id == GUEST_ROLE_ID for m in mappings):
        query = query.where(or_(User.discord_id.is_not(None), User.discord_synced_roles != ""))
    users = list((await db.execute(query)).scalars())
    changed = 0
    for user in users:
        if await sync_user_roles(db, user, mappings, status_checked=True):
            changed += 1
        # One by one: a row locked by the status sync must not stay so while Discord answers for the others
        await db.commit()
    return changed

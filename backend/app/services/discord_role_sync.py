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
from app.services.discord_roles import DiscordUnavailableError, get_member_role_ids, waiting_for_discord
from app.services.discord_status_sync import STATUS_ROLES, status_roles_of, sync_user_status

logger = logging.getLogger(__name__)

# Campaign map role ladder, lowest first: visitor, advanced pilot, game master. A user holding several gets the highest.
ROLE_CAMPAIGN_MAP = "ROLE_CAMPAIGN_MAP"
ROLE_CAMPAIGN_ADVANCED = "ROLE_CAMPAIGN_ADVANCED"
ROLE_CAMPAIGN_GAMEMASTER = "ROLE_CAMPAIGN_GAMEMASTER"
# « Contrôleur » (GCI and air traffic control): the advanced pilot's map, in real time (FEAT-CAMPAIGN-SITAC-CONTROLLER).
# Beside the ladder rather than on it: it gives the `advanced` view, like the advanced pilot, plus the real-time switch.
ROLE_CAMPAIGN_CONTROLLER = "ROLE_CAMPAIGN_CONTROLLER"
CAMPAIGN_ROLES = (ROLE_CAMPAIGN_MAP, ROLE_CAMPAIGN_ADVANCED, ROLE_CAMPAIGN_CONTROLLER, ROLE_CAMPAIGN_GAMEMASTER)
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
)
# « Invité »: a virtual Discord role every user holds, Discord role or not, linked to Discord or not. Stored in
# `discord_role_mapping.discord_role_id` like a Discord role id (never all digits, so never a real one).
GUEST_ROLE_ID = "guest"
# How long the hourly sync may wait for Discord's rate limit, over all its accounts
_SYNC_ALL_MAX_WAIT = 600.0


def _split(roles: str) -> list[str]:
    return [r.strip() for r in roles.split(",") if r.strip()] if roles else []


async def sync_user_roles(db: AsyncSession, user: User, mappings: list[DiscordRoleMapping] | None = None) -> bool:
    """Bring the user's status and Discord-managed website roles in line with their Discord roles.

    Returns True when something changed (the caller commits).
    """
    if mappings is None:
        mappings = list((await db.execute(select(DiscordRoleMapping))).scalars())
    status_changed = await sync_user_status(db, user, status_roles_of(mappings))
    roles_changed = await _sync_website_roles(db, user, [m for m in mappings if m.role not in STATUS_ROLES])
    return status_changed or roles_changed


async def _sync_website_roles(db: AsyncSession, user: User, mappings: list[DiscordRoleMapping]) -> bool:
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
        # An admin may have changed the roles while Discord was answering. No lock: the caller commits only on a change,
        # and a mission upload would keep the row locked for as long as the file takes
        await db.flush()
        await db.refresh(user, attribute_names=["roles", "discord_synced_roles"])
        synced = set(_split(user.discord_synced_roles))
        granted = guest | {m.role for m in mappings if m.discord_role_id in held}
        removable = {m.role for m in mappings} | synced
    current = _split(user.roles)
    new = [r for r in current if r not in removable or r in granted]
    new += sorted(granted - set(new))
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


async def sync_all_users(db: AsyncSession) -> int:
    """Sync every user with a linked Discord id or roles the sync gave, every user when « Invité » is mapped.

    Returns how many changed.
    """
    mappings = list((await db.execute(select(DiscordRoleMapping))).scalars())
    query = select(User).where(User.disabled.is_(False))
    if not any(m.discord_role_id == GUEST_ROLE_ID for m in mappings):
        query = query.where(or_(User.discord_id.is_not(None), User.discord_synced_roles != ""))
    users = list((await db.execute(query)).scalars())
    changed = 0
    with waiting_for_discord(_SYNC_ALL_MAX_WAIT):
        for user in users:
            if await sync_user_roles(db, user, mappings):
                changed += 1
            # One by one: a row the sync locked must not stay so while Discord answers for the others
            await db.commit()
    return changed

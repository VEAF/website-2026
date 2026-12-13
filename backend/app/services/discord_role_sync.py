"""Website roles granted by Discord roles, through the admin's Discord role -> website role table.

A website role that appears in the table is *managed by Discord*: a sync grants it to the members who
hold a mapped Discord role and removes it from the others. A role that is in no row of the table stays
under the admin's hand (users admin). Only the roles in MAPPABLE_ROLES can be mapped, so a Discord role
can never hand out ROLE_ADMIN.
"""

import logging
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.permissions import ROLE_RADIO, ROLE_RADIO_LISTEN
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.user import User
from app.services.discord_roles import DiscordUnavailableError, get_member_role_ids

logger = logging.getLogger(__name__)

# Campaign map role ladder, lowest first: visitor, advanced pilot, game master. A user holding several gets the highest.
ROLE_CAMPAIGN_MAP = "ROLE_CAMPAIGN_MAP"
ROLE_CAMPAIGN_ADVANCED = "ROLE_CAMPAIGN_ADVANCED"
ROLE_CAMPAIGN_GAMEMASTER = "ROLE_CAMPAIGN_GAMEMASTER"
CAMPAIGN_ROLES = (ROLE_CAMPAIGN_MAP, ROLE_CAMPAIGN_ADVANCED, ROLE_CAMPAIGN_GAMEMASTER)
MAPPABLE_ROLES = (*CAMPAIGN_ROLES, ROLE_RADIO, ROLE_RADIO_LISTEN)
# « Invité »: a virtual Discord role every user holds, Discord role or not, linked to Discord or not. Stored in
# `discord_role_mapping.discord_role_id` like a Discord role id (never all digits, so never a real one).
GUEST_ROLE_ID = "guest"


def _split(roles: str) -> list[str]:
    return [r.strip() for r in roles.split(",") if r.strip()] if roles else []


async def sync_user_roles(db: AsyncSession, user: User, mappings: list[DiscordRoleMapping] | None = None) -> bool:
    """Bring the user's Discord-managed website roles in line with their Discord roles.

    Returns True when the roles changed (the caller commits). Every user also holds « Invité » (GUEST_ROLE_ID).
    A user without a linked Discord id only gains the guest's roles; no mapping, or an unreachable Discord, changes
    nothing: an outage never removes a role.
    """
    if mappings is None:
        mappings = list((await db.execute(select(DiscordRoleMapping))).scalars())
    if not mappings:
        return False
    guest = {m.role for m in mappings if m.discord_role_id == GUEST_ROLE_ID}
    current = _split(user.roles)
    if not user.discord_id:
        # Without Discord, the guest's roles are added and nothing is taken: a role given by hand stays
        new = current + sorted(guest - set(current))
    else:
        try:
            held = await get_member_role_ids(user.discord_id)
        except DiscordUnavailableError as exc:
            logger.warning("Discord role sync skipped for user %s: %s", user.id, exc)
            return False
        managed = {m.role for m in mappings}
        granted = guest | {m.role for m in mappings if m.discord_role_id in held}
        new = [r for r in current if r not in managed] + sorted(granted)
    if set(new) == set(current):
        return False
    user.roles = ",".join(new)
    user.updated_at = datetime.now(UTC)
    logger.info("Discord role sync: user %s roles %s -> %s", user.id, current, new)
    return True


async def sync_all_users(db: AsyncSession) -> int:
    """Sync every user with a linked Discord id, and every user when « Invité » is mapped; returns how many changed."""
    mappings = list((await db.execute(select(DiscordRoleMapping))).scalars())
    if not mappings:
        return 0
    query = select(User).where(User.disabled.is_(False))
    if not any(m.discord_role_id == GUEST_ROLE_ID for m in mappings):
        query = query.where(User.discord_id.is_not(None))
    users = (await db.execute(query)).scalars()
    changed = 0
    for user in users:
        if await sync_user_roles(db, user, mappings):
            changed += 1
    if changed:
        await db.commit()
    return changed

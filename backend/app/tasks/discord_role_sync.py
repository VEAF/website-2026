"""APScheduler job: refresh the website roles that Discord roles grant."""

import logging

from app.database import AsyncSessionLocal
from app.services.discord_role_sync import sync_all_users

logger = logging.getLogger(__name__)


async def sync_discord_roles_job():
    """Hourly: a role gained or lost on Discord reaches the site without waiting for the next login."""
    try:
        async with AsyncSessionLocal() as db:
            changed = await sync_all_users(db)
    except Exception:
        logger.exception("Failed to sync the website roles from Discord")
        return
    if changed:
        logger.info("Discord role sync: %d user(s) changed", changed)

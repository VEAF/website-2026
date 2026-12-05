"""APScheduler job: link site accounts to their DCS player through Discord."""

import logging

from app.config import settings
from app.database import AsyncSessionLocal
from app.services.player_link import link_players_by_discord

logger = logging.getLogger(__name__)


async def link_players_job():
    """Hourly (and at startup): link the accounts the bot can match by Discord id."""
    if not settings.API_DCSSERVERBOT_URL:
        return
    try:
        async with AsyncSessionLocal() as db:
            report = await link_players_by_discord(db)
    except Exception:
        logger.exception("Failed to link players through Discord")
        return
    if report.bot_error:
        logger.warning(
            "DCSServerBot unreachable: account linking stopped after %d account(s), retried next pass", report.checked
        )
    if report.linked or report.taken:
        logger.info(
            "Account linking: %d checked, %d linked (%d new players), %d already taken, %d unknown to the bot",
            report.checked,
            report.linked,
            report.created,
            report.taken,
            report.unknown,
        )

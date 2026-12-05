"""Link site accounts to their DCS player through Discord.

The site knows the Discord id of the members who log in with Discord; DCSServerBot knows the Discord id
of the pilots who ran /linkme. For each account with a Discord id and no player, the bot gives the UCID,
and the account is linked to that player (created when the site does not know it yet).

An existing link is never replaced, and a player already linked to another account is left alone: the
admin page (admin_players.py) stays the way to settle those, and to link pilots who never ran /linkme.
"""

import logging
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.dcs import Player
from app.models.user import User
from app.services import dcsbot

logger = logging.getLogger(__name__)


@dataclass
class LinkReport:
    """What one pass did."""

    checked: int = 0
    linked: int = 0
    created: int = 0
    taken: int = 0
    unknown: int = 0
    bot_error: bool = False


def _parse_date(value: object) -> datetime | None:
    """The bot's "last seen" date, as an aware datetime (the bot writes naive UTC)."""
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def pick_latest_account(entries: list[dict], discord_id: str) -> dict | None:
    """The DCS account of this Discord id seen most recently; None when the bot knows none.

    Rows of another Discord id are ignored, should the bot ever answer them.
    """
    candidates = [
        e
        for e in entries
        if isinstance(e.get("ucid"), str)
        and e["ucid"]
        and (e.get("discord_id") is None or str(e.get("discord_id")) == discord_id)
    ]
    if not candidates:
        return None
    oldest = datetime.min.replace(tzinfo=UTC)
    return max(candidates, key=lambda e: _parse_date(e.get("date")) or oldest)


async def _link_one(db: AsyncSession, user: User, account: dict, report: LinkReport) -> None:
    ucid = account["ucid"]
    player = (await db.execute(select(Player).where(Player.ucid == ucid))).scalar_one_or_none()
    if player is None:
        nick = account.get("nick")
        player = Player(
            ucid=ucid,
            nickname=nick[:128] if isinstance(nick, str) and nick else None,
            last_join_at=_parse_date(account.get("date")),
        )
        db.add(player)
        await db.flush()
        report.created += 1
    else:
        owner = (
            (await db.execute(select(User).where(User.player_id == player.id, User.id != user.id))).scalars().first()
        )  # first(): nothing stops two accounts from sharing a player
        if owner is not None:
            logger.warning(
                "Player %s (UCID %s) of Discord account of user %s (%s) is already linked to user %s (%s): left as is",
                player.id,
                ucid,
                user.id,
                user.nickname,
                owner.id,
                owner.nickname,
            )
            report.taken += 1
            return
    user.player_id = player.id
    await db.commit()
    report.linked += 1
    logger.info("User %s (%s) linked to player %s (UCID %s) through Discord", user.id, user.nickname, player.id, ucid)


async def link_players_by_discord(db: AsyncSession) -> LinkReport:
    """One pass over the accounts with a Discord id and no player.

    The pass stops at the first bot error: the bot is most likely down, and every other call would wait
    for its timeout. The next pass tries again.
    """
    report = LinkReport()
    # plain values, not ORM objects: a rollback expires the objects of the session
    pending = (
        await db.execute(
            select(User.id, User.discord_id)
            .where(User.discord_id.is_not(None), User.discord_id != "", User.player_id.is_(None))
            .order_by(User.id)
        )
    ).all()
    for user_id, discord_id in pending:
        entries = await dcsbot.get_users_by_discord_id(discord_id)
        if entries is None:
            report.bot_error = True
            break
        report.checked += 1
        account = pick_latest_account(entries, discord_id)
        if account is None:
            report.unknown += 1
            continue
        user = await db.get(User, user_id)
        if user is None or user.player_id is not None:
            continue  # deleted or linked by an admin during the pass
        try:
            await _link_one(db, user, account, report)
        except IntegrityError:
            # another writer created this UCID in the meantime: the next pass links it
            await db.rollback()
            logger.warning(
                "Could not link user %s to UCID %s (concurrent write), retried next pass", user_id, account["ucid"]
            )
    return report

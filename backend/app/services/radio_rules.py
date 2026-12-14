"""Rules around radio messages that need the database or the frequency list: bans, send limit, guard frequencies."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.permissions import ROLE_RADIO, can_send_radio, radio_by_status
from app.models.radio import RadioBan, RadioMessage
from app.models.user import User

# Guard frequencies (AM): every SRS radio that watches the guard hears them, in red
GUARD_FREQUENCIES: dict[str, float] = {"uhf": 243.0, "vhf": 121.5}
# A frequency this close to a guard frequency is the guard
GUARD_TOLERANCE_MHZ = 0.001
_EPSILON = 1e-9


def is_guard(mhz: float) -> bool:
    return any(abs(mhz - g) <= GUARD_TOLERANCE_MHZ + _EPSILON for g in GUARD_FREQUENCIES.values())


def guard_frequencies(choice: str | None) -> list[float]:
    """The guard frequencies of a form choice: "uhf", "vhf", "both" or None."""
    if choice == "both":
        return list(GUARD_FREQUENCIES.values())
    return [GUARD_FREQUENCIES[choice]] if choice in GUARD_FREQUENCIES else []


def with_guard(frequencies: list[tuple[float, str]], choice: str | None) -> list[tuple[float, str]]:
    """`(mhz, modulation)` list plus the chosen guard frequencies in AM, each added only if not already there."""
    result = list(frequencies)
    for guard in guard_frequencies(choice):
        if not any(mod == "AM" and abs(mhz - guard) <= GUARD_TOLERANCE_MHZ + _EPSILON for mhz, mod in result):
            result.append((guard, "AM"))
    return result


def as_utc(value: datetime | None) -> datetime | None:
    """SQLite gives back naive datetimes: they are UTC."""
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=UTC)


def active_ban_clause(now: datetime) -> ColumnElement[bool]:
    """Not lifted, and for good or not yet over."""
    return RadioBan.lifted_at.is_(None) & or_(RadioBan.ends_at.is_(None), RadioBan.ends_at > now)


def ban_is_active(ban: RadioBan, now: datetime | None = None) -> bool:
    now = now or datetime.now(UTC)
    ends_at = as_utc(ban.ends_at)
    return ban.lifted_at is None and (ends_at is None or ends_at > now)


async def active_ban(db: AsyncSession, user_id: int) -> RadioBan | None:
    """The user's active radio ban, if any. An expired ban needs no cleanup: it simply stops matching."""
    query = (
        select(RadioBan)
        .where(RadioBan.user_id == user_id, active_ban_clause(datetime.now(UTC)))
        .order_by(RadioBan.id.desc())
        .limit(1)
    )
    return (await db.execute(query)).scalar_one_or_none()


async def may_send_radio(db: AsyncSession, user: User | None, *, private: bool) -> bool:
    """Whether the user may send radio messages now on a server, private or not: the server's rule or the role, and
    no active ban.

    The ban is only looked up for a non-admin who could send without it: the menu asks too, for every visitor.
    """
    if user is None:
        return False
    lookup = not user.is_admin and (user.has_role(ROLE_RADIO) or radio_by_status(user, private=private))
    return can_send_radio(user, banned=lookup and await active_ban(db, user.id) is not None, private=private)


async def banned_user_ids(db: AsyncSession, user_ids: set[int]) -> set[int]:
    if not user_ids:
        return set()
    query = select(RadioBan.user_id).where(RadioBan.user_id.in_(user_ids), active_ban_clause(datetime.now(UTC)))
    return set((await db.execute(query)).scalars())


async def sent_in_last_minute(db: AsyncSession, user_id: int) -> int:
    """Messages of the user in the log over the last 60 seconds, whatever the gateway answered (the message being sent
    included: it is logged before the count).

    Read from the database, not from memory: the count survives a backend restart.
    """
    since = datetime.now(UTC) - timedelta(minutes=1)
    query = select(func.count()).where(RadioMessage.user_id == user_id, RadioMessage.created_at >= since)
    return (await db.execute(query)).scalar_one()

"""Closing a site account, and merging two accounts of the same person.

A merge keeps one account and closes the other: what the closed account owns moves to the kept one, its Discord link
included. Nothing is deleted. Typical case: a member who logged in with a Discord whose email is not the site's got a
second account beside the one that holds their history.
"""

from dataclasses import dataclass, field
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import Base
from app.models.recruitment import RecruitmentEvent
from app.models.user import User, UserModule
from app.services.discord_role_sync import preview_sync

ROLE_USER = "ROLE_USER"
ROLES_MAX_LENGTH = 255  # User.roles

# One row per user and per this column (a database constraint, or the sense of the table): a row of the closed
# account moves only where the kept account has none, and stays on the closed one otherwise.
_ONE_PER = {
    "user_module": "module_id",
    "campaign_contact_note": "card_id",
    "event_vote": "event_id",
    "event_choice": "event_id",
    "notification": "event_id",
}


class MergeRefusedError(Exception):
    """These two accounts cannot be merged; the message is for the admin."""


@dataclass
class MergePlan:
    """What a merge does, computed before it is done."""

    status: int  # the kept account's status afterwards, before Discord's roles are read again (preview_discord)
    need_presentation: bool
    synced_roles: str  # the kept account's roles the Discord sync may take back
    discord_moves: bool
    player_moves: bool
    roles_added: list[str]  # given by hand to the closed account
    modules_raised: int  # modules both have, where the closed account's level is higher or the module active
    moved: dict[str, int] = field(default_factory=dict)  # table -> rows that move
    left: dict[str, int] = field(default_factory=dict)  # table -> rows that stay, the kept account having its own


@dataclass
class DiscordEffect:
    """What the sync that follows a merge does to the kept account, its Discord roles being read again."""

    status: int
    roles_gained: list[str]
    roles_lost: list[str]


def _split(roles: str) -> list[str]:
    return [r.strip() for r in roles.split(",") if r.strip()] if roles else []


def _user_columns():
    """Every column of the database that points at a user, so that a new table is never forgotten."""
    for table in Base.metadata.sorted_tables:
        for column in table.columns:
            if any(fk.column.table.name == "user" and fk.column.name == "id" for fk in column.foreign_keys):
                yield table, column


def _movable(table, column, keep: User, close: User):
    """The condition of the closed account's rows that move to the kept one."""
    condition = column == close.id
    one_per = _ONE_PER.get(table.name)
    if one_per:
        other = table.alias()
        taken = select(other.c[one_per]).where(other.c[column.name] == keep.id)
        condition &= table.c[one_per].not_in(taken)
    return condition


async def _shared_modules(db: AsyncSession, keep: User, close: User) -> list[tuple[UserModule, UserModule]]:
    """The modules both accounts have, where the closed one brings something: (kept row, closed row)."""
    rows = (await db.execute(select(UserModule).where(UserModule.user_id.in_([keep.id, close.id])))).scalars().all()
    kept = {m.module_id: m for m in rows if m.user_id == keep.id}
    return [
        (kept[m.module_id], m)
        for m in rows
        if m.user_id == close.id
        and m.module_id in kept
        and (m.level > kept[m.module_id].level or (m.active and not kept[m.module_id].active))
    ]


def _rank(user: User) -> int:
    """Guest, cadet, member, office: the office functions are not ordered between themselves."""
    return 3 if user.status in User.STATUSES_OFFICE else 2 if user.is_member else 1 if user.is_cadet else 0


def _merged_status(keep: User, close: User) -> int:
    """The higher status of the two; the kept account's at the same level."""
    return close.status if _rank(close) > _rank(keep) else keep.status


def _merged_need_presentation(keep: User, close: User) -> bool:
    if _rank(close) == _rank(keep):
        # Presented once, under either account
        return keep.need_presentation and close.need_presentation
    return close.need_presentation if _rank(close) > _rank(keep) else keep.need_presentation


async def preview_discord(db: AsyncSession, keep: User, close: User, plan: MergePlan) -> DiscordEffect | None:
    """What the sync after this merge would change; None without a linked Discord. Raises DiscordUnavailableError."""
    discord_id = keep.discord_id or close.discord_id
    if discord_id is None:
        return None
    roles = _split(keep.roles) + plan.roles_added
    status, after = await preview_sync(
        db, discord_id=discord_id, status=plan.status, roles=roles, synced_roles=plan.synced_roles
    )
    return DiscordEffect(
        status=status,
        roles_gained=[r for r in after if r not in roles],
        roles_lost=[r for r in roles if r not in after],
    )


async def plan_merge(db: AsyncSession, keep: User, close: User) -> MergePlan:
    """What merging `close` into `keep` would do; changes nothing. Raises MergeRefusedError."""
    if keep.id == close.id:
        raise MergeRefusedError("Choisissez deux comptes différents")
    if keep.disabled or close.disabled:
        raise MergeRefusedError("Un des deux comptes est désactivé")
    if keep.discord_id and close.discord_id:
        raise MergeRefusedError(
            "Les deux comptes sont liés à un Discord différent : ce sont peut-être deux personnes, le site ne les "
            "regroupe pas"
        )
    if keep.player_id and close.player_id and keep.player_id != close.player_id:
        raise MergeRefusedError(
            "Les deux comptes sont liés à un joueur DCS différent : retirez d'abord le lien en trop dans "
            "Administration > Joueurs"
        )

    synced = set(_split(close.discord_synced_roles))
    by_hand = [r for r in _split(close.roles) if r not in synced]
    missing = [r for r in _split(close.roles) if r not in _split(keep.roles) and r != ROLE_USER]
    plan = MergePlan(
        status=_merged_status(keep, close),
        need_presentation=_merged_need_presentation(keep, close),
        synced_roles=",".join(r for r in _split(keep.discord_synced_roles) if r not in by_hand),
        discord_moves=close.discord_id is not None,
        player_moves=close.player_id is not None and keep.player_id is None,
        roles_added=[r for r in missing if r not in synced],
        modules_raised=len(await _shared_modules(db, keep, close)),
    )
    if len(",".join(_split(keep.roles) + plan.roles_added)) > ROLES_MAX_LENGTH:
        raise MergeRefusedError("Les deux comptes ont trop de rôles à eux deux : retirez d'abord ceux en trop")

    for table, column in _user_columns():
        total = await db.scalar(select(func.count()).select_from(table).where(column == close.id))
        if not total:
            continue
        moved = await db.scalar(select(func.count()).select_from(table).where(_movable(table, column, keep, close)))
        if moved:
            plan.moved[table.name] = plan.moved.get(table.name, 0) + moved
        if total - moved:
            plan.left[table.name] = plan.left.get(table.name, 0) + total - moved
    return plan


async def merge_accounts(db: AsyncSession, keep: User, close: User, by: User) -> MergePlan:
    """Merge `close` into `keep`, then close it. The caller commits. Raises MergeRefusedError, nothing being changed."""
    plan = await plan_merge(db, keep, close)

    for kept, closed in await _shared_modules(db, keep, close):
        kept.level = max(kept.level, closed.level)
        kept.active = kept.active or closed.active
    await db.flush()
    for table, column in _user_columns():
        await db.execute(
            update(table).where(_movable(table, column, keep, close)).values({column.name: keep.id}),
            execution_options={"synchronize_session": False},
        )

    keep.status = plan.status
    keep.need_presentation = plan.need_presentation
    keep.discord_synced_roles = plan.synced_roles
    keep.cadet_flights += close.cadet_flights
    keep.sim_dcs = keep.sim_dcs or close.sim_dcs
    keep.sim_bms = keep.sim_bms or close.sim_bms
    if plan.roles_added:
        keep.roles = ",".join(_split(keep.roles) + plan.roles_added)

    discord_id, discord, player_id = close.discord_id, close.discord, close.player_id
    close.player_id = None
    disable_account(db, close, by, f"regroupé avec le compte {keep.nickname} (n° {keep.id})")
    await db.flush()  # discord_id is unique: the closed account lets go of it first
    if plan.discord_moves:
        keep.discord_id = discord_id
        keep.discord = discord
    if plan.player_moves:
        keep.player_id = player_id
    now = datetime.now(UTC)
    keep.updated_at = now
    note = f"compte {close.nickname} (n° {close.id}) regroupé ici le {now.strftime('%d/%m/%Y')} par {by.nickname}"
    keep.admin_comment = f"{keep.admin_comment}\n{note}" if keep.admin_comment else note
    await db.flush()
    return plan


def disable_account(db: AsyncSession, target: User, by: User, reason: str = "désactivé") -> None:
    """Close an account for good: no email, no credentials, no Discord, no role. The caller commits."""
    original_email = target.email
    now = datetime.now(UTC)

    target.disabled = True
    target.email = f"{uuid4()}@veaf.int"
    target.password = None
    target.password_request_token = None
    target.password_request_expired_at = None
    target.status = User.STATUS_UNKNOWN
    target.roles = ""
    target.discord_synced_roles = ""
    target.discord_id = None
    target.updated_at = now
    target.revoke_sessions()

    comment = f"compte {original_email} {reason} le {now.strftime('%d/%m/%Y')} par {by.nickname}"
    target.admin_comment = f"{target.admin_comment}\n{comment}" if target.admin_comment else comment

    # Audit trail
    db.add(
        RecruitmentEvent(
            type=RecruitmentEvent.TYPE_DISABLED,
            comment=f"compte {reason} par {by.nickname}"[:255],
            event_at=now,
            user_id=target.id,
            validator_id=by.id,
        )
    )

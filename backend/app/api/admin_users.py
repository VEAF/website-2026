from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import Select, case, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_admin
from app.database import get_db
from app.models.user import User
from app.schemas.user import AdminUserListOut, AdminUserOut, AdminUserUpdate, UserMergeOut
from app.services.accounts import (
    MergeRefusedError,
    disable_account,
    merge_accounts,
    plan_merge,
    preview_discord,
)
from app.services.discord_role_sync import sync_user_roles
from app.services.discord_roles import DiscordUnavailableError
from app.utils.table import Column, ColumnValuesOut, Filters, Table, ValuesOf

router = APIRouter(prefix="/admin/users", tags=["admin-users"])


def _build_admin_user_out(user: User) -> AdminUserOut:
    """Build an AdminUserOut DTO from a User model instance."""
    return AdminUserOut(
        id=user.id,
        email=user.email,
        nickname=user.nickname,
        roles=user.get_roles_list(),
        status=user.status,
        status_as_string=user.status_as_string,
        sim_dcs=user.sim_dcs,
        sim_bms=user.sim_bms,
        discord=user.discord,
        discord_linked=user.discord_id is not None,
        forum=user.forum,
        need_presentation=user.need_presentation,
        cadet_flights=user.cadet_flights,
        is_ready_to_promote=user.is_ready_to_promote,
        admin_comment=user.admin_comment,
        disabled=user.disabled,
        created_at=user.created_at,
        updated_at=user.updated_at,
    )


# every account has ROLE_USER, written down or not: the page does not show it, so an account with nothing else is an
# empty cell
_roles = func.replace("," + func.replace(User.roles, " ", "") + ",", ",ROLE_USER,", ",")

TABLE = Table(
    {
        "id": Column(User.id, "number"),
        "nickname": Column(User.nickname),
        "email": Column(User.email),
        "status": Column(
            User.status,
            "number",
            # a guest's number (9) is the highest, their place is below the cadets
            order=case(
                (User.status == User.STATUS_GUEST, 0), (User.status == User.STATUS_UNKNOWN, -1), else_=User.status
            ),
        ),
        "roles": Column(func.trim(_roles, ","), "list"),
        "discord": Column(User.discord),
        "discord_linked": Column(User.discord_id.is_not(None), "flag"),
        "sim_dcs": Column(User.sim_dcs, "flag"),
        "sim_bms": Column(User.sim_bms, "flag"),
        "created_at": Column(User.created_at, "date"),
        "disabled": Column(User.disabled, "flag"),
    },
    default="nickname",
    tie=User.id,
)


def _listed(search: str | None) -> Select:
    query = select(User)
    if search:
        pattern = f"%{search}%"
        query = query.where(or_(User.nickname.ilike(pattern), User.email.ilike(pattern)))
    return query


@router.get("", response_model=AdminUserListOut)
async def list_users(
    filters: Filters,
    search: str | None = Query(None),
    sort: str | None = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    query = _listed(search).where(*TABLE.where(filters))
    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar_one()

    result = await db.execute(query.order_by(*TABLE.order_by(sort)).offset(skip).limit(limit))
    return AdminUserListOut(items=[_build_admin_user_out(u) for u in result.scalars().all()], total=total)


@router.get("/values", response_model=ColumnValuesOut)
async def list_users_values(
    asked: ValuesOf,
    search: str | None = Query(None),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """The values of a column of the list, for its filter."""
    return await TABLE.values(db, _listed(search), asked)


@router.get("/{user_id}", response_model=AdminUserOut)
async def get_user(
    user_id: int,
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utilisateur non trouvé")
    return _build_admin_user_out(target)


@router.put("/{user_id}", response_model=AdminUserOut)
async def update_user(
    user_id: int,
    data: AdminUserUpdate,
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utilisateur non trouvé")

    if data.status not in User.STATUSES:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Statut invalide")

    target.email = data.email
    target.nickname = data.nickname
    target.roles = ",".join(data.roles) if data.roles else ""
    # A role the admin removes is no longer the Discord sync's: given back by hand later, the sync must not take it
    target.discord_synced_roles = ",".join(r for r in target.discord_synced_roles.split(",") if r and r in data.roles)
    target.status = data.status
    target.discord = data.discord
    target.forum = data.forum
    target.sim_dcs = data.sim_dcs
    target.sim_bms = data.sim_bms
    target.need_presentation = data.need_presentation
    target.admin_comment = data.admin_comment
    target.updated_at = datetime.now(UTC)

    try:
        await db.commit()
        await db.refresh(target)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Un utilisateur avec cet email ou ce pseudo existe déjà",
        )

    return _build_admin_user_out(target)


@router.post("/{user_id}/disable", response_model=AdminUserOut)
async def disable_user(
    user_id: int,
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    if user.id == user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vous ne pouvez pas désactiver votre propre compte",
        )

    target = await db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utilisateur non trouvé")

    if target.disabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ce compte est déjà désactivé",
        )

    disable_account(db, target, user)
    await db.commit()
    await db.refresh(target)

    return _build_admin_user_out(target)


async def _accounts_to_merge(
    db: AsyncSession, user_id: int, other_id: int, admin: User, *, lock: bool = False
) -> tuple[User, User]:
    """The kept account and the one to close."""
    if other_id == admin.id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="C'est votre propre compte qui serait fermé : gardez-le, ou demandez à un autre administrateur",
        )
    query = select(User).where(User.id.in_([user_id, other_id])).order_by(User.id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    rows = await db.execute(query)
    found = {u.id: u for u in rows.scalars()}
    if user_id not in found or other_id not in found:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utilisateur non trouvé")
    return found[user_id], found[other_id]


@router.get("/{user_id}/merge/{other_id}", response_model=UserMergeOut)
async def preview_merge(
    user_id: int, other_id: int, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    """What merging the account `other_id` into `user_id` would do; changes nothing."""
    keep, close = await _accounts_to_merge(db, user_id, other_id, user)
    try:
        plan = await plan_merge(db, keep, close)
    except MergeRefusedError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    effect, unread = None, False
    try:
        effect = await preview_discord(db, keep, close, plan)
    except DiscordUnavailableError:
        unread = True
    return UserMergeOut(
        keep=_build_admin_user_out(keep),
        close=_build_admin_user_out(close),
        status_after=User.STATUSES[effect.status if effect else plan.status],
        discord_moves=plan.discord_moves,
        player_moves=plan.player_moves,
        roles_added=plan.roles_added,
        roles_gained=effect.roles_gained if effect else [],
        roles_lost=effect.roles_lost if effect else [],
        discord_unread=unread,
        modules_raised=plan.modules_raised,
        moved=plan.moved,
        left=plan.left,
    )


@router.post("/{user_id}/merge/{other_id}", response_model=AdminUserOut)
async def merge_users(
    user_id: int, other_id: int, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    """Merge the account `other_id` into `user_id`, and close it; returns the kept account."""
    keep, close = await _accounts_to_merge(db, user_id, other_id, user, lock=True)
    try:
        await merge_accounts(db, keep, close, user)
    except MergeRefusedError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    await db.commit()
    # The merge holds whatever Discord answers: the hourly sync tries again
    if await sync_user_roles(db, keep):
        await db.commit()
    await db.refresh(keep)
    return _build_admin_user_out(keep)

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.dependencies import require_admin
from app.database import get_db
from app.models.calendar import CalendarEvent
from app.models.module import Module
from app.models.user import User
from app.schemas.calendar import AdminEventListOut, AdminEventOut, EventDetailOut
from app.services.event_view import DETAIL_OPTIONS, event_detail_out
from app.utils.table import Column, ColumnValuesOut, Filters, Table, ValuesOf, nickname_of

router = APIRouter(prefix="/admin/events", tags=["admin-events"])


def _build_admin_event_out(event: CalendarEvent) -> AdminEventOut:
    """Build an AdminEventOut DTO from a CalendarEvent model instance."""
    return AdminEventOut(
        id=event.id,
        title=event.title,
        start_date=event.start_date,
        end_date=event.end_date,
        type=event.type,
        type_as_string=event.type_as_string,
        type_color=event.type_color,
        sim_dcs=event.sim_dcs,
        sim_bms=event.sim_bms,
        registration=event.registration,
        deleted=event.deleted,
        deleted_at=event.deleted_at,
        owner_id=event.owner_id,
        owner_nickname=event.owner.nickname if event.owner else None,
        map_name=event.map.name if event.map else None,
        created_at=event.created_at,
        updated_at=event.updated_at,
    )


TABLE = Table(
    {
        "start_date": Column(CalendarEvent.start_date, "date"),
        "end_date": Column(CalendarEvent.end_date, "date"),
        "title": Column(CalendarEvent.title),
        "type": Column(CalendarEvent.type, "number"),
        "sim_dcs": Column(CalendarEvent.sim_dcs, "flag"),
        "sim_bms": Column(CalendarEvent.sim_bms, "flag"),
        "map": Column(select(Module.name).where(Module.id == CalendarEvent.map_id).scalar_subquery()),
        "owner": Column(nickname_of(CalendarEvent.owner_id)),
        "deleted": Column(CalendarEvent.deleted, "flag"),
    },
    default="-start_date",
    tie=CalendarEvent.id,
)


def _listed(search: str | None) -> Select:
    query = select(CalendarEvent)
    return query.where(CalendarEvent.title.ilike(f"%{search}%")) if search else query


@router.get("", response_model=AdminEventListOut)
async def list_events(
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

    result = await db.execute(
        query.options(selectinload(CalendarEvent.owner), selectinload(CalendarEvent.map))
        .order_by(*TABLE.order_by(sort))
        .offset(skip)
        .limit(limit)
    )
    return AdminEventListOut(items=[_build_admin_event_out(e) for e in result.scalars().all()], total=total)


@router.get("/values", response_model=ColumnValuesOut)
async def list_events_values(
    asked: ValuesOf,
    search: str | None = Query(None),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """The values of a column of the list, for its filter."""
    return await TABLE.values(db, _listed(search), asked)


@router.get("/{event_id}", response_model=EventDetailOut)
async def get_event(
    event_id: int,
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(CalendarEvent)
        .where(CalendarEvent.id == event_id)
        .options(*DETAIL_OPTIONS)
    )
    event = result.scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Événement non trouvé")

    return event_detail_out(event)


@router.patch("/{event_id}/restore", response_model=AdminEventOut)
async def restore_event(
    event_id: int,
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(CalendarEvent)
        .where(CalendarEvent.id == event_id)
        .options(selectinload(CalendarEvent.owner), selectinload(CalendarEvent.map))
    )
    event = result.scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Événement non trouvé")
    if not event.deleted:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="L'événement n'est pas supprimé")

    event.deleted = False
    event.deleted_at = None
    event.updated_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(event)

    return _build_admin_event_out(event)

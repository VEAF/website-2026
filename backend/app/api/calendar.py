from datetime import UTC, date, datetime, time

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.dependencies import get_current_user
from app.auth.permissions import can_add_event, can_choose_event, can_delete_event, can_edit_event, can_vote_event
from app.database import get_db
from app.models.calendar import CalendarEvent, Choice, Notification, Vote
from app.models.module import Module
from app.models.user import User
from app.schemas.calendar import (
    ChoiceCreate,
    ChoiceOut,
    ChoiceUpdate,
    EventCreate,
    EventDetailOut,
    EventListOut,
    EventUpdate,
    TaskOut,
    VoteCreate,
    VoteOut,
)
from app.services.calendar import clone_event
from app.services.event_view import DETAIL_OPTIONS, choice_out, event_detail_out, event_list_out

router = APIRouter(prefix="/calendar", tags=["calendar"])


@router.get("/tasks", response_model=list[TaskOut])
async def list_tasks():
    return [TaskOut(value=value, label=label, icon=Choice.TASK_ICONS[value]) for value, label in Choice.TASKS.items()]


@router.get("/events", response_model=list[EventListOut])
async def list_events(
    from_date: date | None = Query(None),
    to_date: date | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    query = select(CalendarEvent).where(CalendarEvent.deleted == False)  # noqa: E712

    if from_date:
        dt_from = datetime.combine(from_date, time.min, tzinfo=UTC)
        query = query.where(CalendarEvent.end_date >= dt_from)

    if to_date:
        dt_to = datetime.combine(to_date, time.max, tzinfo=UTC)
        query = query.where(CalendarEvent.start_date <= dt_to)

    query = query.options(selectinload(CalendarEvent.owner)).order_by(CalendarEvent.start_date)
    result = await db.execute(query)
    events = result.scalars().all()

    return [event_list_out(e) for e in events]


@router.get("/my-events", response_model=list[EventListOut])
async def my_events(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    now = datetime.now(UTC)
    query = (
        select(CalendarEvent)
        .join(Vote, Vote.event_id == CalendarEvent.id)
        .where(
            CalendarEvent.deleted == False,  # noqa: E712
            Vote.user_id == user.id,
            or_(Vote.vote == True, Vote.vote.is_(None)),  # noqa: E712
            CalendarEvent.start_date >= now,
        )
        .options(selectinload(CalendarEvent.owner))
        .order_by(CalendarEvent.start_date)
        .limit(5)
    )
    result = await db.execute(query)
    events = result.scalars().all()

    return [event_list_out(e) for e in events]


@router.get("/events/{event_id}", response_model=EventDetailOut)
async def get_event(event_id: int, db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(CalendarEvent)
        .where(CalendarEvent.id == event_id, CalendarEvent.deleted == False)  # noqa: E712
        .options(*DETAIL_OPTIONS)
    )
    event = result.scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)

    return event_detail_out(event)


@router.post("/events", response_model=EventDetailOut, status_code=status.HTTP_201_CREATED)
async def create_event(data: EventCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if not can_add_event(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    now = datetime.now(UTC)
    event = CalendarEvent(
        title=data.title,
        start_date=data.start_date,
        end_date=data.end_date,
        type=data.type,
        sim_dcs=data.sim_dcs,
        sim_bms=data.sim_bms,
        description=data.description,
        restrictions=",".join(str(r) for r in data.restrictions) if data.restrictions else None,
        registration=data.registration,
        ato=data.ato,
        repeat_event=data.repeat_event,
        map_id=data.map_id,
        server_id=data.server_id,
        image_id=data.image_id,
        owner_id=user.id,
        created_at=now,
        updated_at=now,
    )
    # before the event is in the session: setting them afterwards would read the former ones, which fails in async
    if data.module_ids:
        result = await db.execute(select(Module).where(Module.id.in_(data.module_ids)))
        event.modules = list(result.scalars().all())
    db.add(event)
    await db.commit()
    await db.refresh(event)

    return await get_event(event.id, db)


@router.put("/events/{event_id}", response_model=EventDetailOut)
async def update_event(
    event_id: int, data: EventUpdate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    result = await db.execute(
        select(CalendarEvent).where(CalendarEvent.id == event_id).options(selectinload(CalendarEvent.modules))
    )
    event = result.scalar_one_or_none()
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    if not can_edit_event(user, event):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    event.title = data.title
    event.start_date = data.start_date
    event.end_date = data.end_date
    event.type = data.type
    event.sim_dcs = data.sim_dcs
    event.sim_bms = data.sim_bms
    event.description = data.description
    event.restrictions = ",".join(str(r) for r in data.restrictions) if data.restrictions else None
    event.registration = data.registration
    event.ato = data.ato
    event.repeat_event = data.repeat_event
    event.map_id = data.map_id
    event.server_id = data.server_id
    event.image_id = data.image_id
    event.debrief = data.debrief
    event.updated_at = datetime.now(UTC)

    if data.module_ids:
        mod_result = await db.execute(select(Module).where(Module.id.in_(data.module_ids)))
        event.modules = list(mod_result.scalars().all())
    else:
        event.modules = []

    await db.commit()
    return await get_event(event_id, db)


@router.delete("/events/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_event(event_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    event = await db.get(CalendarEvent, event_id)
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    if not can_delete_event(user, event):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    event.deleted = True
    event.deleted_at = datetime.now(UTC)
    event.updated_at = datetime.now(UTC)
    await db.commit()


@router.post("/events/{event_id}/copy", response_model=EventDetailOut, status_code=status.HTTP_201_CREATED)
async def copy_event(event_id: int, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    if not can_add_event(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    result = await db.execute(
        select(CalendarEvent).where(CalendarEvent.id == event_id).options(selectinload(CalendarEvent.modules))
    )
    source = result.scalar_one_or_none()
    if source is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)

    new_event = clone_event(
        source,
        start_date=source.start_date,
        end_date=source.end_date,
        owner_id=user.id,
        repeat_event=CalendarEvent.REPEAT_NONE,
    )

    db.add(new_event)
    await db.commit()
    await db.refresh(new_event)

    return await get_event(new_event.id, db)


@router.post("/events/{event_id}/vote", response_model=VoteOut)
async def vote_event(
    event_id: int, data: VoteCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    event = await db.get(CalendarEvent, event_id)
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    if not can_vote_event(user, event):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    # Upsert vote
    result = await db.execute(select(Vote).where(Vote.event_id == event_id, Vote.user_id == user.id))
    vote = result.scalar_one_or_none()

    now = datetime.now(UTC)
    if vote:
        vote.vote = data.vote
        vote.comment = data.comment
        vote.updated_at = now
    else:
        vote = Vote(
            event_id=event_id, user_id=user.id, vote=data.vote, comment=data.comment, created_at=now, updated_at=now
        )
        db.add(vote)

    await db.commit()
    await db.refresh(vote)

    return VoteOut(
        id=vote.id,
        user_id=vote.user_id,
        user_nickname=user.nickname,
        vote=vote.vote,
        comment=vote.comment,
        created_at=vote.created_at,
    )


@router.post("/events/{event_id}/choices", response_model=ChoiceOut)
async def add_choice(
    event_id: int, data: ChoiceCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    event = await db.get(CalendarEvent, event_id)
    if event is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    if not can_choose_event(user, event):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    now = datetime.now(UTC)
    choice = Choice(
        event_id=event_id,
        user_id=user.id,
        module_id=data.module_id,
        task=data.task,
        priority=data.priority,
        comment=data.comment,
        created_at=now,
        updated_at=now,
    )
    db.add(choice)
    await db.commit()
    await db.refresh(choice, ["user", "module"])
    return choice_out(choice)


@router.put("/choices/{choice_id}", response_model=ChoiceOut)
async def update_choice(
    choice_id: int, data: ChoiceUpdate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    choice = await db.get(Choice, choice_id)
    if choice is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    if choice.user_id != user.id and not user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    if data.module_id is not None:
        choice.module_id = data.module_id
    if data.task is not None:
        choice.task = data.task
    if data.priority is not None:
        choice.priority = data.priority
    if data.comment is not None:
        choice.comment = data.comment

    choice.updated_at = datetime.now(UTC)
    await db.commit()
    await db.refresh(choice, ["user", "module"])
    return choice_out(choice)


@router.delete("/choices/{choice_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_choice(
    choice_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    choice = await db.get(Choice, choice_id)
    if choice is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    if choice.user_id != user.id and not user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    event = await db.get(CalendarEvent, choice.event_id)
    if event and not can_choose_event(user, event):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN)

    await db.delete(choice)
    await db.commit()


@router.post("/mark-all-viewed")
async def mark_all_viewed(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(Notification).where(Notification.user_id == user.id, Notification.read_at.is_(None))
    )
    notifications = result.scalars().all()
    now = datetime.now(UTC)
    for n in notifications:
        n.read_at = now
    await db.commit()
    return {"detail": f"Marked {len(notifications)} notifications as read"}

"""What the site shows of a calendar event, for the calendar and for its administration."""

from sqlalchemy.orm import selectinload

from app.models.calendar import CalendarEvent, Choice, Flight, Slot, Vote
from app.models.module import Module
from app.schemas.calendar import ChoiceOut, EventDetailOut, EventListOut, FlightOut, SlotOut, VoteOut

# What `event_detail_out` reads: a query that feeds it loads them all
DETAIL_OPTIONS = (
    selectinload(CalendarEvent.owner),
    selectinload(CalendarEvent.votes).selectinload(Vote.user),
    selectinload(CalendarEvent.choices).selectinload(Choice.user),
    selectinload(CalendarEvent.choices).selectinload(Choice.module),
    selectinload(CalendarEvent.flights).selectinload(Flight.aircraft),
    selectinload(CalendarEvent.flights).selectinload(Flight.slots).selectinload(Slot.user),
    selectinload(CalendarEvent.modules),
    selectinload(CalendarEvent.map).selectinload(Module.image_header),
    selectinload(CalendarEvent.image),
    selectinload(CalendarEvent.server),
)


def event_list_out(event: CalendarEvent) -> EventListOut:
    """Expects event.owner to be loaded."""
    return EventListOut(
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
        owner_nickname=event.owner.nickname if event.owner else None,
    )


def choice_out(choice: Choice) -> ChoiceOut:
    """Expects choice.user and choice.module to be loaded."""
    return ChoiceOut(
        id=choice.id,
        user_id=choice.user_id,
        user_nickname=choice.user.nickname,
        module_id=choice.module_id,
        module_name=choice.module.name if choice.module else None,
        module_type=choice.module.type if choice.module else None,
        task=choice.task,
        task_as_string=choice.task_as_string,
        priority=choice.priority,
        comment=choice.comment,
    )


def event_detail_out(event: CalendarEvent) -> EventDetailOut:
    """Expects the event to be loaded with DETAIL_OPTIONS."""
    restrictions = event.get_restrictions_list()
    return EventDetailOut(
        **event_list_out(event).model_dump(),
        description=event.description,
        restrictions=restrictions,
        ato=event.ato,
        debrief=event.debrief,
        repeat_event=event.repeat_event,
        deleted=event.deleted,
        map_id=event.map_id,
        map_name=event.map.name if event.map else None,
        map_image_header_uuid=event.map.image_header.uuid if event.map and event.map.image_header else None,
        server_id=event.server_id,
        server_name=event.server.name if event.server else None,
        image_id=event.image_id,
        image_uuid=event.image.uuid if event.image else None,
        owner_id=event.owner_id,
        module_ids=[m.id for m in event.modules],
        module_names=[m.name for m in event.modules],
        restriction_labels=[CalendarEvent.RESTRICTIONS.get(r, "inconnu") for r in restrictions],
        votes=[
            VoteOut(
                id=v.id,
                user_id=v.user_id,
                user_nickname=v.user.nickname,
                vote=v.vote,
                comment=v.comment,
                created_at=v.created_at,
            )
            for v in event.votes
        ],
        choices=[choice_out(c) for c in event.choices],
        flights=[
            FlightOut(
                id=f.id,
                name=f.name,
                mission=f.mission,
                aircraft_id=f.aircraft_id,
                aircraft_name=f.aircraft.name if f.aircraft else None,
                nb_slots=f.nb_slots,
                slots=[
                    SlotOut(
                        id=s.id,
                        user_id=s.user_id,
                        user_nickname=s.user.nickname if s.user else None,
                        username=s.username,
                    )
                    for s in f.slots
                ],
            )
            for f in event.flights
        ],
    )

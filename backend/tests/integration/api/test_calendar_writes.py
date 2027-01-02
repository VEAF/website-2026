"""Integration tests for the calendar: events written, copied and deleted, votes, aircraft choices."""

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.calendar import CalendarEvent, Choice, Flight, Notification, Slot, Vote
from app.models.module import Module
from app.models.user import User
from tests.factories import AdminFactory, EventFactory, FileFactory, ModuleFactory, ServerFactory, UserFactory


async def _add(db: AsyncSession, obj):
    db.add(obj)
    await db.commit()
    await db.refresh(obj)
    return obj


def _auth(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _open_event(db: AsyncSession, owner: User, **fields) -> CalendarEvent:
    """An event members may still register to."""
    start = datetime.now(UTC) + timedelta(days=1)
    event = EventFactory.build(owner_id=owner.id, start_date=start, end_date=start + timedelta(hours=2), **fields)
    db.add(event)
    await db.commit()  # not read again: SQLite would give its dates back without their time zone
    return event


def _payload(**fields) -> dict:
    return {
        "title": "Soirée CAS",
        "start_date": "2027-03-15T20:00:00Z",
        "end_date": "2027-03-15T22:00:00Z",
        "type": CalendarEvent.EVENT_TYPE_TRAINING,
        "sim_dcs": True,
        "registration": True,
        "restrictions": [CalendarEvent.RESTRICTION_CADET, CalendarEvent.RESTRICTION_MEMBER],
        **fields,
    }


@pytest.mark.asyncio
async def test_event_detail_holds_everything_the_page_shows(client: AsyncClient, db_session: AsyncSession):
    # GIVEN an event with a map, a server, an image, a vote, a choice and a flight
    owner = await _add(db_session, AdminFactory.build())
    pilot = await _add(db_session, UserFactory.build())
    header = await _add(db_session, FileFactory.build())
    image = await _add(db_session, FileFactory.build())
    theatre = await _add(db_session, ModuleFactory.build(type=Module.TYPE_MAP, image_header_id=header.id))
    aircraft = await _add(db_session, ModuleFactory.build())
    server = await _add(db_session, ServerFactory.build())
    event = await _open_event(
        db_session, owner, map_id=theatre.id, server_id=server.id, image_id=image.id, restrictions="1,2"
    )
    vote = await _add(db_session, Vote(event_id=event.id, user_id=pilot.id, vote=True))
    choice = await _add(
        db_session,
        Choice(event_id=event.id, user_id=pilot.id, module_id=aircraft.id, task=Choice.TASK_CAS, comment="Maverick"),
    )
    flight = await _add(db_session, Flight(event_id=event.id, name="Dodge", aircraft_id=aircraft.id, nb_slots=2))
    taken = await _add(db_session, Slot(flight_id=flight.id, user_id=pilot.id))
    guest = await _add(db_session, Slot(flight_id=flight.id, username="Invité"))
    event_id = event.id
    db_session.expire_all()

    # WHEN
    public = await client.get(f"/api/calendar/events/{event_id}")
    admin = await client.get(f"/api/admin/events/{event_id}", headers=_auth(owner))

    # THEN
    assert public.status_code == admin.status_code == 200
    data = public.json()
    assert data["owner_nickname"] == owner.nickname
    assert (data["map_name"], data["map_image_header_uuid"]) == (theatre.name, header.uuid)
    assert (data["server_name"], data["image_uuid"]) == (server.name, image.uuid)
    assert data["restrictions"] == [1, 2]
    assert data["restriction_labels"] == [CalendarEvent.RESTRICTIONS[1], CalendarEvent.RESTRICTIONS[2]]
    assert [(v["id"], v["user_nickname"], v["vote"]) for v in data["votes"]] == [(vote.id, pilot.nickname, True)]
    assert data["choices"] == [
        {
            "id": choice.id,
            "user_id": pilot.id,
            "user_nickname": pilot.nickname,
            "module_id": aircraft.id,
            "module_name": aircraft.name,
            "module_type": aircraft.type,
            "task": Choice.TASK_CAS,
            "task_as_string": "CAS / Strike",
            "priority": 1,
            "comment": "Maverick",
        }
    ]
    assert [(f["name"], f["aircraft_name"], f["nb_slots"]) for f in data["flights"]] == [("Dodge", aircraft.name, 2)]
    assert sorted((s["id"], s["user_nickname"], s["username"]) for s in data["flights"][0]["slots"]) == [
        (taken.id, pilot.nickname, None),
        (guest.id, None, "Invité"),
    ]
    without_header = lambda d: {k: v for k, v in d.items() if k != "map_image_header_uuid"}  # noqa: E731
    assert without_header(admin.json()) == without_header(data)


@pytest.mark.asyncio
async def test_a_member_writes_an_event_then_changes_it(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    member = await _add(db_session, UserFactory.build())
    hornet = await _add(db_session, ModuleFactory.build())
    viper = await _add(db_session, ModuleFactory.build())

    # WHEN
    created = await client.post("/api/calendar/events", json=_payload(module_ids=[hornet.id]), headers=_auth(member))

    # THEN
    assert created.status_code == 201
    event = created.json()
    assert (event["title"], event["owner_id"], event["restrictions"]) == ("Soirée CAS", member.id, [1, 2])
    assert event["module_names"] == [hornet.name]

    # WHEN
    changed = await client.put(
        f"/api/calendar/events/{event['id']}",
        json=_payload(title="Soirée SEAD", restrictions=[], module_ids=[viper.id], debrief="Bien volé"),
        headers=_auth(member),
    )

    # THEN
    assert changed.status_code == 200
    event = changed.json()
    assert (event["title"], event["restrictions"], event["debrief"]) == ("Soirée SEAD", [], "Bien volé")
    assert event["module_names"] == [viper.name]

    # WHEN no module is given THEN the event has none left
    changed = await client.put(f"/api/calendar/events/{event['id']}", json=_payload(), headers=_auth(member))
    assert changed.json()["module_names"] == []


@pytest.mark.asyncio
async def test_who_may_write_change_copy_and_delete_an_event(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    owner = await _add(db_session, UserFactory.build())
    other = await _add(db_session, UserFactory.build())
    cadet = await _add(db_session, UserFactory.build(status=User.STATUS_CADET))
    event = await _open_event(db_session, owner)
    url = f"/api/calendar/events/{event.id}"

    # THEN a cadet writes none, another member changes none
    assert (await client.post("/api/calendar/events", json=_payload(), headers=_auth(cadet))).status_code == 403
    assert (await client.post(f"{url}/copy", headers=_auth(cadet))).status_code == 403
    assert (await client.put(url, json=_payload(), headers=_auth(other))).status_code == 403
    assert (await client.delete(url, headers=_auth(other))).status_code == 403
    for method, path in (("put", ""), ("delete", ""), ("post", "/copy")):
        body = {"json": _payload()} if method == "put" else {}
        answer = await client.request(method, f"/api/calendar/events/999999{path}", headers=_auth(owner), **body)
        assert answer.status_code == 404

    # WHEN the owner deletes it THEN it is kept, hidden
    assert (await client.delete(url, headers=_auth(owner))).status_code == 204
    await db_session.refresh(event)
    assert event.deleted is True
    assert event.deleted_at is not None
    assert (await client.get(url)).status_code == 404


@pytest.mark.asyncio
async def test_my_events_are_the_next_ones_not_refused(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = await _add(db_session, UserFactory.build())
    yes = await _open_event(db_session, user, title="Oui")
    maybe = await _open_event(db_session, user, title="Peut-être")
    no = await _open_event(db_session, user, title="Non")
    await _open_event(db_session, user, title="Sans réponse")
    past = await _add(db_session, EventFactory.build(owner_id=user.id, start_date=datetime(2026, 1, 1, tzinfo=UTC)))
    for event, vote in ((yes, True), (maybe, None), (no, False), (past, True)):
        await _add(db_session, Vote(event_id=event.id, user_id=user.id, vote=vote))

    # WHEN
    response = await client.get("/api/calendar/my-events", headers=_auth(user))

    # THEN
    assert response.status_code == 200
    assert [(e["title"], e["owner_nickname"]) for e in response.json()] == [
        ("Oui", user.nickname),
        ("Peut-être", user.nickname),
    ]


@pytest.mark.asyncio
async def test_a_second_vote_replaces_the_first(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = await _add(db_session, UserFactory.build())
    event = await _open_event(db_session, user)
    url = f"/api/calendar/events/{event.id}/vote"

    # WHEN
    first = await client.post(url, json={"vote": True}, headers=_auth(user))
    second = await client.post(url, json={"vote": False}, headers=_auth(user))

    # THEN
    assert (first.json()["vote"], second.json()["vote"]) == (True, False)
    assert first.json()["id"] == second.json()["id"]
    assert second.json()["user_nickname"] == user.nickname


@pytest.mark.asyncio
async def test_no_vote_nor_choice_without_registration(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = await _add(db_session, UserFactory.build())
    aircraft = await _add(db_session, ModuleFactory.build())
    event = await _open_event(db_session, user, registration=False)

    # WHEN
    vote = await client.post(f"/api/calendar/events/{event.id}/vote", json={"vote": True}, headers=_auth(user))
    choice = await client.post(
        f"/api/calendar/events/{event.id}/choices", json={"module_id": aircraft.id, "priority": 1}, headers=_auth(user)
    )

    # THEN
    assert (vote.status_code, choice.status_code) == (403, 403)


@pytest.mark.asyncio
async def test_a_pilot_s_choice_from_the_first_to_the_last_click(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    pilot = await _add(db_session, UserFactory.build())
    other = await _add(db_session, UserFactory.build())
    hornet = await _add(db_session, ModuleFactory.build())
    viper = await _add(db_session, ModuleFactory.build())
    event = await _open_event(db_session, other)

    # WHEN
    added = await client.post(
        f"/api/calendar/events/{event.id}/choices",
        json={"module_id": hornet.id, "task": Choice.TASK_CAP, "priority": 1, "comment": "Fox 3"},
        headers=_auth(pilot),
    )

    # THEN
    assert added.status_code == 200
    choice = added.json()
    assert (choice["user_nickname"], choice["module_name"], choice["task_as_string"]) == (
        pilot.nickname,
        hornet.name,
        "CAP",
    )

    # WHEN only the aircraft changes THEN the rest stays
    url = f"/api/calendar/choices/{choice['id']}"
    changed = await client.put(url, json={"module_id": viper.id}, headers=_auth(pilot))
    assert changed.json() == {**choice, "module_id": viper.id, "module_name": viper.name}

    # THEN nobody else touches it
    assert (await client.put(url, json={"priority": 2}, headers=_auth(other))).status_code == 403
    assert (await client.delete(url, headers=_auth(other))).status_code == 403
    assert (await client.put("/api/calendar/choices/999999", json={}, headers=_auth(pilot))).status_code == 404
    assert (await client.delete("/api/calendar/choices/999999", headers=_auth(pilot))).status_code == 404

    # WHEN
    assert (await client.delete(url, headers=_auth(pilot))).status_code == 204
    assert (await db_session.execute(select(Choice))).scalars().all() == []


@pytest.mark.asyncio
async def test_a_choice_an_admin_changes_keeps_its_pilot_s_name(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    pilot = await _add(db_session, UserFactory.build())
    admin = await _add(db_session, AdminFactory.build())
    aircraft = await _add(db_session, ModuleFactory.build())
    event = await _open_event(db_session, pilot)
    choice = await _add(db_session, Choice(event_id=event.id, user_id=pilot.id, module_id=aircraft.id))

    # WHEN
    response = await client.put(f"/api/calendar/choices/{choice.id}", json={"priority": 2}, headers=_auth(admin))

    # THEN
    assert response.status_code == 200
    assert (response.json()["user_id"], response.json()["user_nickname"]) == (pilot.id, pilot.nickname)


@pytest.mark.asyncio
async def test_tasks_and_notifications(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = await _add(db_session, UserFactory.build())
    event = await _open_event(db_session, user)
    notification = await _add(db_session, Notification(event_id=event.id, user_id=user.id))

    # WHEN
    tasks = await client.get("/api/calendar/tasks")
    read = await client.post("/api/calendar/mark-all-viewed", headers=_auth(user))

    # THEN
    assert [t["label"] for t in tasks.json()] == list(Choice.TASKS.values())
    assert read.status_code == 200
    await db_session.refresh(notification)
    assert notification.read_at is not None

"""The SITAC's recording from the map (VMCT FEAT-SITAC-FLIGHT-RECORDING 02): who may do what (D8), the master switch
logged (D3), the schedules (D6), the per-server setting (D1), and a zone drawn on the map going into the recording."""

from datetime import UTC, datetime

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.auth.jwt import create_access_token
from app.models.sitac_recording import SitacRecording, SitacRecordingLog, SitacRecordingSchedule
from app.models.user import User
from app.services import sitac_recorder, sitac_store
from app.services.discord_role_sync import MAPPABLE_ROLES
from tests.factories import AdminFactory, UserFactory
from tests.sitac_harness import KEY, Harness, recorded_server

RECORDER = "ROLE_USER,ROLE_SITAC_RECORDER"
BUFFER = "ROLE_USER,ROLE_SITAC_BUFFER"
RECORDINGS_ADMIN = "ROLE_USER,ROLE_SITAC_RECORDINGS_ADMIN"


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _user(db, roles: str, factory=UserFactory) -> User:
    user = factory.build(roles=roles, status=User.STATUS_MEMBER)
    db.add(user)
    await db.commit()
    return user


@pytest.fixture
async def server(db_session):
    return await recorded_server(db_session)


@pytest.fixture
async def harness(db_session, tmp_path, server):
    harness = Harness(db_session, tmp_path / "sitac")
    sitac_recorder.set_recorder(harness.recorder)
    yield harness
    sitac_recorder.set_recorder(None)


def test_the_three_roles_are_mappable_to_discord():
    # GIVEN the three recording roles
    roles = ("ROLE_SITAC_RECORDER", "ROLE_SITAC_BUFFER", "ROLE_SITAC_RECORDINGS_ADMIN")

    # WHEN / THEN each can be mapped to a Discord role
    for role in roles:
        assert role in MAPPABLE_ROLES


async def test_everyone_sees_the_red_dot_and_nothing_else(client: AsyncClient, harness, db_session):
    # GIVEN a member recording the server
    member = await _user(db_session, RECORDER)
    await harness.recorder.start_recorder((await recorded_id(db_session)), member, None, None)

    # WHEN an anonymous visitor asks for the status
    resp = await client.get("/api/sitac-recording/status", params={"key": KEY})

    # THEN he sees the red dot, and nothing else
    assert resp.status_code == 200
    body = resp.json()
    assert body["available"] is True and body["recording"] is True
    assert body["can_record"] is False and body["can_watch_buffer"] is False
    assert body["recorder"] is None and body["schedules"] is None and body["buffer"] is None


async def recorded_id(db) -> int:
    from app.models.dcs import Server

    return (await db.execute(select(Server.id).where(Server.code == "prive1"))).scalar_one()


async def test_status_of_a_server_not_recorded(client: AsyncClient, harness, db_session, server):
    # GIVEN a server the admin does not record
    server.sitac_recording = False
    await db_session.commit()

    # WHEN the status of that server, and of an unknown one, is asked
    resp = await client.get("/api/sitac-recording/status", params={"key": KEY})
    unknown = await client.get("/api/sitac-recording/status", params={"key": "server:Unknown"})

    # THEN neither can be recorded
    assert resp.json()["available"] is False
    assert unknown.json()["available"] is False


@pytest.mark.parametrize(
    ("roles", "factory", "record", "watch"),
    [
        (RECORDER, UserFactory, True, False),
        (BUFFER, UserFactory, False, True),
        (RECORDINGS_ADMIN, UserFactory, False, False),
        ("ROLE_USER", UserFactory, False, False),
        ("ROLE_USER,ROLE_ADMIN", AdminFactory, True, True),
    ],
)
async def test_each_role_sees_and_does_its_own(
    client: AsyncClient, harness, db_session, server, roles, factory, record, watch
):
    # GIVEN a user with these roles, and 3 minutes in the buffer
    user = await _user(db_session, roles, factory)
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(3 * 60, step=10)

    # WHEN he asks for the status
    status = (await client.get("/api/sitac-recording/status", params={"key": KEY}, headers=_auth(user))).json()

    # THEN he sees what his roles allow
    assert (status["can_record"], status["can_watch_buffer"]) == (record, watch)
    assert (status["buffer"] is not None) == (record or watch)
    assert (status["schedules"] is not None) == record

    # WHEN / THEN he may act only with the recorder role
    for path, body in (
        ("/api/sitac-recording/start", {"key": KEY}),
        ("/api/sitac-recording/save", {"key": KEY}),
        ("/api/sitac-recording/switch", {"key": KEY, "off": False}),
        ("/api/sitac-recording/schedules", {"key": KEY, "days": [0], "start": "20:00", "end": "22:00"}),
    ):
        resp = await client.post(path, json=body, headers=_auth(user))
        if record:
            assert resp.status_code in (201, 204), (path, resp.text)
        else:
            assert resp.status_code == 403, path
            assert resp.json()["detail"]["reason"] == "recorder_role_needed"


async def test_recorder_start_with_head_then_stop(client: AsyncClient, harness, db_session, server):
    # GIVEN a recorder and 10 minutes in the buffer
    user = await _user(db_session, RECORDER)
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(10 * 60, step=10)

    # WHEN he starts the recorder with the buffer from 5 minutes ago as its head
    head = datetime.fromtimestamp(harness.clock.now - 5 * 60, UTC).isoformat()
    resp = await client.post("/api/sitac-recording/start", json={"key": KEY, "since": head}, headers=_auth(user))

    # THEN it records, once, under his name
    assert resp.status_code == 201
    recording_id = resp.json()["id"]
    again = await client.post("/api/sitac-recording/start", json={"key": KEY}, headers=_auth(user))
    assert again.status_code == 409 and again.json()["detail"]["reason"] == "already_recording"
    status = (await client.get("/api/sitac-recording/status", params={"key": KEY}, headers=_auth(user))).json()
    assert status["recording"] is True and status["recorder"]["id"] == recording_id
    assert status["recorder"]["by"] == user.nickname
    await harness.run(60, step=10)

    # WHEN he stops it
    resp = await client.post("/api/sitac-recording/stop", json={"key": KEY}, headers=_auth(user))

    # THEN the recording is saved, and there is nothing left to stop
    assert resp.status_code == 200 and resp.json()["id"] == recording_id
    row = await db_session.get(SitacRecording, recording_id)
    await db_session.refresh(row)
    assert row.status == "saved" and row.user_id == user.id
    nothing = await client.post("/api/sitac-recording/stop", json={"key": KEY}, headers=_auth(user))
    assert nothing.status_code == 409


async def test_the_panel_sees_the_flight_and_saves_the_period_picked(client: AsyncClient, harness, db_session, server):
    # GIVEN 20 minutes of flight, a pause of an hour, 20 minutes more
    user = await _user(db_session, RECORDER)
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(20 * 60, step=10)
    harness.bot.leave_all()
    await harness.run(3600, step=60)
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(20 * 60, step=10)

    # WHEN the panel reads the status
    status = (await client.get("/api/sitac-recording/status", params={"key": KEY}, headers=_auth(user))).json()

    # THEN it sees the buffer's bounds and its two stretches of flight
    buffer = status["buffer"]
    assert len(buffer["segments"]) == 2
    assert buffer["segments"][0]["since"] == buffer["since"] and buffer["segments"][1]["until"] == buffer["until"]

    # WHEN a period starting before the buffer is asked, then one inside it
    since = datetime.fromisoformat(buffer["segments"][1]["since"]).timestamp()
    outside = await client.post(
        "/api/sitac-recording/save",
        json={"key": KEY, "since": "2020-01-01T00:00:00Z", "until": buffer["until"]},
        headers=_auth(user),
    )
    resp = await client.post(
        "/api/sitac-recording/save",
        json={
            "key": KEY,
            "since": buffer["segments"][1]["since"],
            "until": datetime.fromtimestamp(since + 600, UTC).isoformat(),
        },
        headers=_auth(user),
    )

    # THEN the first is refused, the second saved with its bounds
    assert outside.status_code == 422 and outside.json()["detail"]["reason"] == "outside_buffer"
    assert resp.status_code == 201
    row = await db_session.get(SitacRecording, resp.json()["id"])
    await db_session.refresh(row)
    assert row.started_at.replace(tzinfo=UTC).timestamp() >= since
    assert row.ended_at.replace(tzinfo=UTC).timestamp() <= since + 600


async def test_the_master_switch_is_logged_with_who_did_it(client: AsyncClient, harness, db_session, server):
    # GIVEN a recorder
    user = await _user(db_session, RECORDER)

    # WHEN he switches the recording off
    resp = await client.post("/api/sitac-recording/switch", json={"key": KEY, "off": True}, headers=_auth(user))

    # THEN nothing records any more
    assert resp.status_code == 204
    await db_session.refresh(server)
    assert server.sitac_recording_off is True
    status = (await client.get("/api/sitac-recording/status", params={"key": KEY})).json()
    assert status["off"] is True and status["recording"] is False
    refused = await client.post("/api/sitac-recording/start", json={"key": KEY}, headers=_auth(user))
    assert refused.status_code == 409 and refused.json()["detail"]["reason"] == "recording_off"

    # WHEN he switches it back on
    await client.post("/api/sitac-recording/switch", json={"key": KEY, "off": False}, headers=_auth(user))

    # THEN both switches are logged with his name
    logs = (await db_session.execute(select(SitacRecordingLog).order_by(SitacRecordingLog.id))).scalars().all()
    assert [(log.action, log.user_nickname) for log in logs] == [
        ("switch_off", user.nickname),
        ("switch_on", user.nickname),
    ]


async def test_schedules_are_written_and_deleted(client: AsyncClient, harness, db_session, server):
    # GIVEN a recorder
    user = await _user(db_session, RECORDER)

    # WHEN he writes a schedule over midnight, then a wrong one
    resp = await client.post(
        "/api/sitac-recording/schedules",
        json={"key": KEY, "days": [4, 0, 4], "start": "21:00", "end": "01:00", "label": "Soirée"},
        headers=_auth(user),
    )

    # THEN the first is kept, days sorted once, and reaches the recorder; the second is refused
    assert resp.status_code == 201
    created = resp.json()
    assert created["days"] == [0, 4] and (created["start"], created["end"]) == ("21:00", "01:00")
    bad = await client.post(
        "/api/sitac-recording/schedules",
        json={"key": KEY, "days": [7], "start": "25:00", "end": "01:00"},
        headers=_auth(user),
    )
    assert bad.status_code == 422
    status = (await client.get("/api/sitac-recording/status", params={"key": KEY}, headers=_auth(user))).json()
    assert [s["id"] for s in status["schedules"]] == [created["id"]]
    assert harness.recorder.servers[server.id].schedules[0].start_minute == 21 * 60

    # WHEN he deletes it
    resp = await client.delete(
        f"/api/sitac-recording/schedules/{created['id']}", params={"key": KEY}, headers=_auth(user)
    )

    # THEN it is gone
    assert resp.status_code == 204
    assert (await db_session.execute(select(SitacRecordingSchedule))).scalars().all() == []


async def test_a_zone_drawn_on_the_map_goes_into_the_buffer(client: AsyncClient, harness, db_session, server):
    # GIVEN a controller and a buffer running
    controller = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER")
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(60, step=10)

    # WHEN he draws a zone on the map
    resp = await client.post(
        "/api/campaign-control/zones",
        json={
            "key": KEY,
            "side": "blue",
            "name": "CAP Nord",
            "shape": "circle",
            "geometry": {"center": [42.0, 41.0], "radius_m": 20000},
        },
        headers=_auth(controller),
    )
    assert resp.status_code == 201
    await harness.run(30, step=10)

    # THEN the buffer holds its creation, with his name
    changes = [line for line in harness.lines(harness.recorder.buffer_folder(server.id)) if line["type"] == "change"]
    assert len(changes) == 1
    assert (changes[0]["object"], changes[0]["op"], changes[0]["by"]) == ("zone", "create", controller.nickname)
    assert changes[0]["data"]["name"] == "CAP Nord"


async def test_the_admin_sets_which_servers_are_recorded(client: AsyncClient, harness, db_session, server):
    # GIVEN an admin and a server the recorder records
    admin = await _user(db_session, "ROLE_USER,ROLE_ADMIN", AdminFactory)
    await harness.run(10, step=10)
    assert harness.recorder.servers[server.id].enabled is True

    # WHEN the admin unticks the setting
    body = {"name": server.name, "code": server.code, "dcsbot_name": server.dcsbot_name, "sitac_recording": False}
    resp = await client.put(f"/api/admin/servers/{server.id}", json=body, headers=_auth(admin))

    # THEN the recorder stops recording it
    assert resp.status_code == 200 and resp.json()["sitac_recording"] is False
    assert harness.recorder.servers[server.id].enabled is False


async def test_without_the_recorder_the_routes_say_so(client: AsyncClient, db_session, server):
    # GIVEN no recorder (SITAC_RECORDINGS_DIR unset) and a recorder role
    user = await _user(db_session, RECORDER)

    # WHEN he asks for the status, then to start
    status = (await client.get("/api/sitac-recording/status", params={"key": KEY}, headers=_auth(user))).json()
    resp = await client.post("/api/sitac-recording/start", json={"key": KEY}, headers=_auth(user))

    # THEN recording is unavailable
    assert status["available"] is False
    assert resp.status_code == 503


def test_folder_names_do_not_leave_the_root():
    # GIVEN / WHEN a new recording id
    recording_id = sitac_store.new_recording_id()

    # THEN it is a plain name, never a path
    assert recording_id.isalnum()


# --- marks (ticket 07) -------------------------------------------------------------------------------------------------


async def test_a_mark_from_the_map_goes_into_the_buffer_and_the_recording_being_made(
    client: AsyncClient, harness, db_session, server
):
    # GIVEN a pilot flying, a recorder recording
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(60, step=2)
    member = await _user(db_session, RECORDER)
    recording_id = await harness.recorder.start_recorder(server.id, member, None, None)
    await harness.run(20, step=2)

    # WHEN he drops a mark on the map
    resp = await client.post(
        "/api/sitac-recording/mark", json={"key": KEY, "text": "<b>RTB</b>"}, headers=_auth(member)
    )

    # THEN it is in the buffer and in the recording, as typed (the page escapes it)
    assert resp.status_code == 201, resp.text
    assert resp.json()["text"] == "<b>RTB</b>" and resp.json()["by"] == member.nickname
    row = await db_session.get(SitacRecording, recording_id)
    for folder in (harness.recorder.buffer_folder(server.id), harness.recorder.recording_folder(row.folder)):
        marks = [line for line in harness.lines(folder) if line["type"] == "mark"]
        assert [m["text"] for m in marks] == ["<b>RTB</b>"]

    # AND the recording, once saved, lists it for the player
    await harness.run(20, step=2)
    await harness.recorder.stop(server.id, member, "recorder")
    found = sitac_store.scan(harness.recorder.recording_folder(row.folder))
    assert [m["text"] for m in found["marks"]] == ["<b>RTB</b>"]


async def test_a_mark_from_the_map_needs_the_recorder_role(client: AsyncClient, harness, db_session):
    # GIVEN a pilot flying, and a member who may only watch the buffer
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(30, step=2)
    watcher = await _user(db_session, BUFFER)

    # WHEN he, and an anonymous visitor, drop a mark
    refused = await client.post("/api/sitac-recording/mark", json={"key": KEY, "text": "ici"}, headers=_auth(watcher))
    anonymous = await client.post("/api/sitac-recording/mark", json={"key": KEY, "text": "ici"})

    # THEN both are refused
    assert refused.status_code == 403 and anonymous.status_code == 403
    assert refused.json()["detail"]["reason"] == "recorder_role_needed"


async def test_a_mark_from_the_map_while_nobody_flies_is_refused(client: AsyncClient, harness, db_session):
    # GIVEN a recorder, and nobody on the server: the buffer is paused
    member = await _user(db_session, RECORDER)
    await harness.run(10, step=2)

    # WHEN he drops a mark
    resp = await client.post("/api/sitac-recording/mark", json={"key": KEY, "text": "ici"}, headers=_auth(member))

    # THEN it is refused
    assert resp.status_code == 409 and resp.json()["detail"]["reason"] == "buffer_paused"

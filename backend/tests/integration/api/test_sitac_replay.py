"""The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): who reads which recording (D10) and which buffer (D8),
the windows the player reads, the radio of a recording (D14) and of a buffer (D14a)."""

import gzip
import json
from datetime import UTC, datetime

import pytest
from httpx import AsyncClient

from app.auth.jwt import create_access_token
from app.models.sitac_recording import SitacRecording
from app.models.user import User
from app.services import sitac_demo, sitac_radio, sitac_recorder, sitac_store, srs_gateway
from tests.factories import AdminFactory, PlayerFactory, UserFactory
from tests.sitac_harness import Harness, recorded_server

START = 1_766_000_000.0  # 2025-12-17 19:33 UTC


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _user(
    db, roles: str | None = None, *, ucid: str | None = None, status=User.STATUS_MEMBER, factory=UserFactory
):
    user = factory.build(status=status, **({"roles": roles} if roles else {}))
    if ucid is not None:
        player = PlayerFactory.build(ucid=ucid)
        db.add(player)
        await db.flush()
        user.player_id = player.id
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


async def _recording(
    db, harness, server, ucids: list[str], *, radio: bool = False, start: float = START
) -> SitacRecording:
    """A made-up recording of 20 min with a 5 min pause after 8 min, flown by *ucids*."""
    name = sitac_store.new_recording_id()
    folder = harness.recorder.recording_folder(name)
    written = sitac_demo.write(folder, start, minutes=20)
    tracks = []
    if radio:
        (folder / "radio").mkdir()
        (folder / "radio" / "blue-00.ogg").write_bytes(b"OggS" + bytes(2000))
        tracks = [
            {
                "side": "blue",
                "file": "radio/blue-00.ogg",
                "since": sitac_store.iso(start),
                "until": sitac_store.iso(written.last),
            }
        ]
        index = [{k: t.get(k) for k in sitac_radio.TRANSMISSION_FIELDS} for t in written.transmissions]
        (folder / sitac_radio.TRANSMISSIONS).write_text(json.dumps(index), encoding="utf-8")
    manifest = {"server": {"name": server.name, "dcsbot_name": server.dcsbot_name}, "views": list(sitac_store.VIEWS)}
    sitac_store.write_manifest(folder, {**manifest, "radio": tracks})
    row = SitacRecording(
        folder=name,
        server_id=server.id,
        server_name=server.name,
        origin="recorder",
        status="saved",
        format_version=1,
        mission="Démo SITAC",
        theatre="Caucasus",
        started_at=datetime.fromtimestamp(start, UTC),
        ended_at=datetime.fromtimestamp(written.last, UTC),
        ucids=ucids,
        stats={},
        radio_status="saved" if radio else "none",
    )
    db.add(row)
    await db.commit()
    return row


def _json(resp) -> dict:
    # the window is gzipped by the backend itself; httpx decodes it as a browser does
    assert resp.headers["content-encoding"] == "gzip"
    return resp.json()


# --- who reads which recording (D10) -----------------------------------------------------------------------------------


async def test_a_member_sees_only_the_recordings_they_flew_in(client: AsyncClient, harness, server, db_session):
    # GIVEN two recordings, Zip flew in the first only
    zip_ = await _user(db_session, ucid="ucid-zip")
    flown = await _recording(db_session, harness, server, ["ucid-zip", "ucid-other"])
    other = await _recording(db_session, harness, server, ["ucid-other"])

    # WHEN he lists them
    resp = await client.get("/api/sitac-replay", headers=_auth(zip_))

    # THEN he sees his, and the other one does not exist for him
    assert resp.status_code == 200
    body = resp.json()
    assert [item["id"] for item in body["items"]] == [flown.id]
    assert body["see_all"] is False and body["has_player"] is True and body["buffers"] == []
    for path in ("", "/window?view=blue&since=1766000100&until=1766000200", "/radio"):
        assert (
            await client.get(f"/api/sitac-replay/recordings/{other.id}{path}", headers=_auth(zip_))
        ).status_code == 404
    assert (await client.get(f"/api/sitac-replay/recordings/{flown.id}", headers=_auth(zip_))).status_code == 200


async def test_the_replays_all_role_and_an_admin_see_every_recording(client: AsyncClient, harness, server, db_session):
    # GIVEN a recording someone else flew in, and one nobody flew in
    rows = [await _recording(db_session, harness, server, ["a"]), await _recording(db_session, harness, server, [])]
    # WHEN the role ROLE_REPLAYS_ALL, then an admin, read the list
    # THEN each sees both
    for user in (await _user(db_session, "ROLE_USER,ROLE_REPLAYS_ALL"), await _user(db_session, factory=AdminFactory)):
        resp = await client.get("/api/sitac-replay", headers=_auth(user))
        assert {item["id"] for item in resp.json()["items"]} == {r.id for r in rows}
        assert resp.json()["see_all"] is True


async def test_a_member_without_a_dcs_player_sees_nothing_and_a_guest_is_refused(
    client: AsyncClient, harness, server, db_session
):
    # GIVEN a recording Zip flew in, a member with no DCS player linked, and a guest
    await _recording(db_session, harness, server, ["ucid-zip"])
    member = await _user(db_session)
    guest = await _user(db_session, status=User.STATUS_GUEST)

    # WHEN they read the list
    resp = await client.get("/api/sitac-replay", headers=_auth(member))

    # THEN the member sees nothing and is told why, the guest and a visitor are refused
    assert resp.status_code == 200 and resp.json()["items"] == [] and resp.json()["has_player"] is False
    assert (await client.get("/api/sitac-replay", headers=_auth(guest))).status_code == 403
    assert (await client.get("/api/sitac-replay")).status_code == 401


# --- what the player reads ---------------------------------------------------------------------------------------------


async def test_the_info_gives_the_time_axis_with_its_pause(client: AsyncClient, harness, server, db_session):
    # GIVEN the demo recording: 8 min of flight, a pause of 5 min, 12 min more
    row = await _recording(db_session, harness, server, ["ucid-zip"])
    admin = await _user(db_session, factory=AdminFactory)

    # WHEN the player reads what it holds
    body = (await client.get(f"/api/sitac-replay/recordings/{row.id}", headers=_auth(admin))).json()

    # THEN it gets its mission, its key and two stretches of flight, the pause between them
    assert body["kind"] == "recording" and body["theatre"] == "Caucasus" and body["mission"] == "Démo SITAC"
    assert body["key"] == f"server:{server.dcsbot_name}"
    # 8 min of flight, the pause of 5 min, then 12 min
    assert len(body["segments"]) == 2
    first, second = body["segments"]
    assert first["since"] == sitac_store.iso(START)
    assert (
        datetime.fromisoformat(second["since"]).timestamp() - datetime.fromisoformat(first["until"]).timestamp() > 290
    )
    assert body["views"] == ["blue", "red", "game_master"]


async def test_a_window_holds_the_state_at_its_start_and_the_lines_of_one_view(
    client: AsyncClient, harness, server, db_session
):
    # GIVEN a recording where a card's callsign changes at 420 s
    row = await _recording(db_session, harness, server, ["ucid-zip"])
    admin = await _user(db_session, factory=AdminFactory)

    # WHEN the red view is read from 400 s to 460 s
    resp = await client.get(
        f"/api/sitac-replay/recordings/{row.id}/window",
        params={"view": "red", "since": START + 400, "until": START + 460},
        headers=_auth(admin),
    )

    # THEN the state at 400 s carries the objects and the red frame whole, the lines are red frames and the change
    assert resp.status_code == 200
    body = _json(resp)
    assert body["objects"]["cards"][0]["callsign"] == "Viper 1"
    assert body["frame"]["side"] == "red" and "units" in body["frame"]
    assert body["mission"] == {"name": "Démo SITAC", "theatre": "Caucasus"}
    assert {line.get("view") for line in body["lines"] if line["type"] == "frame"} == {"red"}
    changes = [line for line in body["lines"] if line["type"] == "change"]
    assert [c["data"]["callsign"] for c in changes] == ["Viper 2"]
    assert all(START + 400 < line["t"] <= START + 460 for line in body["lines"])
    # the players' UCIDs never leave the backend
    assert "presence" not in body and all(line["type"] != "presence" for line in body["lines"])


async def test_a_window_too_long_or_of_an_unknown_view_is_refused(client: AsyncClient, harness, server, db_session):
    # GIVEN a recording
    row = await _recording(db_session, harness, server, [])
    admin = await _user(db_session, factory=AdminFactory)
    url = f"/api/sitac-replay/recordings/{row.id}/window"
    # WHEN a window is asked too long, backwards, of an unknown view, or not a number
    # THEN it is refused
    for params in (
        {"view": "blue", "since": START, "until": START + 3600},
        {"view": "blue", "since": START + 10, "until": START},
        {"view": "purple", "since": START, "until": START + 60},
        # NaN passes FastAPI's float and fails every comparison: it would read the whole recording
        {"view": "blue", "since": "nan", "until": "nan"},
        {"view": "blue", "since": START, "until": "inf"},
    ):
        assert (await client.get(url, params=params, headers=_auth(admin))).status_code == 422


# --- the radio of a saved recording (D14) ------------------------------------------------------------------------------


async def test_a_recording_plays_its_own_radio_through_a_signed_link(client: AsyncClient, harness, server, db_session):
    # GIVEN a recording with its radio, Zip flew in it
    row = await _recording(db_session, harness, server, ["ucid-zip"], radio=True)
    zip_ = await _user(db_session, ucid="ucid-zip")

    # WHEN the player asks its radio
    body = (await client.get(f"/api/sitac-replay/recordings/{row.id}/radio", headers=_auth(zip_))).json()

    # THEN it gets a link per track and who spoke when
    assert [t["side"] for t in body["tracks"]] == ["blue"]
    assert {t["sender"] for t in body["transmissions"]} == {"Zip", "Fullgas", "Ivan"}
    url = body["tracks"][0]["url"]
    played = await client.get(url, headers={"Range": "bytes=0-99"})
    assert played.status_code == 206 and played.content[:4] == b"OggS" and len(played.content) == 100

    # a link changed, or used for another file, is refused
    assert (await client.get(url.replace("token=", "token=x"))).status_code == 401
    assert (await client.get(url.replace("blue-00", "../manifest"))).status_code == 404

    # and once Zip no longer flies in it (his player unlinked), the link opens nothing
    zip_.player_id = None
    await db_session.commit()
    assert (await client.get(url)).status_code == 404


# --- the buffer (D8, D14a) ---------------------------------------------------------------------------------------------


async def test_the_buffer_is_for_its_role(client: AsyncClient, harness, server, db_session):
    # GIVEN a pilot who flew a few minutes
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(5 * 60, step=2)
    member = await _user(db_session, ucid="ucid-zip")
    watcher = await _user(db_session, "ROLE_USER,ROLE_SITAC_BUFFER")

    # THEN a member does not see it, even having flown in it
    assert (await client.get(f"/api/sitac-replay/buffers/{server.id}", headers=_auth(member))).status_code == 403
    assert (await client.get("/api/sitac-replay", headers=_auth(member))).json()["buffers"] == []

    # and the role sees it, in the list and in the player
    listed = (await client.get("/api/sitac-replay", headers=_auth(watcher))).json()["buffers"]
    assert [b["server_id"] for b in listed] == [server.id] and listed[0]["segments"]
    info = (await client.get(f"/api/sitac-replay/buffers/{server.id}", headers=_auth(watcher))).json()
    assert info["kind"] == "buffer" and info["key"] == f"server:{server.dcsbot_name}" and info["can_save"] is False
    since = datetime.fromisoformat(info["since"]).timestamp()
    resp = await client.get(
        f"/api/sitac-replay/buffers/{server.id}/window",
        params={"view": "game_master", "since": since + 30, "until": since + 90},
        headers=_auth(watcher),
    )
    body = _json(resp)
    assert body["frame"]["players"] and body["mission"]["theatre"] == "Caucasus"
    assert len([line for line in body["lines"] if line["type"] == "frame"]) == 30


async def test_the_buffer_radio_comes_from_the_gateway_one_transmission_at_a_time(
    client: AsyncClient, harness, server, db_session, monkeypatch
):
    # GIVEN the gateway, which recorded a blue and a red transmission
    watcher = await _user(db_session, "ROLE_USER,ROLE_SITAC_BUFFER")
    monkeypatch.setattr(srs_gateway, "is_enabled", lambda: True)

    async def srs_port(bot_name):
        return 5002

    asked = []

    async def recorded(port, since, until):
        asked.append((port, since, until))
        return [
            {
                "id": 7,
                "started_at": "2025-12-17T19:35:00Z",
                "ended_at": "2025-12-17T19:35:03Z",
                "coalition": 2,
                "sender": "Zip",
            },
            {
                "id": 8,
                "started_at": "2025-12-17T19:35:10Z",
                "ended_at": "2025-12-17T19:35:12Z",
                "coalition": 1,
                "sender": "Ivan",
            },
        ]

    class Audio:
        closed = False

        async def body(self):
            yield b"OggS"
            yield b"..."

        async def aclose(self):
            Audio.closed = True

    async def open_audio(transmission_id):
        return Audio() if transmission_id in (7, 8) else None

    monkeypatch.setattr(sitac_radio, "srs_port", srs_port)
    monkeypatch.setattr(srs_gateway, "recorded_transmissions", recorded)
    monkeypatch.setattr(srs_gateway, "open_audio", open_audio)

    # and a buffer holding ten minutes around START
    async def buffer(server_id):
        return (START - 300, START + 300, [(START - 300, START + 300)])

    monkeypatch.setattr(harness.recorder, "buffer", buffer)

    # WHEN the player asks the blue radio of a period
    resp = await client.get(
        f"/api/sitac-replay/buffers/{server.id}/radio",
        params={"since": START, "until": START + 300, "side": "blue"},
        headers=_auth(watcher),
    )

    # THEN it gets the blue transmission, and may listen to it, never to the red one it was not given
    assert [t["id"] for t in resp.json()["transmissions"]] == [7]
    assert asked[0][0] == 5002 and asked[0][1].timestamp() == START
    audio = await client.get(f"/api/sitac-replay/buffers/{server.id}/radio/7", headers=_auth(watcher))
    assert audio.status_code == 200 and audio.content == b"OggS..." and Audio.closed
    assert (
        await client.get(f"/api/sitac-replay/buffers/{server.id}/radio/8", headers=_auth(watcher))
    ).status_code == 404

    # and the radio of the 30 days the gateway keeps stays out of reach: only what the buffer holds (D8)
    asked.clear()
    before = await client.get(
        f"/api/sitac-replay/buffers/{server.id}/radio",
        params={"since": START - 7200, "until": START - 6900, "side": "blue"},
        headers=_auth(watcher),
    )
    assert before.json()["transmissions"] == [] and asked == []
    await client.get(
        f"/api/sitac-replay/buffers/{server.id}/radio",
        params={"since": START + 200, "until": START + 500, "side": "blue"},
        headers=_auth(watcher),
    )
    assert asked[0][2].timestamp() == START + 300 + 30


async def test_a_buffer_window_streams_a_gzip_member_cut_short_without_failing(tmp_path):
    # GIVEN a chunk whose last member was cut by a crash
    folder = tmp_path / "rec"
    sitac_demo.write(folder, START, minutes=2, pause_at_minute=None)
    path = sitac_store.list_chunks(folder)[0][1]
    torn = gzip.compress(json.dumps({"t": START + 500, "type": "presence", "ucids": []}).encode() + b"\n")[:-6]
    path.write_bytes(path.read_bytes() + torn)

    # WHEN a window reaches past it
    read = sitac_store.window(folder, "blue", START + 10, START + 600)

    # THEN the whole lines are read, the torn one is not
    assert read["lines"] and max(line["t"] for line in read["lines"]) <= START + 120


async def test_the_buffer_gives_its_marks_and_a_saved_selection_keeps_them(
    client: AsyncClient, harness, server, db_session
):
    # GIVEN a pilot who flew, two marks dropped five minutes apart
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(60, step=2)
    recorder_user = await _user(db_session, "ROLE_USER,ROLE_SITAC_RECORDER,ROLE_SITAC_BUFFER,ROLE_REPLAYS_ALL")
    first = await harness.recorder.mark(server.id, recorder_user, "merge")
    await harness.run(5 * 60, step=2)
    await harness.recorder.mark(server.id, recorder_user, "kill")
    await harness.run(60, step=2)

    # WHEN the player opens the buffer
    info = (await client.get(f"/api/sitac-replay/buffers/{server.id}", headers=_auth(recorder_user))).json()

    # THEN it lists both marks, in time order, with who dropped them
    assert [(m["text"], m["by"]) for m in info["marks"]] == [
        ("merge", recorder_user.nickname),
        ("kill", recorder_user.nickname),
    ]

    # WHEN the backend restarts, what it held written: the marks are read again from the buffer's files
    harness.lines(harness.recorder.buffer_folder(server.id))
    harness.recorder = harness.make_recorder()
    sitac_recorder.set_recorder(harness.recorder)
    await harness.recorder.refresh()
    again = (await client.get(f"/api/sitac-replay/buffers/{server.id}", headers=_auth(recorder_user))).json()
    assert [m["text"] for m in again["marks"]] == ["merge", "kill"]

    # WHEN the part with the first mark only is saved
    recording_id = await harness.recorder.save_buffer(server.id, recorder_user, first["t"] - 30, first["t"] + 60)
    saved = await client.get(f"/api/sitac-replay/recordings/{recording_id}", headers=_auth(recorder_user))

    # THEN the recording holds that mark, not the other
    assert saved.status_code == 200, saved.text
    assert [m["text"] for m in saved.json()["marks"]] == ["merge"]

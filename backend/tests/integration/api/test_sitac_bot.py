"""The SITAC's recording from Discord and the DCS chat (VMCT FEAT-SITAC-FLIGHT-RECORDING 05): the bot's key, the
player resolved by UCID or Discord id, the roles of D8, the clear refusals, and each action on a real recorder."""

import logging
from datetime import UTC

import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy import select

from app.api.sitac_bot import since_for
from app.config import settings
from app.models.dcs import Player
from app.models.sitac_recording import SitacRecording
from app.models.user import User
from app.services import sitac_recorder
from tests.factories import UserFactory
from tests.sitac_harness import BOT_NAME, Harness, recorded_server

BOT_KEY = "bot-key-for-tests"
HEADERS = {"X-API-Key": BOT_KEY}
UCID = "a" * 32
DISCORD_ID = "123456789012345678"


@pytest.fixture(autouse=True)
def bot_key(monkeypatch):
    monkeypatch.setattr(settings, "SITAC_BOT_KEY", SecretStr(BOT_KEY))


@pytest.fixture
async def server(db_session):
    return await recorded_server(db_session)


@pytest.fixture
async def harness(db_session, tmp_path, server):
    harness = Harness(db_session, tmp_path / "sitac")
    sitac_recorder.set_recorder(harness.recorder)
    yield harness
    sitac_recorder.set_recorder(None)


async def _pilot(db, roles: str = "ROLE_USER,ROLE_SITAC_RECORDER", ucid: str | None = UCID, discord_id=None) -> User:
    """A member, linked to the DCS player *ucid* when given."""
    player = None
    if ucid:
        player = Player(ucid=ucid, nickname="Zip")
        db.add(player)
        await db.flush()
    user = UserFactory.build(roles=roles, discord_id=discord_id, player_id=player.id if player else None)
    db.add(user)
    await db.commit()
    return user


async def _fly(harness: Harness, minutes: float) -> None:
    harness.bot.join("Zip", UCID)
    await harness.run(minutes * 60, step=10)


async def _recordings(db) -> list[SitacRecording]:
    return list((await db.execute(select(SitacRecording).order_by(SitacRecording.id))).scalars())


def _seconds(row: SitacRecording) -> float:
    return (row.ended_at - row.started_at).total_seconds()


# --- the key ---------------------------------------------------------------------------------------------------------


async def test_the_routes_are_closed_without_a_configured_key(client: AsyncClient, harness, monkeypatch):
    # GIVEN no key configured on the site
    monkeypatch.setattr(settings, "SITAC_BOT_KEY", SecretStr(""))

    # WHEN the bot calls, with any key
    resp = await client.post("/api/sitac-bot/status", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)

    # THEN the route is closed
    assert resp.status_code == 503
    assert resp.json()["detail"]["reason"] == "bot_api_disabled"


@pytest.mark.parametrize("headers", [{}, {"X-API-Key": "wrong"}, {"X-API-Key": BOT_KEY + "x"}])
async def test_a_wrong_key_is_refused_and_never_logged(client: AsyncClient, harness, caplog, headers):
    # GIVEN a caller without the right key
    caplog.set_level(logging.DEBUG)

    # WHEN it calls each route
    for path in ("status", "save", "start", "stop"):
        resp = await client.post(
            f"/api/sitac-bot/{path}", json={"server": BOT_NAME, "ucid": UCID, "minutes": 5}, headers=headers
        )

        # THEN it is refused
        assert resp.status_code == 401, path
        assert resp.json()["detail"]["reason"] == "invalid_key"
    # AND neither key reaches the log
    assert BOT_KEY not in caplog.text


async def test_a_call_names_a_player(client: AsyncClient, harness):
    # GIVEN / WHEN the bot names neither a UCID nor a Discord id
    resp = await client.post("/api/sitac-bot/status", json={"server": BOT_NAME}, headers=HEADERS)

    # THEN the call is malformed
    assert resp.status_code == 422


# --- who the player is, and what he may do ----------------------------------------------------------------------------


@pytest.mark.parametrize("path", ["save", "start", "stop"])
async def test_a_player_without_a_linked_account_is_told_how_to_link(client: AsyncClient, harness, db_session, path):
    # GIVEN a DCS player no account of the site is linked to, and a Discord member without an account
    await _fly(harness, 5)

    # WHEN he asks for an action, from the chat and from Discord
    for actor in ({"ucid": "f" * 32}, {"discord_id": "999"}):
        resp = await client.post(
            f"/api/sitac-bot/{path}", json={"server": BOT_NAME, "minutes": 5, **actor}, headers=HEADERS
        )

        # THEN he is told his account is not linked, and how to link it
        assert resp.status_code == 403
        detail = resp.json()["detail"]
        assert detail["reason"] == "no_linked_account"
        assert "/linkme" in detail["message"] and "Discord" in detail["message"]
    assert await _recordings(db_session) == []


@pytest.mark.parametrize("path", ["save", "start", "stop"])
async def test_a_player_without_the_role_is_refused(client: AsyncClient, harness, db_session, path):
    # GIVEN a linked member who may watch the buffer but not record
    await _pilot(db_session, roles="ROLE_USER,ROLE_SITAC_BUFFER")
    await _fly(harness, 5)

    # WHEN he asks for an action
    resp = await client.post(
        f"/api/sitac-bot/{path}", json={"server": BOT_NAME, "ucid": UCID, "minutes": 5}, headers=HEADERS
    )

    # THEN he is told the role is missing
    assert resp.status_code == 403
    detail = resp.json()["detail"]
    assert detail["reason"] == "recorder_role_needed"
    assert "ROLE_SITAC_RECORDER" in detail["message"]
    assert await _recordings(db_session) == []


async def test_an_admin_may_record(client: AsyncClient, harness, db_session):
    # GIVEN an admin, linked
    await _pilot(db_session, roles="ROLE_USER,ROLE_ADMIN")
    await _fly(harness, 5)

    # WHEN he saves from the chat
    resp = await client.post(
        "/api/sitac-bot/save", json={"server": BOT_NAME, "ucid": UCID, "minutes": 2}, headers=HEADERS
    )

    # THEN it is saved
    assert resp.status_code == 201, resp.text


async def test_the_discord_member_is_found_by_his_discord_id(client: AsyncClient, harness, db_session):
    # GIVEN a recorder whose account has a Discord id but no DCS player
    await _pilot(db_session, ucid=None, discord_id=DISCORD_ID)
    await _fly(harness, 5)

    # WHEN he saves from Discord
    resp = await client.post(
        "/api/sitac-bot/save", json={"server": BOT_NAME, "discord_id": DISCORD_ID, "minutes": 2}, headers=HEADERS
    )

    # THEN it is saved in his name
    assert resp.status_code == 201, resp.text
    [row] = await _recordings(db_session)
    assert row.user_nickname.startswith("Pilot")


async def test_the_ucid_wins_over_the_discord_id(client: AsyncClient, harness, db_session):
    # GIVEN a recorder linked to the UCID, and another account without the role holding the Discord id
    recorder = await _pilot(db_session)
    await _pilot(db_session, roles="ROLE_USER", ucid=None, discord_id=DISCORD_ID)
    await _fly(harness, 5)

    # WHEN the bot names both
    resp = await client.post(
        "/api/sitac-bot/save",
        json={"server": BOT_NAME, "ucid": UCID, "discord_id": DISCORD_ID, "minutes": 2},
        headers=HEADERS,
    )

    # THEN the account linked to the UCID acts
    assert resp.status_code == 201, resp.text
    [row] = await _recordings(db_session)
    assert row.user_nickname == recorder.nickname


# --- the server ---------------------------------------------------------------------------------------------------------


async def test_an_unknown_server(client: AsyncClient, harness, db_session):
    # GIVEN a recorder
    await _pilot(db_session)

    # WHEN the bot names a server the site does not know
    resp = await client.post(
        "/api/sitac-bot/save", json={"server": "Other", "ucid": UCID, "minutes": 5}, headers=HEADERS
    )
    status = await client.post("/api/sitac-bot/status", json={"server": "Other", "ucid": UCID}, headers=HEADERS)

    # THEN it is said
    assert resp.status_code == 404 and status.status_code == 404
    assert resp.json()["detail"]["reason"] == "unknown_server"
    assert "Other" in resp.json()["detail"]["message"]


@pytest.mark.parametrize(
    ("field", "reason"), [("sitac_recording", "recording_disabled"), ("sitac_recording_off", "recording_off")]
)
async def test_a_server_not_recorded_or_switched_off(client: AsyncClient, harness, db_session, server, field, reason):
    # GIVEN a recorder, and a server the site does not record, or whose recording is switched off (D3)
    await _pilot(db_session)
    setattr(server, field, field == "sitac_recording_off")
    await db_session.commit()

    # WHEN he starts the recorder, and asks for the state
    resp = await client.post("/api/sitac-bot/start", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)
    status = await client.post("/api/sitac-bot/status", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)

    # THEN it is refused, and the state says why
    assert resp.status_code == 409
    assert resp.json()["detail"]["reason"] == reason
    assert status.status_code == 200
    assert status.json()["recording"] is False
    assert "désactivé" in status.json()["message"] or "n'enregistre pas" in status.json()["message"]


# --- save -------------------------------------------------------------------------------------------------------------


async def test_save_keeps_the_last_minutes(client: AsyncClient, harness, db_session):
    # GIVEN a recorder and 20 minutes of flight in the buffer
    await _pilot(db_session)
    await _fly(harness, 20)

    # WHEN he saves the last 5 minutes from the chat
    resp = await client.post(
        "/api/sitac-bot/save", json={"server": BOT_NAME, "ucid": UCID, "minutes": 5}, headers=HEADERS
    )

    # THEN a recording of about 5 minutes is saved, and the answer says where to watch it
    assert resp.status_code == 201, resp.text
    body = resp.json()
    [row] = await _recordings(db_session)
    assert body["id"] == row.id
    assert row.origin == "buffer"
    assert 4 * 60 <= _seconds(row) <= 5 * 60 + 15
    assert "5 min de vol" in body["message"] and "/sitac/recordings" in body["message"]
    assert "n'en avait pas plus" not in body["message"]


async def test_save_more_than_the_buffer_holds_keeps_it_all(client: AsyncClient, harness, db_session):
    # GIVEN a recorder and 6 minutes in the buffer
    await _pilot(db_session)
    await _fly(harness, 6)

    # WHEN he saves the last 30 minutes
    resp = await client.post(
        "/api/sitac-bot/save", json={"server": BOT_NAME, "ucid": UCID, "minutes": 30}, headers=HEADERS
    )

    # THEN the whole buffer is saved, and the answer says it held no more
    assert resp.status_code == 201, resp.text
    [row] = await _recordings(db_session)
    assert 5 * 60 <= _seconds(row) <= 6 * 60 + 15
    assert "n'en avait pas plus" in resp.json()["message"]


async def test_save_from_an_empty_buffer(client: AsyncClient, harness, db_session):
    # GIVEN a recorder and nothing recorded yet
    await _pilot(db_session)

    # WHEN he saves
    resp = await client.post(
        "/api/sitac-bot/save", json={"server": BOT_NAME, "ucid": UCID, "minutes": 5}, headers=HEADERS
    )

    # THEN he is told the buffer is empty
    assert resp.status_code == 404
    assert resp.json()["detail"]["reason"] == "buffer_empty"


def test_the_last_minutes_do_not_count_the_pauses():
    # GIVEN a buffer of two stretches of flight, 10 min then (after a pause) 3 min
    segments = [(0.0, 600.0), (1000.0, 1180.0)]

    # WHEN / THEN the last 2 min are in the second stretch, the last 5 min reach 2 min into the first
    assert since_for(segments, 120) == 1060.0
    assert since_for(segments, 300) == 480.0
    # AND more than the buffer holds starts at its beginning; an empty buffer has none
    assert since_for(segments, 3600) == 0.0
    assert since_for([], 60) is None


# --- start, stop ---------------------------------------------------------------------------------------------------------


async def test_start_then_stop_from_the_chat(client: AsyncClient, harness, db_session):
    # GIVEN a recorder flying
    await _pilot(db_session)
    await _fly(harness, 3)

    # WHEN he starts the recorder
    start = await client.post("/api/sitac-bot/start", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)

    # THEN it records, followed by his UCID for the stop by itself (D5)
    assert start.status_code == 201, start.text
    assert "magnétoscope en marche" in start.json()["message"]
    # AND it says what stops it: the slot left, not the server (FIX-SITE-DOC-REVIEW-6-44 03)
    assert "après que tu as quitté ton slot" in start.json()["message"]
    state = harness.recorder.servers[next(iter(harness.recorder.servers))]
    assert state.hand is not None and state.hand.starter_ucid == UCID

    # WHEN he starts it again
    again = await client.post("/api/sitac-bot/start", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)

    # THEN he is told it records already
    assert again.status_code == 409
    assert again.json()["detail"]["reason"] == "already_recording"

    # WHEN he flies on, then stops it
    await harness.run(60, step=10)
    stop = await client.post("/api/sitac-bot/stop", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)

    # THEN the recording is saved under the id the start gave
    assert stop.status_code == 200, stop.text
    assert stop.json()["id"] == start.json()["id"]
    assert "arrêté" in stop.json()["message"]
    assert state.hand is None

    # WHEN he stops it again
    stop_again = await client.post("/api/sitac-bot/stop", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)

    # THEN he is told it does not record
    assert stop_again.status_code == 409
    assert stop_again.json()["detail"]["reason"] == "not_recording"


async def test_start_with_the_last_minutes_of_the_buffer(client: AsyncClient, harness, db_session):
    # GIVEN a recorder and 10 minutes in the buffer
    await _pilot(db_session)
    await _fly(harness, 10)

    # WHEN he starts the recorder with the last 4 minutes
    resp = await client.post(
        "/api/sitac-bot/start", json={"server": BOT_NAME, "ucid": UCID, "minutes": 4}, headers=HEADERS
    )

    # THEN the recording begins 4 minutes back
    assert resp.status_code == 201, resp.text
    assert "4 min de vol d'avant" in resp.json()["message"]
    [row] = await _recordings(db_session)
    begun = row.started_at if row.started_at.tzinfo else row.started_at.replace(tzinfo=UTC)
    assert row.origin == "recorder"
    assert 4 * 60 - 15 <= harness.clock.now - begun.timestamp() <= 4 * 60 + 15


async def test_start_from_discord_follows_the_accounts_player(client: AsyncClient, harness, db_session):
    # GIVEN a recorder linked to his DCS player, with a Discord id
    await _pilot(db_session, discord_id=DISCORD_ID)
    await _fly(harness, 2)

    # WHEN he starts the recorder from Discord
    resp = await client.post(
        "/api/sitac-bot/start", json={"server": BOT_NAME, "discord_id": DISCORD_ID}, headers=HEADERS
    )

    # THEN the stop by itself follows his DCS player (D5)
    assert resp.status_code == 201, resp.text
    state = next(iter(harness.recorder.servers.values()))
    assert state.hand.starter_ucid == UCID


# --- status -------------------------------------------------------------------------------------------------------------


async def test_status_for_anyone_and_for_a_recorder(client: AsyncClient, harness, db_session):
    # GIVEN a recorder who started the recorder, with 12 minutes in the buffer
    recorder = await _pilot(db_session)
    await _fly(harness, 12)
    await client.post("/api/sitac-bot/start", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)

    # WHEN a player without an account asks for the state
    anyone = await client.post("/api/sitac-bot/status", json={"server": BOT_NAME, "ucid": "f" * 32}, headers=HEADERS)

    # THEN he sees the red dot, not the buffer, and that he has no linked account
    assert anyone.status_code == 200
    body = anyone.json()
    assert body["recording"] is True and body["can_record"] is False and body["account"] is None
    assert "magnétoscope en marche" in body["message"] and recorder.nickname in body["message"]
    assert "mémoire" not in body["message"]
    assert "pas relié" in body["message"]

    # WHEN the recorder asks
    own = (await client.post("/api/sitac-bot/status", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)).json()

    # THEN he also sees how much flight the buffer holds
    assert own["can_record"] is True and own["account"] == recorder.nickname
    assert "mémoire : 12 min de vol" in own["message"] or "mémoire : 11 min de vol" in own["message"]


async def test_status_with_the_recorder_stopped(client: AsyncClient, harness, db_session):
    # GIVEN a recorder and nothing recorded
    await _pilot(db_session)

    # WHEN he asks for the state
    body = (await client.post("/api/sitac-bot/status", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)).json()

    # THEN it says the recorder is stopped and the buffer empty
    assert body["recording"] is False
    assert "arrêté" in body["message"] and "mémoire vide" in body["message"]


async def test_status_shows_the_memory_to_who_may_watch_it(client: AsyncClient, harness, db_session):
    # GIVEN a member who may watch the buffer but not record, and 5 minutes in the buffer
    await _pilot(db_session, roles="ROLE_USER,ROLE_SITAC_BUFFER")
    await _fly(harness, 5)

    # WHEN he asks for the state
    body = (await client.post("/api/sitac-bot/status", json={"server": BOT_NAME, "ucid": UCID}, headers=HEADERS)).json()

    # THEN he sees how much flight the buffer holds (D8), and that he may not record
    assert body["can_record"] is False
    assert "mémoire : " in body["message"]


# --- marks (ticket 07) -------------------------------------------------------------------------------------------------


async def test_a_mark_from_the_chat_and_from_discord(client: AsyncClient, harness, db_session, server):
    # GIVEN a recorder flying, linked to his DCS player and to his Discord account
    pilot = await _pilot(db_session, discord_id=DISCORD_ID)
    await _fly(harness, 3)

    # WHEN he drops a mark from the chat, then one from Discord
    chat = await client.post(
        "/api/sitac-bot/mark",
        json={"server": BOT_NAME, "ucid": UCID, "text": "  merge  \n avec le MiG "},
        headers=HEADERS,
    )
    harness.clock.now += 20
    discord = await client.post(
        "/api/sitac-bot/mark", json={"server": BOT_NAME, "discord_id": DISCORD_ID, "text": "tir"}, headers=HEADERS
    )

    # THEN both are answered in French, the text made one line
    assert chat.status_code == 201, chat.text
    assert chat.json()["message"].startswith("Privé 1 : marque « merge avec le MiG » posée à ")
    assert discord.status_code == 201, discord.text

    # AND the buffer holds them, with the pilot's name
    lines = [line for line in harness.lines(harness.recorder.buffer_folder(server.id)) if line["type"] == "mark"]
    assert [(m["text"], m["by"]) for m in lines] == [("merge avec le MiG", pilot.nickname), ("tir", pilot.nickname)]


async def test_a_mark_needs_the_recorder_role_and_a_linked_account(client: AsyncClient, harness, db_session):
    # GIVEN a member who may only watch the buffer, flying
    await _pilot(db_session, roles="ROLE_USER,ROLE_SITAC_BUFFER")
    await _fly(harness, 2)

    # WHEN he drops a mark, and so does a player with no account
    refused = await client.post(
        "/api/sitac-bot/mark", json={"server": BOT_NAME, "ucid": UCID, "text": "ici"}, headers=HEADERS
    )
    unknown = await client.post(
        "/api/sitac-bot/mark", json={"server": BOT_NAME, "ucid": "f" * 32, "text": "ici"}, headers=HEADERS
    )

    # THEN both are refused, with what to do
    assert refused.status_code == 403 and refused.json()["detail"]["reason"] == "recorder_role_needed"
    assert unknown.status_code == 403 and unknown.json()["detail"]["reason"] == "no_linked_account"


@pytest.mark.parametrize(
    ("text", "reason"), [("   ", "mark_empty"), ("x" * 81, "mark_too_long")], ids=["empty", "too long"]
)
async def test_a_mark_without_text_or_too_long_is_refused(client: AsyncClient, harness, db_session, text, reason):
    # GIVEN a recorder flying
    await _pilot(db_session)
    await _fly(harness, 2)

    # WHEN his mark has no text, or too long a one
    resp = await client.post(
        "/api/sitac-bot/mark", json={"server": BOT_NAME, "ucid": UCID, "text": text}, headers=HEADERS
    )

    # THEN he is told what is wrong, in French
    assert resp.status_code == 422
    assert resp.json()["detail"]["reason"] == reason
    assert resp.json()["detail"]["message"]
    # the bot's commands are `-rec` / `/rec` (DCSServerBot#42): never the old `-sitac`
    assert "-sitac" not in resp.json()["detail"]["message"]
    if reason == "mark_empty":
        assert "-rec mark" in resp.json()["detail"]["message"]


async def test_a_mark_is_refused_while_the_buffer_is_paused(client: AsyncClient, harness, db_session):
    # GIVEN a recorder who flew, then nobody left on the server: the buffer pauses (D2)
    await _pilot(db_session)
    await _fly(harness, 2)
    harness.bot.leave_all()
    await harness.run(20, step=10)

    # WHEN he drops a mark from Discord
    resp = await client.post(
        "/api/sitac-bot/mark", json={"server": BOT_NAME, "ucid": UCID, "text": "trop tard"}, headers=HEADERS
    )

    # THEN he is told why
    assert resp.status_code == 409
    assert resp.json()["detail"]["reason"] == "buffer_paused"
    assert "personne" in resp.json()["detail"]["message"].lower()

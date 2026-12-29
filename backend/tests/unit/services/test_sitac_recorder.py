"""The SITAC's recorder (VMCT FEAT-SITAC-FLIGHT-RECORDING 02): the buffer's window, a save of part of it, the recorder
with and without a head, its automatic stop, the schedules, the master switch, a restart in the middle, the free-space
floor, the retention."""

import asyncio
import gzip
import json
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.models.campaign_control import CampaignZone
from app.models.sitac_recording import SitacRecording, SitacRecordingSchedule
from app.services import dcsbot, sitac_recorder, sitac_store
from app.services.sitac_objects import zone_data
from app.services.sitac_recorder import RecorderError, ScheduleRule, open_until
from app.tasks.sitac_recording import purge_expired
from tests.factories import UserFactory
from tests.sitac_harness import KEY, MONDAY_20H, Clock, DatabaseDown, Harness, recorded_server

MIN = 60.0
HOUR = 3600.0


@pytest.fixture
async def server(db_session):
    return await recorded_server(db_session)


@pytest.fixture
async def harness(db_session, tmp_path, server):
    return Harness(db_session, tmp_path / "sitac")


@pytest.fixture
async def member(db_session):
    user = UserFactory.build(roles="ROLE_USER,ROLE_SITAC_RECORDER")
    db_session.add(user)
    await db_session.commit()
    return user


async def _row(db, recording_id: int) -> SitacRecording:
    row = await db.get(SitacRecording, recording_id)
    await db.refresh(row)
    return row


def _times(lines: list[dict], kind: str = "frame") -> list[float]:
    return [line["t"] for line in lines if line["type"] == kind]


# --- the buffer --------------------------------------------------------------------------------------------------------


async def test_buffer_records_while_a_player_is_on_and_keeps_two_hours(harness, server):
    # GIVEN nobody on the server
    await harness.run(5 * MIN, step=10)
    # THEN nothing is read nor written
    assert harness.bot.reads == 0
    assert sitac_store.list_chunks(harness.recorder.buffer_folder(server.id)) == []

    # WHEN a pilot flies for 2 h 30
    harness.bot.join("Zip", "ucid-zip")
    started = harness.clock.now
    await harness.run(2.5 * HOUR, step=10)

    # THEN the site held the lease itself, and the buffer holds the last two hours, not the first half hour
    assert harness.bot.leases > 0
    folder = harness.recorder.buffer_folder(server.id)
    window = await harness.recorder.buffer(server.id)
    assert window is not None
    now = harness.clock.now
    assert window[1] >= now - 30
    assert window[1] - window[0] == pytest.approx(2 * HOUR, abs=5 * MIN)
    assert window[0] > started + 20 * MIN
    assert len(window[2]) == 1
    # what is older than the two hours is deleted, a chunk at most kept before them
    assert sitac_store.list_chunks(folder)[0][0] >= window[0] - harness.recorder.chunk_seconds
    # every chunk opens on a keyframe: the objects, the players, a whole frame of each view
    first = sitac_store.read_chunk(sitac_store.list_chunks(folder)[0][1])
    assert [line["type"] for line in first[:2]] == ["objects", "presence"]
    assert first[1]["ucids"] == ["ucid-zip"]
    assert {line["view"] for line in first if line["type"] == "frame" and line["full"]} == {
        "blue",
        "red",
        "game_master",
    }
    # the slots' UCIDs never go into a frame
    assert all("slots" not in line.get("data", {}) for line in first if line["type"] == "frame")


async def test_buffer_writes_whole_frames_every_slow_seconds_and_the_moving_part_between(harness, server):
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(1 * MIN, step=2)
    lines = [line for line in harness.lines(harness.recorder.buffer_folder(server.id)) if line.get("view") == "blue"]
    full = [line for line in lines if line["full"]]
    moving = [line for line in lines if not line["full"]]
    assert len(full) == 6  # every 10 s over a minute
    assert len(moving) == 24
    assert set(moving[0]["data"]) <= set(sitac_store.FAST_KEYS)
    assert "units" in full[0]["data"]


async def test_the_recorder_reads_every_second_by_default(harness, server):
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(1 * MIN)
    lines = harness.lines(harness.recorder.buffer_folder(server.id))
    times = [line["t"] for line in lines if line.get("view") == "blue"]
    assert len(times) == 60
    assert {round(b - a, 3) for a, b in zip(times, times[1:])} == {1.0}
    # the whole frames, the heavy ones, stay ten seconds apart
    assert sum(1 for line in lines if line.get("view") == "blue" and line["full"]) == 6


@pytest.fixture
def live_feed(monkeypatch):
    """The bot's live route behind the site's shared read, on a clock of the test: it answers in 50 ms, and its table
    is 0.3 s old."""
    clock = Clock(100.0)
    shared = dcsbot._Shared(dcsbot.LIVE_SECONDS, clock=clock)
    reads = []

    async def read(key, view, side=None):
        clock.now += 0.05
        reads.append(clock.now)
        return {"players": [], "n": len(reads), "players_age_seconds": 0.3, "units_age_seconds": None}

    monkeypatch.setattr(dcsbot, "campaign_live_shared", shared)
    monkeypatch.setattr(dcsbot, "_read_campaign_live", read)
    return clock, reads


async def test_the_recorder_never_writes_the_same_answer_twice_at_one_second(live_feed):
    # GIVEN passes a second apart: the answer of the one before is 0.95 s old when the next one starts, and still
    # serves the viewers
    clock, reads = live_feed
    seen = []
    for _ in range(5):
        started = clock.now
        seen.append((await sitac_recorder._bot_live(KEY, "full", None))["n"])
        clock.now = started + 1

    # THEN each pass has its own read of the bot
    assert seen == [1, 2, 3, 4, 5]


async def test_the_recorder_shares_a_viewer_s_read_and_knows_its_age(live_feed):
    # GIVEN a viewer who read the live tables 0.4 s ago
    clock, reads = live_feed
    await dcsbot._shared_live(KEY, "full", None)
    clock.now += 0.4

    # WHEN the recorder reads
    data = await sitac_recorder._bot_live(KEY, "full", None)

    # THEN the bot is not read again, and the tables' age is what it is now: the replay places the aircraft by it
    assert len(reads) == 1
    assert data["players_age_seconds"] == pytest.approx(0.7)
    assert data["units_age_seconds"] is None
    # what the viewers get is not touched
    assert (await dcsbot._shared_live(KEY, "full", None))["players_age_seconds"] == 0.3


async def test_buffer_stops_when_the_last_player_leaves(harness, server):
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(2 * MIN, step=10)
    reads = harness.bot.reads
    harness.bot.leave_all()
    await harness.run(10 * MIN, step=10)
    # one read at most sees him gone
    assert harness.bot.reads - reads <= 3


async def test_the_buffer_pauses_when_nobody_is_left_and_keeps_two_hours_of_flight(harness, server):
    # GIVEN a pilot who flew an hour, then nobody for five hours
    harness.bot.join("Zip", "ucid-zip")
    first = harness.clock.now
    await harness.run(1 * HOUR, step=10)
    first_end = harness.clock.now
    harness.bot.leave_all()
    await harness.run(5 * HOUR, step=60)

    # THEN the hour is all still there: the time of the pause does not count
    held = await harness.recorder.buffer(server.id)
    assert held is not None and held[0] == pytest.approx(first, abs=20)

    # WHEN a pilot flies again for an hour and a half
    harness.bot.join("Zip", "ucid-zip")
    second = harness.clock.now
    await harness.run(1.5 * HOUR, step=10)

    # THEN the buffer holds two hours of flight: the last half hour of the first flight, the pause, the second flight
    since, until, segments = await harness.recorder.buffer(server.id)
    assert until - since > 6 * HOUR
    assert since == pytest.approx(first_end - 30 * MIN, abs=2 * MIN)
    assert len(segments) == 2
    assert segments[0][1] < second and segments[1][0] >= second
    # the flight goes on after a gap line, every frame at its real time (the radio of ticket 03 is read by it)
    lines = harness.lines(harness.recorder.buffer_folder(server.id))
    gaps = [line for line in lines if line["type"] == "gap"]
    assert len(gaps) == 1 and gaps[0]["since"] < second <= gaps[0]["t"]
    assert not [t for t in _times(lines) if first_end + 30 < t < second]


async def test_a_buffer_paused_for_months_is_never_purged_by_its_age(harness, server, db_session):
    # GIVEN a buffer written, then paused
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(20 * MIN, step=10)
    harness.bot.leave_all()
    await harness.run(1 * MIN, step=10)
    chunks = sitac_store.list_chunks(harness.recorder.buffer_folder(server.id))

    # WHEN three months go by, the recorder and the retention purge running
    harness.clock.now += 90 * 24 * HOUR
    await harness.run(2 * MIN, step=10)
    await purge_expired(db_session, harness.root, datetime.fromtimestamp(harness.clock.now, UTC))

    # THEN the buffer still holds its flight
    assert sitac_store.list_chunks(harness.recorder.buffer_folder(server.id)) == chunks
    assert await harness.recorder.buffer(server.id) is not None


async def test_a_save_takes_the_period_asked_inside_the_buffer(harness, server, member, db_session):
    # GIVEN 30 minutes of flight, a pause, 30 minutes more
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(30 * MIN, step=10)
    harness.bot.leave_all()
    await harness.run(1 * HOUR, step=60)
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(30 * MIN, step=10)
    since, until, segments = await harness.recorder.buffer(server.id)

    # WHEN a period outside the buffer, or empty, is asked
    for low, high, reason in (
        (since - 10 * MIN, until, "outside_buffer"),
        (since, until + 10 * MIN, "outside_buffer"),
        (since + 10 * MIN, since + 10 * MIN, "empty_period"),
    ):
        with pytest.raises(RecorderError) as refused:
            await harness.recorder.save_buffer(server.id, member, low, high)
        # THEN it is refused
        assert refused.value.reason == reason

    # WHEN a start the buffer moved past since the panel read it is asked
    early = await harness.recorder.save_buffer(server.id, member, since - 20, since + 5 * MIN)

    # THEN it is taken as the buffer's start
    row = await _row(db_session, early)
    assert row.started_at.replace(tzinfo=UTC).timestamp() >= since

    # WHEN the end of the first flight and the start of the second are saved, across the pause
    low, high = segments[0][1] - 10 * MIN, segments[1][0] + 10 * MIN
    recording_id = await harness.recorder.save_buffer(server.id, member, low, high)

    # THEN the recording holds that period, the pause in it, and ends on its last line
    row = await _row(db_session, recording_id)
    frames = _times(harness.lines(harness.recorder.recording_folder(row.folder)))
    assert min(frames) >= low and max(frames) <= high
    assert [t for t in frames if t < segments[0][1] + 1] and [t for t in frames if t > segments[1][0]]
    assert row.ended_at.replace(tzinfo=UTC).timestamp() == pytest.approx(high)


async def test_save_part_of_the_buffer(harness, server, member, db_session):
    # GIVEN 40 minutes in the buffer, a zone drawn 25 minutes ago
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(15 * MIN, step=10)
    zone = CampaignZone(
        campaign_key=KEY, side="blue", name="CAP Nord", shape="circle", geometry={}, created_by_nickname="GCI"
    )
    db_session.add(zone)
    await db_session.commit()
    harness.recorder.object_changed(KEY, "zone", "create", zone.id, zone_data(zone), "GCI")
    await harness.run(25 * MIN, step=10)
    now = harness.clock.now

    # WHEN the period from 20 to 10 minutes ago is saved
    recording_id = await harness.recorder.save_buffer(server.id, member, now - 20 * MIN, now - 10 * MIN)

    # THEN the recording holds that period alone, starting on a keyframe that knows the zone drawn before it
    row = await _row(db_session, recording_id)
    assert (row.origin, row.status, row.user_nickname) == ("buffer", "saved", member.nickname)
    assert row.ucids == ["ucid-zip"]
    folder = harness.recorder.recording_folder(row.folder)
    lines = harness.lines(folder)
    frames = _times(lines)
    assert min(frames) >= now - 20 * MIN and max(frames) <= now - 10 * MIN
    assert lines[0]["type"] == "objects" and lines[0]["data"]["zones"] == [zone_data(zone)]
    head = [line for line in lines if line["t"] == lines[0]["t"] and line["type"] == "frame"]
    assert {line["view"] for line in head if line["full"]} == {"blue", "red", "game_master"}
    manifest = sitac_store.read_manifest(folder)
    assert manifest["format"] == "veaf-sitac-recording" and manifest["version"] == 1
    assert manifest["origin"] == "buffer"
    assert row.stats["frames"]["blue"] > 0 and row.stats["compressed_bytes"] > 0
    # the radio of the period is copied (D14)
    assert harness.radio == [recording_id]


async def test_save_of_an_empty_buffer_is_refused(harness, server, member):
    with pytest.raises(RecorderError) as refused:
        await harness.recorder.save_buffer(server.id, member, None, None)
    assert refused.value.reason == "buffer_empty"


async def test_an_object_change_goes_in_the_buffer_with_who_made_it(harness, server):
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(1 * MIN, step=10)
    harness.recorder.object_changed(KEY, "note", "create", 3, {"id": 3, "text": "Strike"}, "GCI")
    await harness.run(1 * MIN, step=10)
    changes = [line for line in harness.lines(harness.recorder.buffer_folder(server.id)) if line["type"] == "change"]
    assert changes == [
        {
            "t": changes[0]["t"],
            "type": "change",
            "object": "note",
            "op": "create",
            "id": 3,
            "data": {"id": 3, "text": "Strike"},
            "by": "GCI",
        }
    ]


async def test_a_recorder_started_with_a_head_from_a_paused_buffer_says_the_pause(harness, server, member, db_session):
    # GIVEN 30 minutes of flight, then nobody for three hours
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(30 * MIN, step=10)
    flown = harness.clock.now
    harness.bot.leave_all()
    await harness.run(3 * HOUR, step=60)
    since, _until, _segments = await harness.recorder.buffer(server.id)

    # WHEN a pilot comes back and the recorder starts with the buffer from its start as its head
    harness.bot.join("Zip", "ucid-zip")
    start = harness.clock.now
    recording_id = await harness.recorder.start_recorder(server.id, member, since, "ucid-zip")
    await harness.run(5 * MIN, step=10)
    await harness.recorder.stop(server.id, member, "recorder")

    # THEN the recording holds the head, a gap line over the pause, then the live part
    row = await _row(db_session, recording_id)
    lines = harness.lines(harness.recorder.recording_folder(row.folder))
    gaps = [line for line in lines if line["type"] == "gap"]
    assert len(gaps) == 1 and gaps[0]["since"] <= flown and gaps[0]["t"] >= start
    frames = _times(lines)
    assert min(frames) < flown and max(frames) > start + 4 * MIN


async def test_a_bot_that_does_not_answer_keeps_the_campaign_objects(harness, server, db_session):
    # GIVEN a campaign run on the server, with a zone, and the buffer running
    harness.bot.campaigns = {"camp-1": server.dcsbot_name}
    db_session.add(
        CampaignZone(
            campaign_key="camp-1", side="blue", name="CAP Sud", shape="circle", geometry={}, created_by_nickname="GCI"
        )
    )
    await db_session.commit()
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(1 * MIN, step=10)

    # WHEN the bot stops answering /campaign/list, and a change is made on the campaign
    harness.bot.campaigns = None
    await harness.recorder.reload()
    harness.recorder.object_changed("camp-1", "note", "create", 4, {"id": 4, "text": "Bingo"}, "GCI")
    await harness.run(6 * MIN, step=10)

    # THEN the change is recorded, and the next chunk's keyframe still holds the campaign zone
    lines = harness.lines(harness.recorder.buffer_folder(server.id))
    assert [line["by"] for line in lines if line["type"] == "change"] == ["GCI"]
    keyframes = [line for line in lines if line["type"] == "objects"]
    assert len(keyframes) >= 2
    assert ["CAP Sud"] == [zone["name"] for zone in keyframes[-1]["data"]["zones"]]


# --- the recorder (D5) -------------------------------------------------------------------------------------------------


async def test_recorder_without_head_records_from_its_start_players_or_not(harness, server, member, db_session):
    await harness.run(1 * MIN, step=10)
    start = harness.clock.now
    recording_id = await harness.recorder.start_recorder(server.id, member, None, None)
    await harness.run(10 * MIN, step=10)
    stopped = await harness.recorder.stop(server.id, member, "recorder")
    assert stopped == recording_id

    row = await _row(db_session, recording_id)
    assert (row.origin, row.status, row.stop_reason) == ("recorder", "saved", "hand")
    frames = _times(harness.lines(harness.recorder.recording_folder(row.folder)))
    assert min(frames) >= start
    assert max(frames) >= start + 9 * MIN
    assert harness.radio == [recording_id]


async def test_recorder_with_a_head_begins_with_the_buffer(harness, server, member, db_session):
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(20 * MIN, step=10)
    start = harness.clock.now
    recording_id = await harness.recorder.start_recorder(server.id, member, start - 10 * MIN, "ucid-zip")
    await harness.run(5 * MIN, step=10)
    await harness.recorder.stop(server.id, member, "recorder")

    row = await _row(db_session, recording_id)
    started_at = row.started_at.replace(tzinfo=UTC).timestamp()
    assert start - 10 * MIN <= started_at < start - 9 * MIN
    frames = _times(harness.lines(harness.recorder.recording_folder(row.folder)))
    # the head and what follows, without a hole: no two frames more than one pass apart
    assert min(frames) == pytest.approx(started_at)
    assert max(b - a for a, b in zip(frames, frames[1:])) <= 10


async def test_recorder_cannot_run_twice(harness, server, member):
    await harness.recorder.start_recorder(server.id, member, None, None)
    with pytest.raises(RecorderError) as refused:
        await harness.recorder.start_recorder(server.id, member, None, None)
    assert refused.value.reason == "already_recording"


async def test_recorder_stops_30_minutes_after_the_starter_left(harness, server, member, db_session):
    # GIVEN the starter flies 20 minutes after the start, then leaves
    harness.bot.join("Zip", "ucid-zip")
    start = harness.clock.now
    recording_id = await harness.recorder.start_recorder(server.id, member, None, "ucid-zip")
    await harness.run(20 * MIN, step=10)
    left = harness.clock.now
    harness.bot.leave_all()
    harness.bot.join("Other", "ucid-other")

    # WHEN 29 minutes go by, then 2 more
    await harness.run(29 * MIN, step=10)
    assert harness.recorder.status(server.id)["recorder"] is not None
    await harness.run(2 * MIN, step=10)

    # THEN it stopped by itself 30 minutes after he left, someone else on the server or not
    assert harness.recorder.status(server.id)["recorder"] is None
    row = await _row(db_session, recording_id)
    assert row.stop_reason == "auto"
    ended = row.ended_at.replace(tzinfo=UTC).timestamp()
    assert left + 29 * MIN <= ended <= left + 31 * MIN
    assert ended > start + 45 * MIN


async def test_recorder_stops_30_minutes_after_its_start_when_the_starter_was_never_there(
    harness, server, member, db_session
):
    # a member with no linked DCS player, or who never holds a slot
    harness.bot.join("Other", "ucid-other")
    start = harness.clock.now
    recording_id = await harness.recorder.start_recorder(server.id, member, None, "ucid-zip")
    await harness.run(40 * MIN, step=10)
    row = await _row(db_session, recording_id)
    assert row.stop_reason == "auto"
    ended = row.ended_at.replace(tzinfo=UTC).timestamp()
    assert start + 29 * MIN <= ended <= start + 31 * MIN


# --- the schedules (D6) ------------------------------------------------------------------------------------------------


def test_schedule_window_in_paris_time_and_overnight():
    monday_20h = datetime.fromtimestamp(MONDAY_20H, UTC)
    rule = ScheduleRule(1, [0], 20 * 60, 22 * 60)  # Monday 20:00-22:00
    assert rule.window_at(monday_20h) is not None
    assert rule.window_at(monday_20h + timedelta(hours=2)) is None
    assert rule.window_at(monday_20h - timedelta(minutes=1)) is None
    overnight = ScheduleRule(2, [0], 23 * 60, 1 * 60)  # Monday 23:00 - Tuesday 01:00
    assert overnight.window_at(monday_20h + timedelta(hours=4, minutes=30)) is not None  # Tuesday 00:30
    assert overnight.window_at(monday_20h + timedelta(hours=5, minutes=30)) is None
    tuesday = ScheduleRule(3, [1], 20 * 60, 22 * 60)
    assert tuesday.window_at(monday_20h) is None


def test_two_schedules_that_overlap_close_together():
    monday_20h = datetime.fromtimestamp(MONDAY_20H, UTC)
    rules = [ScheduleRule(1, [0], 20 * 60, 22 * 60), ScheduleRule(2, [0], 21 * 60, 23 * 60)]
    end, first = open_until(rules, monday_20h)
    assert first == 1
    assert end == monday_20h + timedelta(hours=3)


async def _schedule(db, server, start: str, end: str, days=(0,)) -> None:
    hours, minutes = start.split(":")
    end_hours, end_minutes = end.split(":")
    db.add(
        SitacRecordingSchedule(
            server_id=server.id,
            days=list(days),
            start_minute=int(hours) * 60 + int(minutes),
            end_minute=int(end_hours) * 60 + int(end_minutes),
            created_by_nickname="Zip",
        )
    )
    await db.commit()


async def _recordings(db) -> list[SitacRecording]:
    rows = (await db.execute(select(SitacRecording).order_by(SitacRecording.id))).scalars().all()
    for row in rows:
        await db.refresh(row)
    return list(rows)


async def test_a_schedule_records_from_its_start_to_its_end_players_or_not(harness, server, db_session):
    # GIVEN Monday 20:15-20:45, nobody on the server, the clock at 20:00
    await _schedule(db_session, server, "20:15", "20:45")
    await harness.run(HOUR, step=10)

    rows = await _recordings(db_session)
    assert len(rows) == 1
    row = rows[0]
    assert (row.origin, row.status, row.stop_reason) == ("schedule", "saved", "schedule_end")
    assert row.started_at.replace(tzinfo=UTC).timestamp() == pytest.approx(MONDAY_20H + 15 * MIN, abs=10)
    assert row.ended_at.replace(tzinfo=UTC).timestamp() == pytest.approx(MONDAY_20H + 45 * MIN, abs=20)


async def test_two_overlapping_schedules_make_one_recording(harness, server, db_session):
    await _schedule(db_session, server, "20:10", "20:30")
    await _schedule(db_session, server, "20:20", "20:50")
    await harness.run(HOUR, step=10)
    rows = await _recordings(db_session)
    assert len(rows) == 1
    assert rows[0].started_at.replace(tzinfo=UTC).timestamp() == pytest.approx(MONDAY_20H + 10 * MIN, abs=10)
    assert rows[0].ended_at.replace(tzinfo=UTC).timestamp() == pytest.approx(MONDAY_20H + 50 * MIN, abs=20)


async def test_a_schedule_stopped_by_hand_waits_for_its_next_window(harness, server, member, db_session):
    await _schedule(db_session, server, "20:00", "21:00")
    await harness.run(10 * MIN, step=10)
    await harness.recorder.stop(server.id, member, "schedule")
    await harness.run(20 * MIN, step=10)
    rows = await _recordings(db_session)
    assert len(rows) == 1 and rows[0].stop_reason == "hand"
    assert harness.recorder.status(server.id)["schedule"] is None


# --- the master switch (D3) and the setting (D1) -----------------------------------------------------------------------


async def test_master_switch_stops_everything_then_turns_back_on(harness, server, member, db_session):
    harness.bot.join("Zip", "ucid-zip")
    await _schedule(db_session, server, "20:00", "23:00")
    await harness.run(2 * MIN, step=10)
    hand_id = await harness.recorder.start_recorder(server.id, member, None, "ucid-zip")
    await harness.run(1 * MIN, step=10)

    # WHEN it is turned off
    server.sitac_recording_off = True
    await db_session.commit()
    await harness.recorder.set_off(server.id, True, member)
    reads = harness.bot.reads
    await harness.run(10 * MIN, step=10)

    # THEN nothing runs nor reads, and both recordings are saved
    assert harness.bot.reads == reads
    status = harness.recorder.status(server.id)
    assert status == {"buffering": False, "recorder": None, "schedule": None}
    assert {(r.id == hand_id, r.stop_reason) for r in await _recordings(db_session)} == {
        (True, "switch"),
        (False, "switch"),
    }
    with pytest.raises(RecorderError) as refused:
        await harness.recorder.start_recorder(server.id, member, None, None)
    assert refused.value.reason == "recording_off"

    # WHEN it is turned back on: the buffer and the open schedule start again
    server.sitac_recording_off = False
    await db_session.commit()
    await harness.recorder.set_off(server.id, False, member)
    await harness.recorder.reload()
    await harness.run(1 * MIN, step=10)
    assert harness.recorder.status(server.id)["buffering"] is True
    assert harness.recorder.status(server.id)["schedule"] is not None


async def test_a_server_not_set_to_be_recorded_is_never_read(db_session, tmp_path):
    server = await recorded_server(db_session, sitac_recording=False)
    harness = Harness(db_session, tmp_path / "sitac")
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(5 * MIN, step=10)
    assert harness.bot.reads == 0
    assert not harness.recorder.buffer_folder(server.id).exists()


# --- a restart in the middle -------------------------------------------------------------------------------------------


async def test_a_restart_loses_nothing_but_the_gap(harness, server, member, db_session):
    # GIVEN a recorder running 10 minutes, flushed
    harness.bot.join("Zip", "ucid-zip")
    recording_id = await harness.recorder.start_recorder(server.id, member, None, "ucid-zip")
    await harness.run(10 * MIN, step=10)
    before = harness.clock.now
    # the backend stops (the shutdown writes what is pending) and comes back 3 minutes later
    await harness.recorder.shutdown()
    harness.clock.now += 3 * MIN
    harness.recorder = harness.make_recorder()

    # WHEN it runs on and is stopped
    await harness.run(5 * MIN, step=10)
    await harness.recorder.stop(server.id, member, "recorder")

    # THEN the one recording holds both parts, the gap said between them
    rows = await _recordings(db_session)
    assert [r.id for r in rows] == [recording_id]
    lines = harness.lines(harness.recorder.recording_folder(rows[0].folder))
    frames = _times(lines)
    assert min(frames) < before - 9 * MIN and max(frames) > before + 6 * MIN
    gaps = [line for line in lines if line["type"] == "gap"]
    assert len(gaps) == 1 and gaps[0]["since"] <= before and gaps[0]["t"] >= before + 3 * MIN
    assert not [t for t in frames if before < t < before + 3 * MIN]
    assert rows[0].stats["frames"]["blue"] == len([line for line in lines if line.get("view") == "blue"])


# --- the files ---------------------------------------------------------------------------------------------------------


def test_a_member_cut_short_by_a_crash_is_skipped(tmp_path):
    folder = tmp_path / "rec"
    (folder / "chunks").mkdir(parents=True)
    path = folder / "chunks" / sitac_store.chunk_name(100.0)
    good = gzip.compress(json.dumps({"t": 100.0, "type": "presence", "ucids": []}).encode() + b"\n")
    torn = gzip.compress(json.dumps({"t": 102.0, "type": "presence", "ucids": ["x"]}).encode() + b"\n")[:-6]
    path.write_bytes(good + torn)
    assert sitac_store.read_chunk(path) == [{"t": 100.0, "type": "presence", "ucids": []}]


async def test_nothing_is_written_under_the_free_space_floor(harness, server):
    harness.recorder.guard.free_bytes = lambda: 10 * 1024 * 1024
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(2 * MIN, step=10)
    assert harness.lines(harness.recorder.buffer_folder(server.id)) == []


async def test_saved_recordings_go_after_the_retention_unless_kept(harness, server, member, db_session):
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(5 * MIN, step=10)
    old_id = await harness.recorder.save_buffer(server.id, member, None, None)
    kept_id = await harness.recorder.save_buffer(server.id, member, None, None)
    kept = await _row(db_session, kept_id)
    kept.keep = True
    await db_session.commit()
    old_folder = harness.recorder.recording_folder((await _row(db_session, old_id)).folder)

    removed = await purge_expired(db_session, harness.root, datetime.now(UTC) + timedelta(days=60))

    assert removed == 1
    assert [r.id for r in await _recordings(db_session)] == [kept_id]
    assert not old_folder.exists()


def test_a_cut_in_the_middle_of_a_chunk_rebuilds_its_keyframe(tmp_path):
    # GIVEN one chunk: its keyframe, a whole frame, a zone drawn, then moving parts
    source, target = tmp_path / "buffer", tmp_path / "rec"
    writer = sitac_store.TrackWriter(source, chunk_seconds=300, slow_seconds=10)
    writer.open_chunk(100.0, {"zones": [], "notes": [], "cards": []}, ["u1"])
    writer.add_frame(100.0, "blue", {"players": [{"name": "A", "lat": 1}], "units": ["SAM"]})
    writer.add_line({"t": 101.0, "type": "change", "object": "zone", "op": "create", "id": 1, "data": {"id": 1}})
    writer.add_frame(102.0, "blue", {"players": [{"name": "A", "lat": 2}], "units": ["SAM"]})
    writer.add_frame(104.0, "blue", {"players": [{"name": "A", "lat": 3}], "units": ["SAM"]})
    writer.flush()

    # WHEN it is cut from 103
    stats, ucids, first_t, _mission = sitac_store.cut(source, target, 103.0, 200.0)

    # THEN the copy starts at its first frame with the zone drawn before, and a whole frame made of the one of 100 and
    # the moving parts up to 104
    lines = sitac_store.read_lines(target)
    assert first_t == 104.0 and ucids == {"u1"}
    assert lines == [
        {"t": 104.0, "type": "objects", "data": {"zones": [{"id": 1}], "notes": [], "cards": []}},
        {"t": 104.0, "type": "presence", "ucids": ["u1"]},
        {
            "t": 104.0,
            "type": "frame",
            "view": "blue",
            "full": True,
            "data": {"players": [{"name": "A", "lat": 3}], "units": ["SAM"]},
        },
    ]
    assert stats.frames == {"blue": 1}


# --- the radio (D14) ---------------------------------------------------------------------------------------------------


async def test_a_radio_copy_cut_by_a_restart_is_done_at_the_next_start(harness, server, member, db_session):
    # GIVEN a recording saved, its radio copy not done when the backend stopped
    recording_id = await harness.recorder.start_recorder(server.id, member, None, None)
    await harness.run(2 * MIN, step=10)
    await harness.recorder.stop(server.id, member, "recorder")
    row = await _row(db_session, recording_id)
    assert row.radio_status == "pending"
    harness.radio.clear()

    # WHEN the backend starts again
    harness.recorder = harness.make_recorder()
    await harness.run(10, step=10)
    await asyncio.sleep(0)

    # THEN the copy is started again
    assert harness.radio == [recording_id]


async def test_a_radio_copy_that_breaks_says_so(harness, server, member, db_session, monkeypatch):
    # GIVEN a recording saved, and a gateway whose stream breaks
    from app.services import sitac_radio

    async def broken(*_args):
        raise OSError("connection reset")

    monkeypatch.setattr(sitac_radio, "_fetch", broken)
    recording_id = await harness.recorder.start_recorder(server.id, member, None, None)
    await harness.run(2 * MIN, step=10)
    await harness.recorder.stop(server.id, member, "recorder")

    # WHEN the real copy runs
    await sitac_radio.copy(harness.recorder, recording_id)

    # THEN the row says it failed, instead of staying pending
    row = await _row(db_session, recording_id)
    assert (row.radio_status, row.radio_note) == ("failed", "La copie de la radio a échoué.")


async def test_the_radio_of_a_buffer_saved_over_days_is_copied_flight_by_flight(
    harness, server, member, db_session, monkeypatch
):
    # GIVEN half an hour of flight, three days with nobody, half an hour of flight, all of it saved from the buffer
    from app.services import sitac_radio, srs_gateway

    for pause in (3 * 24 * HOUR, 0):
        harness.bot.join("Zip", "ucid-zip")
        await harness.run(30 * MIN, step=10)
        harness.bot.leave_all()
        await harness.run(MIN, step=10)
        harness.clock.now += pause
    recording_id = await harness.recorder.save_buffer(server.id, member, None, None)
    _since, _until, segments = await harness.recorder.buffer(server.id)
    assert len(segments) == 2

    # and a gateway that lists 24 h at most, with a blue transmission in each flight
    said = [
        {"id": i, "coalition": 2, "started_at": sitac_store.iso(a + 60), "ended_at": sitac_store.iso(a + 65)}
        for i, (a, _b) in enumerate(segments)
    ]

    class Mix:
        async def body(self):
            yield b"OggS"

        async def aclose(self):
            pass

    async def recorded(port, since, until):
        if until - since > timedelta(hours=24):
            raise srs_gateway.RecordingError("La passerelle SRS refuse de donner la radio enregistrée.")
        return [
            t
            for t in said
            if sitac_store.iso(since.timestamp()) <= t["started_at"] <= sitac_store.iso(until.timestamp())
        ]

    async def open_mix(*_args):
        return Mix()

    async def srs_port(_name):
        return 5302

    monkeypatch.setattr(srs_gateway, "is_enabled", lambda: True)
    monkeypatch.setattr(srs_gateway, "recorded_transmissions", recorded)
    monkeypatch.setattr(srs_gateway, "open_mix", open_mix)
    monkeypatch.setattr(sitac_radio, "srs_port", srs_port)

    # WHEN its radio is copied
    await sitac_radio.copy(harness.recorder, recording_id)

    # THEN there is one track per flight, on the segments its player shows
    row = await _row(db_session, recording_id)
    assert (row.radio_status, row.radio_note) == ("saved", None)
    folder = harness.recorder.recording_folder(row.folder)
    tracks = sitac_store.read_manifest(folder)["radio"]
    assert [t["file"] for t in tracks] == ["radio/blue-00.ogg", "radio/blue-01.ogg"]
    found = sitac_store.scan(folder)
    shown = sitac_store.flight_segments(found["first"], found["last"], found["gaps"])
    assert [(t["since"], t["until"]) for t in tracks] == [(sitac_store.iso(a), sitac_store.iso(b)) for a, b in shown]


# --- what the player reads (ticket 03) ---------------------------------------------------------------------------------


async def test_a_save_from_the_buffer_is_cut_in_chunks_each_on_a_keyframe(harness, server, member, db_session):
    # GIVEN 20 min of flight in the buffer
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(20 * MIN, step=10)

    # WHEN it is saved
    recording_id = await harness.recorder.save_buffer(server.id, member, None, None)

    # THEN the copy is in chunks of SITAC_RECORDING_CHUNK_SECONDS, each opening on the objects, the players, the
    # mission and a whole frame of each view: the player reads one without what comes before
    folder = harness.recorder.recording_folder((await _row(db_session, recording_id)).folder)
    chunks = sitac_store.list_chunks(folder)
    assert len(chunks) >= 4
    for _start, path in chunks:
        head = sitac_store.read_chunk(path)[:6]
        assert [line["type"] for line in head[:3]] == ["objects", "presence", "mission"]
        assert head[2]["theatre"] == "Caucasus"
        assert {line["view"] for line in head if line["type"] == "frame" and line["full"]} == {
            "blue",
            "red",
            "game_master",
        }


async def test_the_mission_is_written_again_when_another_one_loads(harness, server):
    # GIVEN a minute of a Caucasus mission in the buffer
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(1 * MIN, step=10)

    # WHEN the server loads another mission
    harness.bot.read_server = _other_mission(harness.bot.read_server)
    harness.recorder.read_server = harness.bot.read_server
    await harness.run(1 * MIN, step=10)

    # THEN the buffer names the new one when it comes, the player loads its map
    missions = [line for line in harness.lines(harness.recorder.buffer_folder(server.id)) if line["type"] == "mission"]
    assert [m["theatre"] for m in missions] == ["Caucasus", "Syria"]


async def test_a_save_from_the_buffer_keeps_the_mission_it_opens_on(harness, server, member, db_session):
    # GIVEN a minute of a Caucasus mission in the buffer, then another mission loaded
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(1 * MIN, step=10)
    first_minute = harness.clock.now
    harness.bot.read_server = _other_mission(harness.bot.read_server)
    harness.recorder.read_server = harness.bot.read_server
    await harness.run(1 * MIN, step=10)

    # WHEN the first minute is saved, the other mission flying
    recording_id = await harness.recorder.save_buffer(server.id, member, None, first_minute - 5)

    # THEN the recording names the mission of its period, in the list and in its manifest
    row = await _row(db_session, recording_id)
    assert row.theatre == "Caucasus"
    manifest = sitac_store.read_manifest(harness.recorder.recording_folder(row.folder))
    assert manifest["mission"]["theatre"] == "Caucasus"


def _other_mission(read):
    async def other(bot_name):
        entry = await read(bot_name)
        return {**entry, "mission": {"name": "Other", "theatre": "Syria"}}

    return other


def test_a_member_too_large_to_hold_is_read_as_a_stream(tmp_path, monkeypatch):
    # GIVEN a chunk written as one gzip member (a period cut in one go before ticket 03)
    monkeypatch.setattr(sitac_store, "MEMBER_HELD_BYTES", 1000)
    monkeypatch.setattr(sitac_store, "READ_BLOCK", 512)
    path = tmp_path / "chunks" / sitac_store.chunk_name(100.0)
    path.parent.mkdir()
    lines = [{"t": 100.0 + i, "type": "presence", "ucids": [f"u{i}"]} for i in range(500)]
    path.write_bytes(gzip.compress(b"".join(json.dumps(line).encode() + b"\n" for line in lines)))

    # WHEN it is read, and when only its start is read
    read = sitac_store.read_chunk(path)
    window = sitac_store.window(tmp_path, "blue", 100.0, 110.0)

    # THEN every line comes, in order; the window stops at its end
    assert read == lines
    assert [line["t"] for line in window["lines"]] == [100.0 + i for i in range(1, 11)]
    assert window["presence"] == ["u0"]


def test_the_segments_of_a_recording_leave_out_its_pauses_and_not_its_short_gaps():
    # GIVEN a gap of 10 s (a restart) and one of 400 s (nobody on the server)
    gaps = [(150.0, 160.0), (300.0, 700.0)]
    # WHEN the time axis is made
    # THEN the pause splits it, the short gap does not; an empty recording has none
    assert sitac_store.flight_segments(100.0, 1000.0, gaps) == [(100.0, 300.0), (700.0, 1000.0)]
    assert sitac_store.flight_segments(None, None, []) == []


# --- the database or the disk fails at a start or a stop (website-2026#366) ---------------------------------------------


def _folders(harness) -> list:
    root = harness.recorder.root / "recordings"
    return list(root.iterdir()) if root.is_dir() else []


@pytest.mark.parametrize("head", [False, True])
async def test_a_start_by_hand_the_database_refuses_leaves_nothing_and_can_be_asked_again(
    harness, server, member, db_session, head
):
    # GIVEN a pilot in flight, and a database that fails at the next commit
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(10 * MIN, step=5)
    since = harness.clock.now - 5 * MIN if head else None
    harness.failing_sessions = 1

    # WHEN the recorder is started
    with pytest.raises(DatabaseDown):
        await harness.recorder.start_recorder(server.id, member, since, None)

    # THEN nothing is recording, no folder nor row is left
    assert harness.recorder.status(server.id)["recorder"] is None
    assert _folders(harness) == []
    assert await _recordings(db_session) == []

    # WHEN it is asked again, THEN it records, and its stop saves it
    recording_id = await harness.recorder.start_recorder(server.id, member, since, None)
    await harness.run(1 * MIN, step=5)
    assert await harness.recorder.stop(server.id, member, "recorder") == recording_id
    assert (await _row(db_session, recording_id)).status == "saved"
    assert len(_folders(harness)) == 1


async def test_a_start_whose_head_cannot_be_cut_leaves_nothing(harness, server, member, db_session, monkeypatch):
    # GIVEN a disk that fails while the head is cut from the buffer
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(10 * MIN, step=5)

    def broken(*_args):
        raise OSError("disk")

    monkeypatch.setattr(sitac_store, "cut", broken)

    # WHEN
    with pytest.raises(OSError):
        await harness.recorder.start_recorder(server.id, member, harness.clock.now - 5 * MIN, None)

    # THEN
    assert harness.recorder.status(server.id)["recorder"] is None
    assert _folders(harness) == []
    assert await _recordings(db_session) == []


async def test_a_scheduled_start_the_database_refuses_is_tried_again_and_the_buffer_goes_on(
    harness, server, db_session
):
    # GIVEN a schedule that opens at 20:01, and a pilot in flight before it
    await _schedule(db_session, server, "20:01", "22:00")
    harness.bot.join("Zip", "ucid-zip")
    await harness.run(1 * MIN, step=5)
    started = harness.clock.now

    # WHEN the database fails at the schedule's start (the pass reads the settings first)
    await harness.recorder.refresh()
    harness.failing_sessions = 1
    await harness.run(20, step=5)

    # THEN nothing is left of that start, and the buffer has missed no pass
    assert harness.failing_sessions == 0
    assert harness.recorder.status(server.id)["schedule"] is None
    assert _folders(harness) == []
    times = _times(harness.lines(harness.recorder.buffer_folder(server.id)))
    assert started in times and started + 5 in times

    # WHEN the database is back, THEN the evening is recorded, in one row
    await harness.run(1 * MIN, step=5)
    [row] = await _recordings(db_session)
    assert (row.status, row.origin) == ("recording", "schedule")
    assert harness.recorder.status(server.id)["schedule"]["id"] == row.id
    assert len(_folders(harness)) == 1


async def test_a_stop_by_hand_the_database_refuses_keeps_the_recording_until_it_is_asked_again(
    harness, server, member, db_session
):
    # GIVEN a recording being made
    harness.bot.join("Zip", "ucid-zip")
    recording_id = await harness.recorder.start_recorder(server.id, member, None, "ucid-zip")
    await harness.run(1 * MIN, step=5)

    # WHEN the database fails at its stop
    harness.failing_sessions = 1
    with pytest.raises(DatabaseDown):
        await harness.recorder.stop(server.id, member, "recorder")

    # THEN the recorder says what the database says: it still records
    assert harness.recorder.status(server.id)["recorder"]["id"] == recording_id
    assert (await _row(db_session, recording_id)).status == "recording"
    await harness.run(1 * MIN, step=5)

    # WHEN it is stopped again, THEN it is saved for good, with what was flown in between
    await harness.recorder.stop(server.id, member, "recorder")
    row = await _row(db_session, recording_id)
    assert (row.status, row.stop_reason) == ("saved", "hand")
    assert row.ended_at.replace(tzinfo=UTC).timestamp() >= harness.clock.now - 10
    await harness.run(2 * MIN, step=5)
    assert harness.recorder.status(server.id)["recorder"] is None
    assert harness.radio == [recording_id]


async def test_a_schedule_stopped_by_hand_is_not_skipped_when_the_database_refuses(harness, server, member, db_session):
    # GIVEN a schedule's recording
    await _schedule(db_session, server, "20:00", "22:00")
    await harness.run(1 * MIN, step=5)

    # WHEN the database fails at its stop by hand
    harness.failing_sessions = 1
    with pytest.raises(DatabaseDown):
        await harness.recorder.stop(server.id, member, "schedule")

    # THEN the recording goes on, and its window is not marked as skipped
    state = harness.recorder.servers[server.id]
    assert state.scheduled is not None
    assert state.skip_until is None


async def test_an_automatic_stop_the_database_refuses_is_tried_again(harness, server, db_session):
    # GIVEN a schedule's recording that reaches its end
    await _schedule(db_session, server, "20:00", "20:10")
    await harness.run(10 * MIN, step=5)
    [row] = await _recordings(db_session)
    await harness.recorder.refresh()

    # WHEN the database fails at that stop, once
    harness.failing_sessions = 1
    await harness.recorder.tick()
    assert harness.failing_sessions == 0
    assert (await _row(db_session, row.id)).status == "recording"
    await harness.run(1 * MIN, step=5)

    # THEN a later pass saves it, once
    row = await _row(db_session, row.id)
    assert (row.status, row.stop_reason) == ("saved", "schedule_end")
    assert harness.recorder.status(server.id)["schedule"] is None
    assert harness.radio == [row.id]


async def test_the_master_switch_the_database_refuses_records_nothing_more(harness, server, member, db_session):
    # GIVEN a recording being made
    harness.bot.join("Zip", "ucid-zip")
    recording_id = await harness.recorder.start_recorder(server.id, member, None, "ucid-zip")
    await harness.run(1 * MIN, step=5)
    server.sitac_recording_off = True
    await db_session.commit()

    # WHEN the database fails while the switch stops it
    harness.failing_sessions = 1
    with pytest.raises(DatabaseDown):
        await harness.recorder.set_off(server.id, True, member)
    reads = harness.bot.reads
    await harness.run(1 * MIN, step=5)

    # THEN nothing more is read, and a later pass saves the recording
    assert harness.bot.reads == reads
    row = await _row(db_session, recording_id)
    assert (row.status, row.stop_reason) == ("saved", "switch")

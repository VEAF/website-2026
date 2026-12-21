"""The radio inside a Tacview download: its period on the real clock, its name on the telemetry clock, the zip."""

import io
import zipfile
from datetime import UTC, datetime, timedelta

import pytest

from app.services import acmi_bookmarks, dcsbot, replay_radio, srs_gateway
from app.services.replay_clock import PAUSED, RUNNING, Run
from tests.factories import UserFactory

REAL = datetime(2026, 12, 18, 20, 30, tzinfo=UTC)  # RecordingTime: the real time of offset 0
MISSION = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)  # ReferenceTime: the mission time of offset 0
RECORDING = {
    "id": 46,
    "server_name": "VEAF - Privé 1",
    "duration": 5400.5,
    "reference_time": "2026-06-01T12:00:00",
    "recording_time": "2026-12-18T20:30:00",
}


def test_the_whole_file_takes_its_whole_length_and_is_named_on_the_mission_clock():
    # GIVEN: RECORDING, offset 0 at 12:00 mission time

    # WHEN
    start, end, starts_at = replay_radio.cut_of(RECORDING, None)

    # THEN
    assert (start, end) == (0.0, 5400.5)
    assert starts_at == MISSION
    assert replay_radio.stamp(starts_at) == "20260601T120000Z"


def test_a_reference_time_between_two_seconds_moves_the_radio_start_to_the_next_one():
    # GIVEN: offset 0 shows 12:00:00.400; the name holds whole seconds only
    recording = {**RECORDING, "reference_time": "2026-06-01T12:00:00.400"}

    # WHEN
    start, _, starts_at = replay_radio.cut_of(recording, None)

    # THEN: 0:00 of the track is the frame Tacview shows at 12:00:01, 0.6 s into the file
    assert starts_at == MISSION + timedelta(seconds=1)
    assert start == pytest.approx(0.6)


@pytest.mark.parametrize(
    ("created", "deleted", "start_s", "end_s", "shown_s"),
    [
        (20.0, 4000.0, 10.0, 4010.0, 10),  # the bot's 10 s margin on each side
        (25.7, 900.0, 15.7, 910.0, 15),  # the cut's ReferenceTime moves by whole seconds only
        (4.0, 5398.0, 0.0, 5400.5, 0),  # the margin stops at the file's ends
    ],
)
def test_a_flight_takes_the_offsets_of_the_bots_cut(created, deleted, start_s, end_s, shown_s):
    # GIVEN
    flight = {"object_id": 2049, "created_offset": created, "deleted_offset": deleted}

    # WHEN
    start, end, starts_at = replay_radio.cut_of(RECORDING, flight)

    # THEN: the cut's offset 0 is the frame at `start_s` of the file, shown at ReferenceTime + int(start_s)
    assert start == pytest.approx(start_s)
    assert end == pytest.approx(end_s)
    assert starts_at == MISSION + timedelta(seconds=shown_s)


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"recording_time": None}, "ne dit pas à quelle heure"),
        ({"reference_time": "pas une date"}, "ne dit pas à quelle heure"),
        ({"duration": 6 * 3600 + 1}, "plus de 6 heures"),
        ({"duration": 0}, "trop court"),
    ],
)
def test_no_radio_cut_says_why(change, reason):
    # WHEN
    result = replay_radio.cut_of({**RECORDING, **change}, None)

    # THEN
    assert isinstance(result, str) and reason in result


def test_a_long_file_still_gives_the_radio_of_a_flight():
    # GIVEN
    recording = {**RECORDING, "duration": 10 * 3600}

    # WHEN
    result = replay_radio.cut_of(recording, {"created_offset": 100.0, "deleted_offset": 3700.0})

    # THEN
    assert not isinstance(result, str)


# --- the segments of the mix ---


def _run(offset, length, wall_s, slack=5.0):
    return Run(offset, length, REAL + timedelta(seconds=wall_s), slack)


# the file opens at REAL, runs 100 s, pauses 1 h, runs 600 s, pauses 90 s, runs 300 s
RUNS = [_run(0, 100, 0, slack=0), _run(100, 600, 3700), _run(700, 300, 4390)]


def test_each_run_is_a_segment_placed_at_its_tacview_time_reaching_a_minute_beyond_it():
    # WHEN
    segments = replay_radio.segments_of(RUNS, 0.0, 1000.0)

    # THEN: the first starts with the file; a long pause is a minute wide on each side; a short pause is shared
    first, second, third = segments
    assert (first.since, first.until, first.at) == (REAL, REAL + timedelta(seconds=160), 0.0)
    assert (second.since, second.until, second.at) == (
        REAL + timedelta(seconds=3640),
        REAL + timedelta(seconds=4345),
        40.0,
    )
    assert (third.since, third.until, third.at) == (
        REAL + timedelta(seconds=4345),
        REAL + timedelta(seconds=4750),
        655.0,
    )
    # a transmission keeps its place in Tacview, whatever the pauses before it
    assert second.position(REAL + timedelta(seconds=3710)) == 110.0
    assert third.position(REAL + timedelta(seconds=4400)) == 710.0
    # one made during the long pause is in no segment
    assert all(s.position(REAL + timedelta(seconds=1800)) is None for s in segments)


def test_a_flight_keeps_only_the_segments_it_reaches_in_its_own_time():
    # GIVEN: a flight cut from 200 s to 500 s of the file

    # WHEN
    segments = replay_radio.segments_of(RUNS, 200.0, 500.0)

    # THEN: the second run alone; its place counts from the cut's start
    assert len(segments) == 1
    assert segments[0].position(REAL + timedelta(seconds=3800)) == 0.0


# --- the plan ---


def _rows(*rows):
    return {"samples": [{"time": t.isoformat(), "status": status, "mission_time": value} for t, status, value in rows]}


@pytest.fixture
def radio_world(monkeypatch):
    """A recorded server, the bot's clock of RECORDING (2 h 30 runs with a 1 h pause after 30 min), the gateway's
    transmissions."""
    world = type("World", (), {})()
    # mission time 12:00 at offset 0 (UTC map): 43200
    world.clock = _rows(
        (REAL + timedelta(seconds=60), RUNNING, 43200 + 0),
        (REAL + timedelta(seconds=1830), PAUSED, 43200 + 1800),
        (REAL + timedelta(seconds=5370), PAUSED, 43200 + 1800),
        (REAL + timedelta(seconds=5430), RUNNING, 43200 + 1800),
        (REAL + timedelta(seconds=5490), RUNNING, 43200 + 1850),
    )
    world.transmissions = [
        {
            "id": 1,
            "coalition": 2,
            "started_at": "2026-12-18T20:40:00Z",  # 600 s into the file
            "frequency_mhz": 251.0,
            "modulation": "AM",
            "sender": "Enfield 1-1",
        },
        {"id": 2, "coalition": 0, "started_at": "2026-12-18T21:15:00Z"},  # during the pause
        {"id": 3, "coalition": 1, "started_at": "2026-12-18T22:00:00Z"},  # 25 min after the resume
    ]
    world.listed = []

    async def servers():
        return [{"name": RECORDING["server_name"], "srs_port": 5102, "private": False}]

    async def clock(recording_id):
        if world.clock is None:
            raise dcsbot.ReplayBotError(404, "no clock")
        return world.clock

    async def recorded(port, since, until):
        world.listed.append((port, since, until))
        return world.transmissions

    monkeypatch.setattr(srs_gateway, "is_enabled", lambda: True)
    monkeypatch.setattr(srs_gateway, "srs_servers", servers)
    monkeypatch.setattr(srs_gateway, "recorded_transmissions", recorded)
    monkeypatch.setattr(dcsbot, "get_replay_clock", clock)
    return world


def _member():
    return UserFactory.build(roles="ROLE_USER", status=2)


@pytest.mark.asyncio
async def test_the_plan_places_the_radio_on_the_runs_and_leaves_the_pause_out(radio_world):
    # WHEN
    found = await replay_radio.plan(_member(), RECORDING, None)

    # THEN: the transmission made during the pause is in no track
    assert found.reason is None
    assert [(t.side, t.transmissions) for t in found.tracks] == [("blue", 1), ("red", 1)]
    assert found.length == 5400.5 and found.starts_at == MISSION
    first, second = found.segments
    assert first.position(REAL + timedelta(seconds=600)) == 600.0
    # resumed between 5370 and 5430 s of real time, at 1800 s of Tacview: the middle, 5400
    assert second.position(REAL + timedelta(seconds=5400 + 1500)) == pytest.approx(1800 + 1500, abs=31)
    # the gateway lists the whole real period of the file
    assert radio_world.listed == [(5102, REAL, second.until)]
    # a bookmark per transmission heard, at the telemetry time its track plays it
    assert [b.at for b in found.bookmarks] == [
        MISSION + timedelta(seconds=600),
        MISSION + timedelta(seconds=second.position(datetime(2026, 12, 18, 22, 0, tzinfo=UTC))),
    ]
    assert found.bookmarks[0].text == "251.000 AM — Enfield 1-1 (bleus)"


@pytest.mark.asyncio
async def test_without_the_bots_clock_there_is_no_radio_rather_than_a_wrong_one(radio_world):
    # GIVEN
    radio_world.clock = None

    # WHEN
    found = await replay_radio.plan(_member(), RECORDING, None)

    # THEN
    assert found.tracks == [] and "n'a pas gardé l'horloge" in found.reason
    assert radio_world.listed == []


@pytest.mark.parametrize(
    ("disposition", "acmi", "archive"),
    [
        (
            'attachment; filename="Tacview-20261218-DCS-Foothold.zip.acmi"',
            "Tacview-20261218-DCS-Foothold.zip.acmi",
            "Tacview-20261218-DCS-Foothold.zip",
        ),
        ('attachment; filename="Tacview-46-Viper.acmi"', "Tacview-46-Viper.acmi", "Tacview-46-Viper.zip"),
        ('attachment; filename="..\\\\evil/x.acmi"', "x.acmi", "x.zip"),
        (None, "replay-46.acmi", "replay-46.zip"),
    ],
)
def test_names(disposition, acmi, archive):
    # GIVEN: the bot's Content-Disposition, or none

    # WHEN
    name = replay_radio.acmi_name(disposition, "replay-46.acmi")

    # THEN: never a path, and the zip takes the recording's name
    assert name == acmi
    assert replay_radio.zip_name(name) == archive


# --- the zip ---


class FakeDownload:
    content_length = None

    def __init__(self, chunks):
        self.chunks = chunks
        self.closed = False

    async def body(self):
        for chunk in self.chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


class FakeMix(FakeDownload):
    def __init__(self, chunks, extension="mp3"):
        super().__init__(chunks)
        self.extension = extension


def _plan() -> replay_radio.RadioPlan:
    return replay_radio.RadioPlan(
        srs_port=5102,
        segments=[replay_radio.Segment(REAL, REAL + timedelta(hours=1), 0.0)],
        length=3600.0,
        starts_at=MISSION,
        tracks=[
            replay_radio.RadioTrack("blue", "bleus", (2, 0), 12, "Radio bleus 20260601T120000Z.mp3"),
            replay_radio.RadioTrack("red", "rouges", (1, 0), 3, "Radio rouges 20260601T120000Z.mp3"),
        ],
    )


async def _unzip(body) -> zipfile.ZipFile:
    data = b"".join([chunk async for chunk in body])
    return zipfile.ZipFile(io.BytesIO(data))


@pytest.mark.asyncio
async def test_the_zip_holds_the_acmi_then_one_track_per_side_then_a_readme(monkeypatch):
    # GIVEN
    asked = []
    mixes = []

    async def open_mix(port, length, segments, coalitions, audio_format="ogg", effects="none"):
        asked.append((port, length, segments, coalitions, audio_format, effects))
        mixes.append(FakeMix([b"OggS", bytes([coalitions[0]]) * 3]))
        return mixes[-1]

    monkeypatch.setattr(srs_gateway, "open_mix", open_mix)
    download = FakeDownload([b"FileType=text/acmi/tacview\n", b"#0\n"])

    # WHEN
    archive = await _unzip(replay_radio.zip_body(download, "Tacview-46-Viper.acmi", _plan()))

    # THEN
    assert archive.testzip() is None
    assert archive.namelist() == [
        "Tacview-46-Viper.acmi",
        "Radio bleus 20260601T120000Z.mp3",
        "Radio rouges 20260601T120000Z.mp3",
        "LISEZ-MOI.txt",
    ]
    assert archive.read("Tacview-46-Viper.acmi") == b"FileType=text/acmi/tacview\n#0\n"
    assert archive.getinfo("Tacview-46-Viper.acmi").compress_type == zipfile.ZIP_DEFLATED
    assert archive.read("Radio bleus 20260601T120000Z.mp3") == b"OggS\x02\x02\x02"
    assert archive.getinfo("Radio bleus 20260601T120000Z.mp3").compress_type == zipfile.ZIP_STORED
    segments = _plan().segments
    # MP3 for Tacview; the voice as an SRS client plays it
    assert asked == [
        (5102, 3600.0, segments, (2, 0), "mp3", "radio"),
        (5102, 3600.0, segments, (1, 0), "mp3", "radio"),
    ]
    readme = archive.read("LISEZ-MOI.txt").decode()
    assert "Radio bleus 20260601T120000Z.mp3 : 12 émission(s)" in readme
    assert "Pistes manquantes" not in readme
    assert "ouvrir une piste .mp3" in readme and "codecs" not in readme and ".ogg" not in readme
    assert download.closed and all(m.closed for m in mixes)


@pytest.mark.asyncio
async def test_the_acmi_of_the_zip_carries_a_bookmark_per_transmission(monkeypatch):
    # GIVEN: a transmission 90 s after the track's start; the file's offset 0 is 30 s before it
    async def open_mix(port, length, segments, coalitions, audio_format="ogg", effects="none"):
        return FakeMix([b"ID3"])

    monkeypatch.setattr(srs_gateway, "open_mix", open_mix)
    radio = _plan()
    radio.bookmarks = [acmi_bookmarks.Bookmark(MISSION + timedelta(seconds=90), "251.000 AM — Enfield 1-1 (bleus)")]
    download = FakeDownload(
        [b"FileType=text/acmi/tacview\nFileVersion=2.2\n0,ReferenceTime=2026-06-01T11:59:30Z\n#0\n", b"#200\n"]
    )

    # WHEN
    archive = await _unzip(replay_radio.zip_body(download, "Tacview-46-Viper.acmi", radio))

    # THEN
    acmi = archive.read("Tacview-46-Viper.acmi").decode()
    assert acmi.endswith("#0\n#120\n0,Event=Bookmark|251.000 AM — Enfield 1-1 (bleus)\n#200\n")
    assert "Repères" in archive.read("LISEZ-MOI.txt").decode()


@pytest.mark.asyncio
async def test_a_gateway_older_than_mp3_gives_an_ogg_track_and_the_readme_says_tacview_will_not_play_it(monkeypatch):
    # GIVEN: the gateway ignores `format` and sends Ogg Opus
    async def open_mix(port, length, segments, coalitions, audio_format="ogg", effects="none"):
        return FakeMix([b"OggS"], extension="ogg")

    monkeypatch.setattr(srs_gateway, "open_mix", open_mix)

    # WHEN
    archive = await _unzip(replay_radio.zip_body(FakeDownload([b"x"]), "a.acmi", _plan()))

    # THEN: named for what it is, the time stamp Tacview syncs on kept
    assert archive.namelist() == [
        "a.acmi",
        "Radio bleus 20260601T120000Z.ogg",
        "Radio rouges 20260601T120000Z.ogg",
        "LISEZ-MOI.txt",
    ]
    readme = archive.read("LISEZ-MOI.txt").decode()
    assert "Radio bleus 20260601T120000Z.ogg : 12 émission(s)" in readme
    assert "Tacview ne la lit pas" in readme


@pytest.mark.asyncio
async def test_a_track_the_gateway_cannot_mix_is_left_out_and_the_readme_says_why(monkeypatch):
    # GIVEN
    async def open_mix(port, length, segments, coalitions, audio_format="ogg", effects="none"):
        if coalitions[0] == 1:
            raise srs_gateway.RecordingError("La passerelle SRS prépare déjà une autre piste.")
        return FakeMix([b"OggS"])

    monkeypatch.setattr(srs_gateway, "open_mix", open_mix)

    # WHEN
    archive = await _unzip(replay_radio.zip_body(FakeDownload([b"x"]), "Tacview.zip.acmi", _plan()))

    # THEN: the whole file is already an archive, stored as it is
    assert archive.getinfo("Tacview.zip.acmi").compress_type == zipfile.ZIP_STORED
    assert "Radio rouges 20260601T120000Z.mp3" not in archive.namelist()
    readme = archive.read("LISEZ-MOI.txt").decode()
    assert "Pistes manquantes" in readme
    assert "Radio rouges 20260601T120000Z.mp3 : La passerelle SRS prépare déjà une autre piste." in readme


@pytest.mark.asyncio
async def test_a_mix_that_stops_half_way_leaves_a_readable_zip(monkeypatch):
    # GIVEN
    class Broken(FakeMix):
        async def body(self):
            yield b"OggS"
            raise OSError("connection reset")

    broken = Broken([])

    async def open_mix(port, length, segments, coalitions, audio_format="ogg", effects="none"):
        return broken if coalitions[0] == 2 else FakeMix([b"OggS"])

    monkeypatch.setattr(srs_gateway, "open_mix", open_mix)

    # WHEN
    archive = await _unzip(replay_radio.zip_body(FakeDownload([b"x"]), "a.acmi", _plan()))

    # THEN
    assert archive.testzip() is None
    assert "piste incomplète" in archive.read("LISEZ-MOI.txt").decode()
    assert broken.closed


def test_a_segment_stops_at_the_cut_so_the_gateway_reads_only_the_flight():
    # GIVEN: a flight cut from 300 s to 400 s, inside the second run (100 s to 700 s, from REAL + 3700)

    # WHEN
    [segment] = replay_radio.segments_of(RUNS, 300.0, 400.0)

    # THEN: the segment covers the cut on the real clock, not the whole run
    assert segment.since == REAL + timedelta(seconds=3900)
    assert segment.until == REAL + timedelta(seconds=4000)
    assert segment.at == 0.0

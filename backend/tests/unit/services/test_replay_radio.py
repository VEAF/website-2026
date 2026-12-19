"""The radio inside a Tacview download: its period on the real clock, its name on the telemetry clock, the zip."""

import io
import zipfile
from datetime import UTC, datetime, timedelta

import pytest

from app.services import replay_radio, srs_gateway

REAL = datetime(2026, 12, 18, 20, 30, tzinfo=UTC)  # RecordingTime: the real time of offset 0
MISSION = datetime(2026, 6, 1, 12, 0, tzinfo=UTC)  # ReferenceTime: the mission time of offset 0
RECORDING = {
    "id": 46,
    "server_name": "VEAF - Privé 1",
    "duration": 5400.5,
    "reference_time": "2026-06-01T12:00:00",
    "recording_time": "2026-12-18T20:30:00",
}


def test_the_whole_file_takes_its_whole_period_and_is_named_on_the_mission_clock():
    # GIVEN: RECORDING, offset 0 at 20:30 real time and 12:00 mission time

    # WHEN
    since, until, starts_at = replay_radio.period_of(RECORDING, None)

    # THEN
    assert since == REAL
    assert until == REAL + timedelta(seconds=5400.5)
    assert starts_at == MISSION
    assert replay_radio.stamp(starts_at) == "20260601T120000Z"


def test_a_reference_time_between_two_seconds_moves_the_radio_start_to_the_next_one():
    # GIVEN: offset 0 shows 12:00:00.400; the name holds whole seconds only
    recording = {**RECORDING, "reference_time": "2026-06-01T12:00:00.400"}

    # WHEN
    since, _, starts_at = replay_radio.period_of(recording, None)

    # THEN: 0:00 of the track is the frame Tacview shows at 12:00:01, 0.6 s into the file
    assert starts_at == MISSION + timedelta(seconds=1)
    assert since == REAL + timedelta(seconds=0.6)


@pytest.mark.parametrize(
    ("created", "deleted", "since_s", "until_s", "shown_s"),
    [
        (20.0, 4000.0, 10.0, 4010.0, 10),  # the bot's 10 s margin on each side
        (25.7, 900.0, 15.7, 910.0, 15),  # the cut's ReferenceTime moves by whole seconds only
        (4.0, 5398.0, 0.0, 5400.5, 0),  # the margin stops at the file's ends
    ],
)
def test_a_flight_takes_the_period_of_the_bots_cut(created, deleted, since_s, until_s, shown_s):
    # GIVEN
    flight = {"object_id": 2049, "created_offset": created, "deleted_offset": deleted}

    # WHEN
    since, until, starts_at = replay_radio.period_of(RECORDING, flight)

    # THEN: the cut's offset 0 is the frame at `since_s` of the file, shown at ReferenceTime + int(since_s)
    assert since == REAL + timedelta(seconds=since_s)
    assert until == REAL + timedelta(seconds=until_s)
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
def test_no_radio_period_says_why(change, reason):
    # WHEN
    result = replay_radio.period_of({**RECORDING, **change}, None)

    # THEN
    assert isinstance(result, str) and reason in result


def test_a_long_file_still_gives_the_radio_of_a_flight():
    # GIVEN
    recording = {**RECORDING, "duration": 10 * 3600}

    # WHEN
    result = replay_radio.period_of(recording, {"created_offset": 100.0, "deleted_offset": 3700.0})

    # THEN
    assert not isinstance(result, str)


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
    pass


def _plan() -> replay_radio.RadioPlan:
    return replay_radio.RadioPlan(
        srs_port=5102,
        since=REAL,
        until=REAL + timedelta(hours=1),
        starts_at=MISSION,
        tracks=[
            replay_radio.RadioTrack("blue", "bleus", (2, 0), 12, "Radio bleus 20260601T120000Z.ogg"),
            replay_radio.RadioTrack("red", "rouges", (1, 0), 3, "Radio rouges 20260601T120000Z.ogg"),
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

    async def open_mix(port, since, until, coalitions):
        asked.append((port, since, until, coalitions))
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
        "Radio bleus 20260601T120000Z.ogg",
        "Radio rouges 20260601T120000Z.ogg",
        "LISEZ-MOI.txt",
    ]
    assert archive.read("Tacview-46-Viper.acmi") == b"FileType=text/acmi/tacview\n#0\n"
    assert archive.getinfo("Tacview-46-Viper.acmi").compress_type == zipfile.ZIP_DEFLATED
    assert archive.read("Radio bleus 20260601T120000Z.ogg") == b"OggS\x02\x02\x02"
    assert archive.getinfo("Radio bleus 20260601T120000Z.ogg").compress_type == zipfile.ZIP_STORED
    assert asked == [(5102, REAL, REAL + timedelta(hours=1), (2, 0)), (5102, REAL, REAL + timedelta(hours=1), (1, 0))]
    readme = archive.read("LISEZ-MOI.txt").decode()
    assert "Radio bleus 20260601T120000Z.ogg : 12 émission(s)" in readme
    assert "Pistes manquantes" not in readme
    assert download.closed and all(m.closed for m in mixes)


@pytest.mark.asyncio
async def test_a_track_the_gateway_cannot_mix_is_left_out_and_the_readme_says_why(monkeypatch):
    # GIVEN
    async def open_mix(port, since, until, coalitions):
        if coalitions[0] == 1:
            raise srs_gateway.RecordingError("La passerelle SRS prépare déjà une autre piste.")
        return FakeMix([b"OggS"])

    monkeypatch.setattr(srs_gateway, "open_mix", open_mix)

    # WHEN
    archive = await _unzip(replay_radio.zip_body(FakeDownload([b"x"]), "Tacview.zip.acmi", _plan()))

    # THEN: the whole file is already an archive, stored as it is
    assert archive.getinfo("Tacview.zip.acmi").compress_type == zipfile.ZIP_STORED
    assert "Radio rouges 20260601T120000Z.ogg" not in archive.namelist()
    readme = archive.read("LISEZ-MOI.txt").decode()
    assert "Pistes manquantes" in readme
    assert "Radio rouges 20260601T120000Z.ogg : La passerelle SRS prépare déjà une autre piste." in readme


@pytest.mark.asyncio
async def test_a_mix_that_stops_half_way_leaves_a_readable_zip(monkeypatch):
    # GIVEN
    class Broken(FakeMix):
        async def body(self):
            yield b"OggS"
            raise OSError("connection reset")

    broken = Broken([])

    async def open_mix(port, since, until, coalitions):
        return broken if coalitions[0] == 2 else FakeMix([b"OggS"])

    monkeypatch.setattr(srs_gateway, "open_mix", open_mix)

    # WHEN
    archive = await _unzip(replay_radio.zip_body(FakeDownload([b"x"]), "a.acmi", _plan()))

    # THEN
    assert archive.testzip() is None
    assert "piste incomplète" in archive.read("LISEZ-MOI.txt").decode()
    assert broken.closed

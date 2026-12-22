"""The radio copied into a SITAC recording: through the real `srs_gateway` client, against a gateway in memory."""

import json
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import httpx
import pytest
from pydantic import SecretStr

from app.config import settings
from app.services import sitac_radio, sitac_store, srs_gateway

SINCE = datetime(2026, 12, 21, 20, 0, tzinfo=UTC)


def _said(number: int, start: datetime, seconds: float = 5, coalition: int = 2) -> dict:
    end = start + timedelta(seconds=seconds)
    return {"id": number, "coalition": coalition, "started_at": start.isoformat(), "ended_at": end.isoformat()}


class FakeGateway:
    """`/recordings` and `/recordings/mix` of the gateway; records the requests it gets. As the real one, it lists the
    transmissions that touch the period, and refuses a period over 24 h."""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.transmissions = [_said(1, SINCE + timedelta(minutes=1))]

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/recordings":
            since, until = (datetime.fromisoformat(request.url.params[k]) for k in ("since", "until"))
            if until - since > timedelta(hours=24):
                return httpx.Response(400, json={"detail": "période trop longue (au plus 86400 s)"})
            found = [
                t
                for t in self.transmissions
                if datetime.fromisoformat(t["ended_at"]) >= since and datetime.fromisoformat(t["started_at"]) <= until
            ]
            return httpx.Response(200, json={"srs_port": 5102, "recording": True, "transmissions": found})
        if request.url.path == "/recordings/mix" and request.method == "POST":
            return httpx.Response(200, headers={"content-type": "audio/ogg"}, content=b"OggS-blue")
        return httpx.Response(405, json={"detail": "Method Not Allowed"})

    def listed(self) -> list[tuple[datetime, datetime]]:
        asked = [r.url.params for r in self.requests if r.url.path == "/recordings"]
        return [(datetime.fromisoformat(p["since"]), datetime.fromisoformat(p["until"])) for p in asked]

    def mixes(self) -> list[dict]:
        return [json.loads(r.content) for r in self.requests if r.url.path == "/recordings/mix"]


@pytest.fixture
def gateway(monkeypatch: pytest.MonkeyPatch):
    fake = FakeGateway()
    monkeypatch.setattr(settings, "SRS_GATEWAY_URL", "http://srs-gateway:8080/")
    monkeypatch.setattr(settings, "SRS_GATEWAY_KEY", SecretStr("gateway-key"))
    monkeypatch.setattr(srs_gateway, "is_enabled", lambda: True)

    async def srs_port(bot_name):
        return 5102

    monkeypatch.setattr(sitac_radio, "srs_port", srs_port)
    with patch.object(srs_gateway, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))):
        yield fake


@pytest.mark.asyncio
async def test_the_copy_asks_the_gateway_one_ogg_track_per_part_on_the_real_clock(gateway, tmp_path):
    # GIVEN a recording of ten minutes, a blue transmission in it

    # WHEN its radio is copied, through the real `open_mix`
    status, note, tracks = await sitac_radio._fetch(
        tmp_path, "VEAF - Public 1", [(SINCE, SINCE + timedelta(minutes=10))]
    )

    # THEN the blue track is written, and only the blue one: nobody red spoke
    assert (status, note) == ("saved", None)
    assert [t["file"] for t in tracks] == ["radio/blue-00.ogg"]
    assert (tmp_path / "radio" / "blue-00.ogg").read_bytes() == b"OggS-blue"
    # one segment: second n of the track is the real time SINCE + n, a transmission begun up to 5 min before heard
    # from 0; no `format`, so Ogg Opus, which the browser plays
    [mix] = gateway.mixes()
    assert mix["srs_port"] == 5102 and mix["length_s"] == 600.0
    assert mix["segments"] == [
        {"since": "2026-12-21T19:55:00.000000Z", "until": "2026-12-21T20:10:00.000000Z", "at_s": -300.0}
    ]
    assert mix["coalitions"] == [2, 0]
    assert "format" not in mix
    assert "effects" not in mix  # the raw voice: the SITAC plays it for the debriefing


def test_a_part_segment_places_second_n_at_the_real_time_start_plus_n():
    # GIVEN a part of an hour
    start, end = SINCE, SINCE + timedelta(hours=1)

    # WHEN
    length, [segment] = sitac_radio.part_segment(start, end)

    # THEN
    assert length == 3600.0
    assert segment.position(SINCE + timedelta(seconds=10)) == 10.0
    assert segment.position(SINCE - timedelta(seconds=100)) == -100.0  # begun before, heard from 0
    assert segment.position(SINCE - timedelta(seconds=301)) is None
    assert segment.position(end) is None


# --- a buffer or a recording spread over days by its pauses ------------------------------------------------------------

HOUR = timedelta(hours=1)
DAY = timedelta(days=1)
#: three evenings, two of them close to one another
EVENINGS = [
    (SINCE - 3 * DAY, SINCE - 3 * DAY + HOUR / 2),
    (SINCE, SINCE + HOUR / 2),
    (SINCE + HOUR, SINCE + 1.5 * HOUR),
]


async def test_the_radio_of_several_days_is_asked_flight_by_flight(gateway):
    # GIVEN a transmission in each flight, one in the long pause, one in the short one, and one that runs on from the
    # second flight to the third
    gateway.transmissions = [
        _said(1, EVENINGS[0][0] + timedelta(minutes=1)),
        _said(2, SINCE - DAY),
        _said(3, SINCE + timedelta(minutes=1)),
        _said(4, SINCE + timedelta(minutes=29), seconds=32 * 60),
        _said(5, SINCE + timedelta(minutes=45)),
        _said(6, SINCE + timedelta(minutes=70)),
    ]

    # WHEN
    found = await sitac_radio.transmissions_during(5102, EVENINGS)

    # THEN each transmission of a flight is listed once, in order, and those of the pauses are left out
    assert [t["id"] for t in found] == [1, 3, 4, 6]
    # the two close flights are asked together, the days between are not asked
    assert gateway.listed() == [EVENINGS[0], (SINCE, SINCE + 1.5 * HOUR)]


async def test_a_flight_over_a_day_is_listed_in_pieces_the_gateway_accepts(gateway):
    # GIVEN a server flown for 50 h without a pause, a transmission at every hour
    flight = (SINCE, SINCE + 50 * HOUR)
    gateway.transmissions = [_said(n, SINCE + n * HOUR - timedelta(seconds=2)) for n in range(1, 50)]
    # and one across the edge between the first two pieces
    edge = srs_gateway.MAX_LIST_S - sitac_radio.LIST_MARGIN_S
    gateway.transmissions.append(_said(99, SINCE + timedelta(seconds=edge - 2)))

    # WHEN
    found = await sitac_radio.transmissions_during(5102, [flight])

    # THEN nothing is lost nor listed twice
    assert len(gateway.listed()) == 3 and gateway.listed()[0][1] == SINCE + timedelta(seconds=edge)
    assert sorted(t["id"] for t in found) == [*range(1, 50), 99]


async def test_a_server_not_recorded_or_without_flight_gives_no_transmission(gateway, monkeypatch):
    assert await sitac_radio.transmissions_during(5102, []) == []
    assert gateway.requests == []

    async def not_recorded(*_args):
        return None

    monkeypatch.setattr(srs_gateway, "recorded_transmissions", not_recorded)
    assert await sitac_radio.transmissions_during(5102, EVENINGS) is None


async def test_the_copy_of_several_days_makes_one_track_per_flight_where_the_side_spoke(gateway, tmp_path):
    # GIVEN blue heard on the first and third flights, red on the second, someone in the long pause
    gateway.transmissions = [
        _said(1, EVENINGS[0][0] + timedelta(minutes=1)),
        _said(2, SINCE - DAY),
        _said(3, SINCE + timedelta(minutes=1), coalition=1),
        _said(4, SINCE + timedelta(minutes=70)),
    ]

    # WHEN
    status, note, tracks = await sitac_radio._fetch(tmp_path, "VEAF - Private 2", EVENINGS)

    # THEN a track covers a flight, on the real clock the player seeks it with; no mix is asked for the pauses nor for
    # a flight where the side said nothing
    def track(side: str, index: int, flight: tuple[datetime, datetime]) -> dict:
        since, until = (sitac_store.iso(t.timestamp()) for t in flight)
        return {"side": side, "file": f"radio/{side}-{index:02d}.ogg", "since": since, "until": until}

    assert (status, note) == ("saved", None)
    assert tracks == [track("blue", 0, EVENINGS[0]), track("blue", 1, EVENINGS[2]), track("red", 0, EVENINGS[1])]
    assert [m["length_s"] for m in gateway.mixes()] == [1800.0] * 3
    index = json.loads((tmp_path / sitac_radio.TRANSMISSIONS).read_text(encoding="utf-8"))
    assert [t["id"] for t in index] == [1, 3, 4]


def test_the_flights_of_a_saved_recording_leave_its_pauses_out(tmp_path):
    # GIVEN ten minutes of flight, a day with nobody, a quarter of an hour of flight, as the recorder writes them
    start = SINCE.timestamp()
    writer = sitac_store.TrackWriter(tmp_path, chunk_seconds=3600, slow_seconds=10)
    for begin, end in ((start, start + 600), (start + 86400, start + 86400 + 900)):
        writer.open_chunk(begin, {}, [])
        writer.add_line({"t": end, "type": "mark", "text": "a", "by": None})
        writer.pause()
        writer.flush()

    # WHEN it is read from the pause to an hour after its last line (a selection may end in a pause), and whole
    flights = sitac_radio.flights(tmp_path, SINCE + HOUR, SINCE + DAY + 1.25 * HOUR)
    whole = sitac_radio.flights(tmp_path, SINCE, SINCE + DAY + timedelta(seconds=905))

    # THEN
    day = SINCE + DAY
    assert flights == [(day, day + timedelta(seconds=900))]
    # its own ends are kept when the lines stop a few seconds short of them
    assert whole == [(SINCE, SINCE + timedelta(seconds=600)), (day, day + timedelta(seconds=905))]

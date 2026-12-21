"""The radio copied into a SITAC recording: through the real `srs_gateway` client, against a gateway in memory."""

import json
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import httpx
import pytest
from pydantic import SecretStr

from app.config import settings
from app.services import sitac_radio, srs_gateway

SINCE = datetime(2026, 12, 21, 20, 0, tzinfo=UTC)


class FakeGateway:
    """`/recordings` and `/recordings/mix` of the gateway; records the requests it gets."""

    def __init__(self):
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/recordings":
            transmissions = [{"id": 1, "coalition": 2, "started_at": "2026-12-21T20:01:00Z", "sender": "Zip"}]
            return httpx.Response(200, json={"srs_port": 5102, "recording": True, "transmissions": transmissions})
        if request.url.path == "/recordings/mix" and request.method == "POST":
            return httpx.Response(200, headers={"content-type": "audio/ogg"}, content=b"OggS-blue")
        return httpx.Response(405, json={"detail": "Method Not Allowed"})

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
    status, note, tracks = await sitac_radio._fetch(tmp_path, "VEAF - Public 1", SINCE, SINCE + timedelta(minutes=10))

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

"""The replay download from the bot is relayed piece by piece and its connection always closes."""

import httpx
import pytest

from app.config import settings
from app.services import dcsbot


class _Stream(httpx.AsyncByteStream):
    def __init__(self, chunks: list[bytes]):
        self.chunks = chunks
        self.read = 0
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            self.read += 1
            yield chunk

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture
def bot_stream(monkeypatch: pytest.MonkeyPatch):
    stream = _Stream([b"a" * 10, b"b" * 10, b"c" * 10])
    monkeypatch.setattr(settings, "API_DCSSERVERBOT_URL", "https://dcs.example.org")
    monkeypatch.setattr(
        dcsbot,
        "_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, stream=stream))),
    )
    return stream


@pytest.mark.asyncio
async def test_download_reads_the_bot_one_piece_at_a_time(bot_stream: _Stream):
    # GIVEN
    download = await dcsbot.open_replay_download(46)
    body = download.body()

    # WHEN
    first = await anext(body)

    # THEN: one piece read from the bot for one piece handed over, never the whole file
    assert first == b"a" * 10
    assert bot_stream.read == 1
    assert [chunk async for chunk in body] == [b"b" * 10, b"c" * 10]
    assert bot_stream.closed


@pytest.mark.asyncio
async def test_download_stopped_half_way_closes_the_bot_connection(bot_stream: _Stream):
    # GIVEN
    download = await dcsbot.open_replay_download(46, flight=2049)
    body = download.body()
    await anext(body)

    # WHEN: the visitor stops the download
    await body.aclose()

    # THEN
    assert bot_stream.closed
    assert bot_stream.read == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("bot_status", "body", "site_status"),
    [(404, {"status": "error", "message": "No recording with id 9."}, 404), (409, {"status": "error"}, 503)],
)
async def test_download_refusal_is_an_error_not_a_file(monkeypatch, bot_status, body, site_status):
    # GIVEN
    monkeypatch.setattr(
        dcsbot,
        "_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(bot_status, json=body))),
    )

    # WHEN
    with pytest.raises(dcsbot.ReplayBotError) as raised:
        await dcsbot.open_replay_download(9)

    # THEN
    assert raised.value.status_code == site_status

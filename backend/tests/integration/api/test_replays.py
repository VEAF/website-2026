"""Integration tests for the Tacview replays page (/api/replays), relayed from the bot's /api/v1/replays."""

from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.config import settings
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from tests.factories import PlayerFactory, UserFactory

BOT_ROW = {
    "id": 46,
    "node_name": "dcs-node",
    "server_name": "VEAF - Public 1",
    "path": "public1/Tacview-20261218-203000-DCS-Foothold.zip.acmi",
    "size": 12_345_678,
    "duration": 5400.5,
    "title": "Foothold",
    "reference_time": "2026-06-01T12:00:00",
    "recording_time": "2026-12-18T20:30:00",
    "data_source": "DCS 2.9",
    "data_recorder": "Tacview 1.9",
    "aircraft": 3,
}
BOT_AIRCRAFT = [
    {
        "object_id": 1025,
        "type": "F-16C_50",
        "name": "F-16C_50",
        "pilot": "Viper",
        "group_name": "Uzi",
        "created_offset": 10.0,
        "deleted_offset": 3600.0,
    },
    {
        "object_id": 2049,
        "type": "FA-18C_hornet",
        "name": "FA-18C_hornet",
        "pilot": "Zip",
        "group_name": "Enfield",
        "created_offset": 20.0,
        "deleted_offset": 4000.0,
    },
]


class FakeBot:
    """The bot's /api/v1/replays routes in memory; records the requests it gets."""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.status: int | None = None
        self.chunks = [b"FileType=text/acmi/tacview\n", b"FileVersion=2.2\n", b"#0\n"]

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if self.status is not None:
            return httpx.Response(self.status, json={"status": "error", "message": "No recording with id 99."})
        if path == "/api/v1/replays":
            return httpx.Response(
                200, json={"status": "ok", "rows": [BOT_ROW], "total": 1, "offset": 0, "limit": 25, "indexed": True}
            )
        if path == "/api/v1/replays/pilots":
            return httpx.Response(200, json={"status": "ok", "query": "vi", "pilots": [{"name": "Viper", "hits": 4}]})
        if path == "/api/v1/replays/46":
            recording = {**BOT_ROW, "root": "C:\\Users\\veaf\\Documents\\Tacview", "has_checkpoint": True}
            return httpx.Response(200, json={"status": "ok", "recording": recording, "aircraft": BOT_AIRCRAFT})
        if path == "/api/v1/replays/46/download":
            return httpx.Response(
                200,
                headers={
                    "content-type": "application/octet-stream",
                    "content-disposition": 'attachment; filename="Tacview-46.acmi"',
                },
                stream=_Stream(self.chunks),
            )
        return httpx.Response(404, text="Not Found")


class _Stream(httpx.AsyncByteStream):
    def __init__(self, chunks: list[bytes]):
        self.chunks = chunks
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            yield chunk

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture
def bot(monkeypatch: pytest.MonkeyPatch):
    fake = FakeBot()
    monkeypatch.setattr(settings, "API_DCSSERVERBOT_URL", "https://dcs.example.org")
    with patch.object(
        dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    ):
        yield fake


async def _headers(db: AsyncSession, status: int = User.STATUS_MEMBER, player_nick: str | None = None) -> dict:
    player_id = None
    if player_nick is not None:
        player = PlayerFactory.build(ucid="ucid-zip", nickname=player_nick)
        db.add(player)
        await db.flush()
        player_id = player.id
    user = UserFactory.build(status=status, player_id=player_id)
    db.add(user)
    await db.commit()
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


# --- Access ---


@pytest.mark.asyncio
async def test_anonymous_visitor_is_refused(client: AsyncClient, bot: FakeBot):
    # WHEN
    response = await client.get("/api/replays")

    # THEN
    assert response.status_code == 401
    assert bot.requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [User.STATUS_GUEST, User.STATUS_CADET, User.STATUS_UNKNOWN])
async def test_non_members_are_refused(client: AsyncClient, db_session: AsyncSession, bot: FakeBot, status: int):
    # GIVEN
    headers = await _headers(db_session, status=status)

    # WHEN
    responses = [
        await client.get("/api/replays", headers=headers),
        await client.get("/api/replays/46", headers=headers),
        await client.get("/api/replays/pilots", params={"query": "vi"}, headers=headers),
        await client.post("/api/replays/46/download-link", headers=headers),
    ]

    # THEN
    assert [r.status_code for r in responses] == [403, 403, 403, 403]
    assert bot.requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [User.STATUS_MEMBER, User.STATUS_PRESIDENT])
async def test_members_get_the_list(client: AsyncClient, db_session: AsyncSession, bot: FakeBot, status: int):
    # GIVEN
    headers = await _headers(db_session, status=status)

    # WHEN
    response = await client.get("/api/replays", headers=headers)

    # THEN
    assert response.status_code == 200


# --- The list ---


@pytest.mark.asyncio
async def test_list_relays_the_filters_and_keeps_the_bot_paths_on_the_site(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session)

    # WHEN
    response = await client.get(
        "/api/replays",
        params={
            "pilot": " Viper ",
            "server_name": "VEAF - Public 1",
            "date_from": "2026-12-01",
            "date_to": "2026-12-18",
            "offset": 25,
            "limit": 25,
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 200
    sent = bot.requests[0]
    assert sent.url.path == "/api/v1/replays"
    assert dict(sent.url.params) == {
        "pilot": "Viper",
        "server_name": "VEAF - Public 1",
        "date_from": "2026-12-01",
        "date_to": "2026-12-18",
        "offset": "25",
        "limit": "25",
    }
    data = response.json()
    assert data["total"] == 1
    assert data["indexed"] is True
    assert data["rows"] == [
        {
            "id": 46,
            "server_name": "VEAF - Public 1",
            "title": "Foothold",
            "size": 12_345_678,
            "duration": 5400.5,
            "recorded_at": "2026-12-18T20:30:00",
            "aircraft": 3,
        }
    ]


@pytest.mark.asyncio
async def test_list_refuses_a_malformed_date_without_asking_the_bot(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session)

    # WHEN
    response = await client.get("/api/replays", params={"date_from": "18/12/2026"}, headers=headers)

    # THEN
    assert response.status_code == 422
    assert bot.requests == []


@pytest.mark.asyncio
async def test_mine_searches_the_name_the_bot_knows_for_the_linked_player(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session, player_nick="OldZip")
    profile = AsyncMock(return_value={"ucid": "ucid-zip", "name": "Zip", "found": True})

    # WHEN
    with patch("app.services.dcsbot.get_stats_pilot", new=profile):
        response = await client.get("/api/replays", params={"mine": "true", "pilot": "Viper"}, headers=headers)

    # THEN
    assert response.status_code == 200
    assert bot.requests[0].url.params["pilot"] == "Zip"
    profile.assert_awaited_once_with("ucid-zip")


@pytest.mark.asyncio
async def test_mine_falls_back_on_the_player_nickname(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _headers(db_session, player_nick="Zip")

    # WHEN
    with patch("app.services.dcsbot.get_stats_pilot", new=AsyncMock(return_value=None)):
        response = await client.get("/api/replays", params={"mine": "true"}, headers=headers)

    # THEN
    assert response.status_code == 200
    assert bot.requests[0].url.params["pilot"] == "Zip"


@pytest.mark.asyncio
async def test_mine_without_a_linked_player_is_empty_and_asks_nothing(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session)

    # WHEN
    response = await client.get("/api/replays", params={"mine": "true"}, headers=headers)

    # THEN
    assert response.status_code == 200
    assert response.json()["rows"] == []
    assert bot.requests == []


@pytest.mark.asyncio
async def test_bot_unreachable_answers_503(client: AsyncClient, db_session: AsyncSession, monkeypatch):
    # GIVEN
    headers = await _headers(db_session)

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    # WHEN
    with patch.object(dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(down))):
        response = await client.get("/api/replays", headers=headers)

    # THEN
    assert response.status_code == 503
    assert response.json()["detail"] == "bot_unreachable"


@pytest.mark.asyncio
async def test_a_bot_without_the_replay_routes_answers_503(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN: a plain 404, not the bot's envelope: the route does not exist (bot older than 3.0.5.7)
    headers = await _headers(db_session)

    # WHEN
    with patch.object(
        dcsbot_service,
        "_client",
        lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(404, text="Not Found"))),
    ):
        response = await client.get("/api/replays", headers=headers)

    # THEN
    assert response.status_code == 503
    assert response.json()["detail"] == "replays_unavailable"


# --- Context, pilots, detail ---


@pytest.mark.asyncio
async def test_context_gives_the_servers_and_the_pilot_name(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session, player_nick="Zip")
    servers = [{"name": "VEAF - Public 2", "password": "secret"}, {"name": "VEAF - Public 1"}]

    # WHEN
    with (
        patch("app.services.dcsbot.get_servers", new=AsyncMock(return_value=servers)),
        patch("app.services.dcsbot.get_stats_pilot", new=AsyncMock(return_value=None)),
    ):
        response = await client.get("/api/replays/context", headers=headers)

    # THEN
    assert response.status_code == 200
    assert response.json() == {
        "servers": ["VEAF - Public 1", "VEAF - Public 2"],
        "has_player": True,
        "pilot_name": "Zip",
    }


@pytest.mark.asyncio
async def test_pilot_search_relays_the_query(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _headers(db_session)

    # WHEN
    response = await client.get("/api/replays/pilots", params={"query": "vi"}, headers=headers)

    # THEN
    assert response.status_code == 200
    assert response.json() == [{"name": "Viper", "hits": 4}]
    assert bot.requests[0].url.params["query"] == "vi"


@pytest.mark.asyncio
async def test_detail_marks_my_flight_and_hides_the_server_directory(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session, player_nick="zip")

    # WHEN
    with patch("app.services.dcsbot.get_stats_pilot", new=AsyncMock(return_value=None)):
        response = await client.get("/api/replays/46", headers=headers)

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert "root" not in data["recording"] and "path" not in data["recording"]
    assert [(a["object_id"], a["pilot"], a["mine"]) for a in data["aircraft"]] == [
        (1025, "Viper", False),
        (2049, "Zip", True),
    ]


@pytest.mark.asyncio
async def test_detail_of_an_unknown_recording_is_404(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _headers(db_session)
    bot.status = 404

    # WHEN
    response = await client.get("/api/replays/99", headers=headers)

    # THEN
    assert response.status_code == 404


# --- Download ---


async def _link(client: AsyncClient, headers: dict, flight: int | None = None) -> str:
    params = {"flight": flight} if flight is not None else None
    response = await client.post("/api/replays/46/download-link", params=params, headers=headers)
    assert response.status_code == 200
    return response.json()["url"]


@pytest.mark.asyncio
async def test_download_streams_the_whole_file(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _headers(db_session)
    url = await _link(client, headers)

    # WHEN: a plain link, without the Authorization header, as the browser follows it
    response = await client.get(url)

    # THEN
    assert response.status_code == 200
    assert response.content == b"".join(bot.chunks)
    assert response.headers["content-disposition"] == 'attachment; filename="Tacview-46.acmi"'
    assert bot.requests[0].url.path == "/api/v1/replays/46/download"
    assert "flight" not in bot.requests[0].url.params


@pytest.mark.asyncio
async def test_download_of_one_flight_names_it_to_the_bot(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _headers(db_session)
    url = await _link(client, headers, flight=2049)

    # WHEN
    response = await client.get(url)

    # THEN
    assert response.status_code == 200
    assert bot.requests[0].url.params["flight"] == "2049"


@pytest.mark.asyncio
async def test_download_without_a_valid_link_is_refused(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _headers(db_session)
    url = await _link(client, headers)
    token = parse_qs(urlparse(url).query)["token"][0]

    # WHEN
    forged = await client.get("/api/replays/46/download", params={"token": "not-a-token"})
    other_recording = await client.get("/api/replays/45/download", params={"token": token})
    access_token = await client.get(
        "/api/replays/46/download", params={"token": headers["Authorization"].removeprefix("Bearer ")}
    )

    # THEN
    assert [forged.status_code, other_recording.status_code, access_token.status_code] == [401, 401, 401]
    assert bot.requests == []


@pytest.mark.asyncio
async def test_download_is_refused_to_a_user_no_longer_member(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session)
    url = await _link(client, headers)
    user = (await db_session.execute(User.__table__.select())).first()
    await db_session.execute(User.__table__.update().where(User.id == user.id).values(status=User.STATUS_GUEST))
    await db_session.commit()

    # WHEN
    response = await client.get(url)

    # THEN
    assert response.status_code == 403
    assert bot.requests == []


@pytest.mark.asyncio
async def test_download_refused_by_the_bot_keeps_its_status(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session)
    url = await _link(client, headers, flight=7)
    bot.status = 404

    # WHEN
    response = await client.get(url)

    # THEN
    assert response.status_code == 404

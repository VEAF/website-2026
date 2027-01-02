"""Integration tests for the Tacview replays page (/api/replays), relayed from the bot's /api/v1/replays."""

import io
import json
import zipfile
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.config import settings
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from app.services import srs_gateway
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
ZIP_UCID = "ucid-zip"
BOT_AIRCRAFT = [
    {
        "object_id": 1025,
        "type": "F-16C_50",
        "name": "F-16C_50",
        "pilot": "Viper",
        "player_ucid": "ucid-viper",
        "group_name": "Uzi",
        "created_offset": 10.0,
        "deleted_offset": 3600.0,
    },
    {
        "object_id": 2049,
        "type": "FA-18C_hornet",
        "name": "FA-18C_hornet",
        # the name is not what matches: a renamed pilot keeps their UCID
        "pilot": "Zippy",
        "player_ucid": ZIP_UCID,
        "group_name": "Enfield",
        "created_offset": 20.0,
        "deleted_offset": 4000.0,
    },
    {
        "object_id": 3073,
        "type": "Su-27",
        "name": "Su-27",
        "pilot": "Zip",  # same name, no UCID (an AI or an ambiguous nick): never mine
        "player_ucid": None,
        "group_name": "Red",
        "created_offset": 30.0,
        "deleted_offset": 900.0,
    },
]


class FakeBot:
    """The bot's /api/v1/replays routes in memory; records the requests it gets."""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.status: int | None = None
        self.chunks = [b"FileType=text/acmi/tacview\n", b"FileVersion=2.2\n", b"#0\n"]
        self.row = BOT_ROW

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if self.status is not None:
            return httpx.Response(self.status, json={"status": "error", "message": "No recording with id 99."})
        if path == "/api/v1/replays":
            return httpx.Response(
                200, json={"status": "ok", "rows": [self.row], "total": 1, "offset": 0, "limit": 25, "indexed": True}
            )
        if path == "/api/v1/replays/pilots":
            return httpx.Response(200, json={"status": "ok", "query": "vi", "pilots": [{"name": "Viper", "hits": 4}]})
        if path == "/api/v1/replays/46":
            recording = {**BOT_ROW, "root": "C:\\Users\\veaf\\Documents\\Tacview", "has_checkpoint": True}
            return httpx.Response(200, json={"status": "ok", "recording": recording, "aircraft": BOT_AIRCRAFT})
        if path == "/api/v1/replays/46/clock":
            # a full server: running from the start, mission time 12:00 (43200 s) at offset 0, a minute late
            rows = [
                {
                    "time": f"2026-12-18T{20 + (30 + k) // 60}:{(30 + k) % 60:02d}:30",
                    "status": "RUNNING",
                    "mission_time": 43200 + 60 * k - 30 if k else 43200,
                }
                for k in range(0, 91)
            ]
            return httpx.Response(200, json={"status": "ok", "recording_id": 46, "samples": rows})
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


async def _headers(
    db: AsyncSession, status: int = User.STATUS_MEMBER, ucid: str | None = None, roles: str = "ROLE_USER"
) -> dict:
    player_id = None
    if ucid is not None:
        player = PlayerFactory.build(ucid=ucid, nickname="Zip")
        db.add(player)
        await db.flush()
        player_id = player.id
    user = UserFactory.build(status=status, player_id=player_id, roles=roles)
    db.add(user)
    await db.commit()
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _pilot(db: AsyncSession) -> dict:
    """A plain member whose account is linked to the DCS player ZIP_UCID."""
    return await _headers(db, ucid=ZIP_UCID)


async def _all(db: AsyncSession, status: int = User.STATUS_MEMBER, ucid: str = ZIP_UCID) -> dict:
    """A holder of ROLE_REPLAYS_ALL, linked to *ucid*."""
    return await _headers(db, status=status, ucid=ucid, roles="ROLE_USER,ROLE_REPLAYS_ALL")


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
    headers = await _headers(db_session, status=status, ucid=ZIP_UCID)

    # WHEN
    responses = [
        await client.get("/api/replays/context", headers=headers),
        await client.get("/api/replays", headers=headers),
        await client.get("/api/replays/46", headers=headers),
        await client.get("/api/replays/pilots", params={"query": "vi"}, headers=headers),
        await client.post("/api/replays/46/download-link", params={"flight": 2049}, headers=headers),
    ]

    # THEN
    assert [r.status_code for r in responses] == [403] * 5
    assert bot.requests == []


@pytest.mark.asyncio
async def test_a_guest_given_replays_all_may_open_the_page(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _all(db_session, status=User.STATUS_GUEST)

    # WHEN
    response = await client.get("/api/replays", headers=headers)

    # THEN
    assert response.status_code == 200


@pytest.mark.asyncio
async def test_context_says_what_the_visitor_may_see(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    pilot, everything = await _pilot(db_session), await _all(db_session, ucid="ucid-other")
    unlinked = await _headers(db_session)
    servers = [{"name": "VEAF - Public 2", "password": "secret"}, {"name": "VEAF - Public 1"}]

    # WHEN
    with patch("app.services.dcsbot.get_servers", new=AsyncMock(return_value=servers)):
        answers = [(await client.get("/api/replays/context", headers=h)).json() for h in (pilot, everything, unlinked)]

    # THEN
    assert answers[0] == {"servers": ["VEAF - Public 1", "VEAF - Public 2"], "has_player": True, "can_see_all": False}
    assert answers[1]["can_see_all"] is True
    assert answers[2]["has_player"] is False and answers[2]["can_see_all"] is False


# --- The list ---


@pytest.mark.asyncio
async def test_a_member_lists_only_the_recordings_of_their_ucid(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _pilot(db_session)

    # WHEN
    response = await client.get(
        "/api/replays",
        params={"server_name": "VEAF - Public 1", "date_from": "2026-12-01", "date_to": "2026-12-18", "offset": 25},
        headers=headers,
    )

    # THEN
    assert response.status_code == 200
    sent = bot.requests[0]
    assert sent.url.path == "/api/v1/replays"
    assert dict(sent.url.params) == {
        "ucid": ZIP_UCID,
        "server_name": "VEAF - Public 1",
        "date_from": "2026-12-01",
        "date_to": "2026-12-18",
        "offset": "25",
        "limit": "25",
        "hide_empty": "true",
    }
    assert response.json()["rows"] == [
        {
            "id": 46,
            "server_name": "VEAF - Public 1",
            "title": "Foothold",
            "size": 12_345_678,
            "duration": 5400.5,
            "recorded_at": "2026-12-18T20:30:00",
            "ended_at": None,
            "aircraft": 3,
        }
    ]


@pytest.mark.asyncio
async def test_a_member_may_not_filter_on_a_pilot_name(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _pilot(db_session)

    # WHEN
    response = await client.get("/api/replays", params={"pilot": "Viper"}, headers=headers)

    # THEN
    assert response.status_code == 403
    assert bot.requests == []


@pytest.mark.asyncio
async def test_a_member_without_a_linked_player_sees_nothing_and_asks_nothing(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session)

    # WHEN
    response = await client.get("/api/replays", headers=headers)

    # THEN
    assert response.status_code == 200
    assert response.json()["rows"] == []
    assert bot.requests == []


@pytest.mark.asyncio
async def test_replays_all_lists_every_recording_and_filters_on_a_pilot(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _all(db_session)

    # WHEN
    everything = await client.get("/api/replays", headers=headers)
    by_pilot = await client.get("/api/replays", params={"pilot": " Viper "}, headers=headers)
    mine = await client.get("/api/replays", params={"mine": "true", "pilot": "Viper"}, headers=headers)

    # THEN
    assert [everything.status_code, by_pilot.status_code, mine.status_code] == [200, 200, 200]
    assert "ucid" not in bot.requests[0].url.params and "pilot" not in bot.requests[0].url.params
    assert bot.requests[1].url.params["pilot"] == "Viper" and "ucid" not in bot.requests[1].url.params
    assert bot.requests[2].url.params["ucid"] == ZIP_UCID and "pilot" not in bot.requests[2].url.params


@pytest.mark.asyncio
async def test_empty_recordings_are_hidden_and_only_replays_all_may_show_them(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN: a mission restart leaves a short recording nobody flew in, every morning
    everything, pilot = await _all(db_session, ucid="ucid-other"), await _pilot(db_session)

    # WHEN
    hidden = await client.get("/api/replays", headers=everything)
    shown = await client.get("/api/replays", params={"show_empty": "true"}, headers=everything)
    member = await client.get("/api/replays", params={"show_empty": "true"}, headers=pilot)

    # THEN: the bot filters, so the paging and the total follow; a member never gets them
    assert [hidden.status_code, shown.status_code, member.status_code] == [200, 200, 200]
    assert [r.url.params.get("hide_empty") for r in bot.requests] == ["true", None, "true"]


@pytest.mark.asyncio
async def test_list_refuses_a_malformed_date_without_asking_the_bot(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _pilot(db_session)

    # WHEN
    response = await client.get("/api/replays", params={"date_from": "18/12/2026"}, headers=headers)

    # THEN
    assert response.status_code == 422
    assert bot.requests == []


@pytest.mark.asyncio
async def test_bot_unreachable_answers_503(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    headers = await _pilot(db_session)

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
    headers = await _pilot(db_session)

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


# --- Pilots, detail ---


@pytest.mark.asyncio
async def test_pilot_search_is_for_replays_all_only(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    pilot, everything = await _pilot(db_session), await _all(db_session, ucid="ucid-other")

    # WHEN
    refused = await client.get("/api/replays/pilots", params={"query": "vi"}, headers=pilot)
    allowed = await client.get("/api/replays/pilots", params={"query": "vi"}, headers=everything)

    # THEN
    assert refused.status_code == 403
    assert allowed.status_code == 200
    assert allowed.json() == [{"name": "Viper", "hits": 4}]
    assert len(bot.requests) == 1 and bot.requests[0].url.params["query"] == "vi"


@pytest.mark.asyncio
async def test_a_member_sees_only_their_own_aircraft_matched_by_ucid(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _pilot(db_session)

    # WHEN
    response = await client.get("/api/replays/46", headers=headers)

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert "root" not in data["recording"] and "path" not in data["recording"]
    assert [(a["object_id"], a["pilot"], a["mine"]) for a in data["aircraft"]] == [(2049, "Zippy", True)]
    assert "player_ucid" not in data["aircraft"][0]


@pytest.mark.asyncio
async def test_a_member_gets_404_for_a_recording_they_did_not_fly_in(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _headers(db_session, ucid="ucid-someone-else")

    # WHEN
    response = await client.get("/api/replays/46", headers=headers)

    # THEN
    assert response.status_code == 404


@pytest.mark.asyncio
async def test_replays_all_sees_every_aircraft_and_its_own_marked(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _all(db_session)

    # WHEN
    response = await client.get("/api/replays/46", headers=headers)

    # THEN
    assert response.status_code == 200
    assert [(a["object_id"], a["mine"]) for a in response.json()["aircraft"]] == [
        (1025, False),
        (2049, True),
        (3073, False),
    ]


@pytest.mark.asyncio
async def test_detail_of_an_unknown_recording_is_404(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _all(db_session)
    bot.status = 404

    # WHEN
    response = await client.get("/api/replays/99", headers=headers)

    # THEN
    assert response.status_code == 404


# --- Download ---


async def _link(client: AsyncClient, headers: dict, flight: int | None = None) -> httpx.Response:
    params = {"flight": flight} if flight is not None else None
    return await client.post("/api/replays/46/download-link", params=params, headers=headers)


def _downloads(bot: FakeBot) -> list[httpx.Request]:
    return [r for r in bot.requests if r.url.path.endswith("/download")]


@pytest.mark.asyncio
async def test_a_member_downloads_their_own_flight(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _pilot(db_session)
    link = await _link(client, headers, flight=2049)

    # WHEN: a plain link, without the Authorization header, as the browser follows it
    response = await client.get(link.json()["url"])

    # THEN
    assert link.status_code == 200
    assert response.status_code == 200
    assert response.content == b"".join(bot.chunks)
    assert response.headers["content-disposition"] == 'attachment; filename="Tacview-46.acmi"'
    assert [r.url.params["flight"] for r in _downloads(bot)] == ["2049"]


@pytest.mark.asyncio
@pytest.mark.parametrize("flight", [None, 1025, 3073, 9999])
async def test_a_member_may_not_take_the_whole_file_nor_someone_elses_flight(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, flight: int | None
):
    # GIVEN: 3073 flies under the member's own name, without a UCID: not theirs either
    headers = await _pilot(db_session)

    # WHEN
    response = await _link(client, headers, flight=flight)

    # THEN
    assert response.status_code == 403
    assert _downloads(bot) == []


@pytest.mark.asyncio
async def test_replays_all_downloads_the_whole_file(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _all(db_session)
    link = await _link(client, headers)

    # WHEN
    response = await client.get(link.json()["url"])

    # THEN
    assert response.status_code == 200
    assert response.content == b"".join(bot.chunks)
    assert "flight" not in _downloads(bot)[0].url.params


@pytest.mark.asyncio
async def test_download_without_a_valid_link_is_refused(client: AsyncClient, db_session: AsyncSession, bot: FakeBot):
    # GIVEN
    headers = await _all(db_session)
    url = (await _link(client, headers)).json()["url"]
    token = parse_qs(urlparse(url).query)["token"][0]

    # WHEN
    forged = await client.get("/api/replays/46/download", params={"token": "not-a-token"})
    other_recording = await client.get("/api/replays/45/download", params={"token": token})
    access_token = await client.get(
        "/api/replays/46/download", params={"token": headers["Authorization"].removeprefix("Bearer ")}
    )

    # THEN
    assert [forged.status_code, other_recording.status_code, access_token.status_code] == [401, 401, 401]
    assert _downloads(bot) == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("change", "expected"),
    [({"status": User.STATUS_GUEST, "roles": "ROLE_USER"}, 403), ({"roles": "ROLE_USER"}, 403), ({"token_version": 1}, 401)],
)
async def test_the_rights_are_checked_again_when_the_link_is_followed(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, change: dict, expected: int
):
    # GIVEN: a whole-file link, then the user loses the page or the role that allowed the whole file
    headers = await _all(db_session)
    url = (await _link(client, headers)).json()["url"]
    await db_session.execute(User.__table__.update().values(**change))
    await db_session.commit()

    # WHEN
    response = await client.get(url)

    # THEN
    assert response.status_code == expected
    assert _downloads(bot) == []


@pytest.mark.asyncio
async def test_download_refused_by_the_bot_keeps_its_status(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN
    headers = await _all(db_session)
    url = (await _link(client, headers, flight=7)).json()["url"]
    bot.status = 404

    # WHEN
    response = await client.get(url)

    # THEN
    assert response.status_code == 404


# --- The recorded radio (the SRS gateway) ---


class FakeGateway:
    """The gateway's /recordings and /recordings/mix in memory; records the requests it gets."""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.recording = True
        at = "2026-12-18T20:35:00Z"  # 300 s into the file
        self.transmissions = [
            {"id": 1, "coalition": 2, "started_at": at},
            {"id": 2, "coalition": 0, "started_at": at},
            {"id": 3, "coalition": 1, "started_at": at},
        ]
        self.mix_status = 200
        self.mp3 = True  # False: a gateway older than `format`

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/recordings":
            return httpx.Response(
                200, json={"srs_port": 5102, "recording": self.recording, "transmissions": self.transmissions}
            )
        if request.url.path == "/recordings/mix":
            if self.mix_status != 200:
                return httpx.Response(self.mix_status, json={"detail": "non"})
            body = json.loads(request.content)
            side = body["coalitions"][0]
            if body.get("format") == "mp3" and self.mp3:
                return httpx.Response(200, headers={"content-type": "audio/mpeg"}, content=f"MP3-{side}".encode())
            # a gateway older than `format` ignores it
            return httpx.Response(200, headers={"content-type": "audio/ogg"}, content=f"OggS-{side}".encode())
        return httpx.Response(404, json={"detail": "inconnu"})

    def mixes(self) -> list[httpx.Request]:
        return [r for r in self.requests if r.url.path == "/recordings/mix"]


@pytest.fixture
def gateway(monkeypatch: pytest.MonkeyPatch):
    fake = FakeGateway()
    monkeypatch.setattr(settings, "SRS_GATEWAY_URL", "http://srs-gateway:8080/")
    monkeypatch.setattr(settings, "SRS_GATEWAY_KEY", SecretStr("gateway-key"))

    async def servers():
        return [{"name": "VEAF - Public 1", "srs_port": 5102, "private": False}]

    monkeypatch.setattr(srs_gateway, "srs_servers", servers)
    with patch.object(srs_gateway, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))):
        yield fake


@pytest.mark.asyncio
async def test_replays_all_downloads_the_whole_file_with_its_radio_in_a_zip(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway
):
    # GIVEN
    headers = await _all(db_session)
    url = (await _link(client, headers)).json()["url"]

    # WHEN
    response = await client.get(url)

    # THEN
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/zip"
    assert response.headers["content-disposition"] == 'attachment; filename="Tacview-46.zip"'
    archive = zipfile.ZipFile(io.BytesIO(response.content))
    # ReferenceTime 2026-06-01T12:00:00: the tracks are named on the mission clock, Tacview's own
    assert archive.namelist() == [
        "Tacview-46.acmi",
        "Radio bleus 20260601T120000Z.mp3",
        "Radio rouges 20260601T120000Z.mp3",
        "LISEZ-MOI.txt",
    ]
    assert archive.read("Tacview-46.acmi") == b"".join(bot.chunks)
    assert archive.read("Radio bleus 20260601T120000Z.mp3") == b"MP3-2"
    # the period is the file's, on the real clock (RecordingTime 2026-12-18T20:30:00, 5400.5 s)
    blue, red = (json.loads(r.content) for r in gateway.mixes())
    assert gateway.mixes()[0].method == "POST"
    assert blue["srs_port"] == 5102 and blue["length_s"] == 5400.5
    # the server never paused: one segment, from the file's start, a minute beyond its end
    assert blue["segments"] == [
        {"since": "2026-12-18T20:30:00.000000Z", "until": "2026-12-18T22:01:00.500000Z", "at_s": 0.0}
    ]
    assert blue["coalitions"] == [2, 0]
    assert red["coalitions"] == [1, 0]
    assert blue["format"] == red["format"] == "mp3"  # Tacview reads only what Windows decodes: no Opus
    assert blue["effects"] == red["effects"] == "radio"  # the voice as an SRS client plays it, not the raw voice
    assert gateway.mixes()[0].headers["X-API-Key"] == "gateway-key"


@pytest.mark.asyncio
async def test_with_a_gateway_older_than_mp3_the_zip_carries_ogg_tracks_named_as_such(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway
):
    # GIVEN: the gateway deployed before `format` sends Ogg Opus whatever is asked
    gateway.mp3 = False
    headers = await _all(db_session)
    url = (await _link(client, headers)).json()["url"]

    # WHEN
    response = await client.get(url)

    # THEN
    archive = zipfile.ZipFile(io.BytesIO(response.content))
    assert archive.namelist() == [
        "Tacview-46.acmi",
        "Radio bleus 20260601T120000Z.ogg",
        "Radio rouges 20260601T120000Z.ogg",
        "LISEZ-MOI.txt",
    ]
    assert archive.read("Radio bleus 20260601T120000Z.ogg") == b"OggS-2"
    assert "Tacview ne la lit pas" in archive.read("LISEZ-MOI.txt").decode()


@pytest.mark.asyncio
async def test_a_members_flight_carries_the_radio_of_its_period_every_side(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway
):
    # GIVEN: flight 2049 appears at 20 s and disappears at 4000 s
    headers = await _pilot(db_session)
    radio = await client.get("/api/replays/46/radio", params={"flight": 2049}, headers=headers)
    url = (await _link(client, headers, flight=2049)).json()["url"]

    # WHEN
    response = await client.get(url)

    # THEN
    assert radio.status_code == 200
    assert radio.json() == {
        "tracks": [{"side": "blue", "transmissions": 2}, {"side": "red", "transmissions": 2}],
        "reason": None,
    }
    archive = zipfile.ZipFile(io.BytesIO(response.content))
    assert "Radio rouges 20260601T120010Z.mp3" in archive.namelist()
    # the cut starts 10 s into the file and ends at 4010 s: the segment covers the cut alone
    bodies = [json.loads(r.content) for r in gateway.mixes()]
    assert {b["length_s"] for b in bodies} == {4000.0}
    assert {(b["segments"][0]["since"], b["segments"][0]["until"], b["segments"][0]["at_s"]) for b in bodies} == {
        ("2026-12-18T20:30:10.000000Z", "2026-12-18T21:36:50.000000Z", 0.0)
    }


@pytest.mark.asyncio
async def test_the_radio_follows_the_rights_of_the_download(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway
):
    # GIVEN
    headers = await _pilot(db_session)

    # WHEN
    responses = [
        await client.get("/api/replays/46/radio", headers=headers),
        await client.get("/api/replays/46/radio", params={"flight": 1025}, headers=headers),
    ]

    # THEN
    assert [r.status_code for r in responses] == [403, 403]
    assert gateway.requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("setup", "reason"),
    [
        (lambda g: setattr(g, "recording", False), "n'est pas enregistrée"),
        (lambda g: setattr(g, "transmissions", []), "Aucune émission radio"),
    ],
)
async def test_without_radio_the_download_stays_the_plain_acmi_and_says_why(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway, setup, reason
):
    # GIVEN
    setup(gateway)
    headers = await _all(db_session)

    # WHEN
    radio = await client.get("/api/replays/46/radio", headers=headers)
    response = await client.get((await _link(client, headers)).json()["url"])

    # THEN
    assert radio.json()["tracks"] == [] and reason in radio.json()["reason"]
    assert response.content == b"".join(bot.chunks)
    assert response.headers["content-disposition"] == 'attachment; filename="Tacview-46.acmi"'
    assert gateway.mixes() == []


@pytest.mark.asyncio
async def test_a_guest_given_replays_all_gets_no_radio_of_a_private_server(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway, monkeypatch
):
    # GIVEN: the guest could not hear this server live either (can_listen_radio)
    async def servers():
        return [{"name": "VEAF - Public 1", "srs_port": 5102, "private": True}]

    monkeypatch.setattr(srs_gateway, "srs_servers", servers)
    headers = await _all(db_session, status=User.STATUS_GUEST)

    # WHEN
    radio = await client.get("/api/replays/46/radio", headers=headers)
    response = await client.get((await _link(client, headers)).json()["url"])

    # THEN
    assert "pas le droit d'écouter" in radio.json()["reason"]
    assert response.content == b"".join(bot.chunks)
    assert gateway.requests == []


@pytest.mark.asyncio
async def test_a_bot_that_cannot_give_the_details_still_gives_the_file(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway
):
    # GIVEN: the details answer 503, the file itself is there
    headers = await _all(db_session)
    url = (await _link(client, headers)).json()["url"]
    handler = bot.handler
    bot.handler = lambda r: httpx.Response(503, text="busy") if r.url.path == "/api/v1/replays/46" else handler(r)

    # WHEN
    response = await client.get(url)

    # THEN
    assert response.status_code == 200
    assert response.content == b"".join(bot.chunks)


@pytest.mark.asyncio
async def test_a_stopped_server_has_no_known_srs_port(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway, monkeypatch
):
    # GIVEN
    async def servers():
        return []

    monkeypatch.setattr(srs_gateway, "srs_servers", servers)
    headers = await _all(db_session)

    # WHEN
    radio = await client.get("/api/replays/46/radio", headers=headers)

    # THEN
    assert "arrêté" in radio.json()["reason"]
    assert gateway.requests == []


@pytest.mark.asyncio
async def test_without_a_gateway_the_page_says_the_radio_is_not_offered(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot
):
    # GIVEN: no SRS_GATEWAY_URL in the test settings
    headers = await _all(db_session)

    # WHEN
    radio = await client.get("/api/replays/46/radio", headers=headers)

    # THEN
    assert radio.json() == {"tracks": [], "reason": "La radio enregistrée n'est pas disponible sur ce site."}


@pytest.mark.asyncio
async def test_a_gateway_that_refuses_the_mix_leaves_the_track_out_and_the_readme_says_why(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, gateway: FakeGateway
):
    # GIVEN
    gateway.mix_status = 500
    headers = await _all(db_session)

    # WHEN
    response = await client.get((await _link(client, headers)).json()["url"])

    # THEN
    archive = zipfile.ZipFile(io.BytesIO(response.content))
    assert archive.namelist() == ["Tacview-46.acmi", "LISEZ-MOI.txt"]
    assert "HTTP 500" in archive.read("LISEZ-MOI.txt").decode()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("mtime", "ended_at"),
    [
        # 2026-12-18 23:45:00 UTC: the file's last write, the run ended then, its pauses included
        (1797637500.0, "2026-12-18T23:45:00"),
        (None, None),
        ("x", None),
        (0, None),
    ],
)
async def test_a_recording_ends_at_its_file_s_last_write(
    client: AsyncClient, db_session: AsyncSession, bot: FakeBot, mtime, ended_at
):
    # GIVEN the bot sends the file's last write time (or something unusable)
    headers = await _pilot(db_session)
    bot.row = {**BOT_ROW, "mtime": mtime}

    # WHEN the list is read
    response = await client.get("/api/replays", headers=headers)

    # THEN the end is that moment, as naive UTC like the start; nothing when it cannot be read
    assert response.status_code == 200
    assert response.json()["rows"][0]["ended_at"] == ended_at

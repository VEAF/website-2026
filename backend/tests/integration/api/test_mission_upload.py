"""Missions sent from the site: who may, to which servers, and what reaches the bot."""

import io
import zipfile

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy import select

from app.auth.permissions import ROLE_MISSION_UPLOAD
from app.config import settings
from app.models.dcs import MissionUpload
from app.models.discord_role_mapping import DiscordRoleMapping
from app.services import dcsbot as dcsbot_service
from app.services import discord_roles
from tests.factories import AdminFactory, ServerFactory
from tests.integration.api.test_sitac_replay import _auth, _user

MAKER = f"ROLE_USER,{ROLE_MISSION_UPLOAD}"
ROLE_ID = "111111111111111111"


def _miz(entry: str = "mission") -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        archive.writestr(entry, "mission = {}")
    return out.getvalue()


class FakeBot:
    def __init__(self):
        self.uploads: list[httpx.Request] = []
        self.folders: list[str] | None = ["campagnes", "campagnes/Kolkhida", "oneshot"]
        self.answer = httpx.Response(200, json={"status": "success", "message": "ok"})

    async def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.url.params["server_name"] == "VEAF - Privé 1"
        if request.url.path == "/serverapi/instance/missions":
            body = {"missions": [{"path": "oneshot\\Jeudi.miz"}, {"path": "oneshot\\Jeudi.sav"}], "count": 2}
            return httpx.Response(200, json=body | ({} if self.folders is None else {"folders": self.folders}))
        assert request.url.path == "/serverapi/mission/upload"
        await request.aread()
        self.uploads.append(request)
        return self.answer


@pytest.fixture
def bot(monkeypatch):
    fake = FakeBot()
    monkeypatch.setattr(
        dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    )
    return fake


@pytest.fixture
async def server(db_session):
    server = ServerFactory.build(name="Privé 1", dcsbot_name="VEAF - Privé 1", mission_upload=True)
    db_session.add(server)
    await db_session.commit()
    return server


async def _send(client: AsyncClient, user, server_id: int, body: bytes | None = None, **params):
    return await client.post(
        f"/api/mission-upload/servers/{server_id}",
        params={"filename": "Essai.miz", "folder": "oneshot", **params},
        content=_miz() if body is None else body,
        headers={**_auth(user), "Content-Type": "application/octet-stream"},
    )


@pytest.mark.parametrize("roles", ["ROLE_USER", "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER"])
async def test_a_member_without_the_role_gets_nothing(client: AsyncClient, db_session, server, bot, roles):
    user = await _user(db_session, roles)

    assert (await client.get("/api/mission-upload", headers=_auth(user))).status_code == 403
    assert (await client.get(f"/api/mission-upload/servers/{server.id}", headers=_auth(user))).status_code == 403
    assert (await _send(client, user, server.id)).status_code == 403
    assert bot.uploads == []


async def test_an_anonymous_visitor_gets_a_401(client: AsyncClient, server):
    assert (await client.get("/api/mission-upload")).status_code == 401
    assert (
        await client.post(f"/api/mission-upload/servers/{server.id}?filename=a.miz", content=b"x")
    ).status_code == 401


@pytest.mark.parametrize("admin", [False, True])
async def test_a_mission_reaches_the_bot_and_is_written_down(client: AsyncClient, db_session, server, bot, admin):
    # GIVEN a mission maker, or an admin
    user = await _user(db_session, factory=AdminFactory) if admin else await _user(db_session, MAKER)

    # WHEN they send a mission
    resp = await _send(client, user, server.id)

    # THEN the bot gets the file, its folder, and no order to replace or to load
    assert resp.status_code == 201, resp.text
    assert resp.json() == {"path": "oneshot/Essai.miz"}
    sent = bot.uploads[0].content
    assert _miz()[:30] in sent
    for field, value in (
        ("filename", "Essai.miz"),
        ("folder", "oneshot"),
        ("overwrite", "false"),
        ("load_after", "false"),
    ):
        assert f'name="{field}"\r\n\r\n{value}\r\n'.encode() in sent
    # AND the site keeps who sent it, and shows it
    row = (await db_session.execute(select(MissionUpload))).scalar_one()
    assert (row.user_id, row.path, row.size_bytes, len(row.sha256)) == (user.id, "oneshot/Essai.miz", len(_miz()), 64)
    assert row.confirmed
    page = (await client.get("/api/mission-upload", headers=_auth(user))).json()
    assert page["servers"] == [{"id": server.id, "name": "Privé 1"}]
    assert page["recent"][0]["user_nickname"] == user.nickname


async def test_the_page_gets_the_folders_and_the_missions(client: AsyncClient, db_session, server, bot):
    user = await _user(db_session, MAKER)
    resp = await client.get(f"/api/mission-upload/servers/{server.id}", headers=_auth(user))
    assert resp.json() == {
        "folders": ["", "campagnes", "campagnes/Kolkhida", "oneshot"],
        "missions": ["oneshot/Jeudi.miz"],
    }


async def test_an_existing_mission_is_replaced_only_when_asked(client: AsyncClient, db_session, server, bot):
    user = await _user(db_session, MAKER)
    bot.answer = httpx.Response(409, json={"detail": {"reason": "file_exists", "message": "already exists"}})
    resp = await _send(client, user, server.id)
    assert (resp.status_code, resp.json()["detail"]["reason"]) == (409, "file_exists")
    assert (await db_session.execute(select(MissionUpload))).first() is None

    bot.answer = httpx.Response(200, json={})
    assert (await _send(client, user, server.id, overwrite=True)).status_code == 201
    assert b'name="overwrite"\r\n\r\ntrue' in bot.uploads[-1].content


@pytest.mark.parametrize(
    "name", ["../a.miz", "a/b.miz", "a\\b.miz", "C:a.miz", "a.miz:x.miz", "a.exe", ".miz", "a\n.miz", "a.miz\n"]
)
async def test_a_bad_name_never_reaches_the_bot(client: AsyncClient, db_session, server, bot, name):
    user = await _user(db_session, MAKER)
    assert (await _send(client, user, server.id, filename=name)).status_code == 422
    assert bot.uploads == []


@pytest.mark.parametrize("body", [b"", b"not a zip", _miz("other")])
async def test_a_file_that_is_no_mission_never_reaches_the_bot(client: AsyncClient, db_session, server, bot, body):
    user = await _user(db_session, MAKER)
    resp = await _send(client, user, server.id, body)
    assert (resp.status_code, resp.json()["detail"]["reason"]) == (422, "not_a_mission")
    assert bot.uploads == []


async def test_an_unknown_folder_a_big_file_and_a_server_not_ticked_are_refused(
    client: AsyncClient, db_session, server, bot, monkeypatch
):
    user = await _user(db_session, MAKER)
    assert (await _send(client, user, server.id, folder="../Scripts")).status_code == 422
    other = ServerFactory.build(dcsbot_name="VEAF - Public 1")
    db_session.add(other)
    await db_session.commit()
    assert (await _send(client, user, other.id)).status_code == 404
    monkeypatch.setattr(settings, "MISSION_UPLOAD_MAX_MB", 0)
    assert (await _send(client, user, server.id)).status_code == 413
    assert bot.uploads == []


async def test_a_bot_without_the_folders_gets_no_mission(client: AsyncClient, db_session, server, bot):
    # GIVEN a bot not updated yet, which would ignore `overwrite` and replace a mission without a word
    user = await _user(db_session, MAKER)
    bot.folders = None
    resp = await _send(client, user, server.id)
    assert (resp.status_code, resp.json()["detail"]["reason"]) == (502, "bot_too_old")
    assert bot.uploads == []


@pytest.fixture
async def discord_maker(db_session):
    """A mission maker by Discord, as the last sync left them."""
    user = await _user(db_session, MAKER)
    user.discord_id = "222222222222222222"
    user.discord_synced_roles = ROLE_MISSION_UPLOAD
    db_session.add(DiscordRoleMapping(discord_role_id=ROLE_ID, label="DCS Mission", role=ROLE_MISSION_UPLOAD))
    await db_session.commit()
    monkey = {"roles": [], "status": 200}

    def discord(request: httpx.Request) -> httpx.Response:
        return httpx.Response(monkey["status"], json={"roles": monkey["roles"]})

    return user, monkey, discord


@pytest.mark.parametrize(
    ("roles", "http_status", "expected"), [([], 200, 403), ([ROLE_ID], 200, 201), ([ROLE_ID], 500, 503)]
)
async def test_discord_is_asked_again_before_each_upload(
    client: AsyncClient, db_session, server, bot, discord_maker, monkeypatch, roles, http_status, expected
):
    # GIVEN a role still in the cache, and what Discord says now: gone, still there, or nothing
    user, answer, discord = discord_maker
    answer.update(roles=roles, status=http_status)
    monkeypatch.setattr(settings, "DISCORD_BOT_TOKEN", "t")
    monkeypatch.setattr(settings, "DISCORD_GUILD_ID", "1")
    real = httpx.AsyncClient
    monkeypatch.setattr(
        discord_roles.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(discord)) if kw.get("timeout") else real(**kw),
    )
    monkeypatch.setitem(discord_roles._member_roles_cache, user.discord_id, frozenset({ROLE_ID}))

    # THEN the answer of now decides
    assert (await _send(client, user, server.id)).status_code == expected
    assert len(bot.uploads) == (1 if expected == 201 else 0)
    discord_roles.clear_caches()


async def test_an_upload_the_bot_never_confirmed_stays_written_down(
    client: AsyncClient, db_session, server, bot, monkeypatch
):
    user = await _user(db_session, MAKER)

    async def lost(*_args, **_kw):
        raise dcsbot_service.MissionBotError(503, "bot_unreachable")

    monkeypatch.setattr(dcsbot_service, "upload_mission", lost)
    resp = await _send(client, user, server.id)
    assert (resp.status_code, resp.json()["detail"]["reason"]) == (502, "not_confirmed")
    row = (await db_session.execute(select(MissionUpload))).scalar_one()
    assert (row.confirmed, row.user_id) == (False, user.id)


async def test_everybody_cannot_be_given_the_upload(client: AsyncClient, db_session):
    admin = await _user(db_session, factory=AdminFactory)
    body = {"discord_role_id": "guest", "label": "Invité", "role": ROLE_MISSION_UPLOAD}
    assert (await client.post("/api/admin/discord-roles", json=body, headers=_auth(admin))).status_code == 422
    body["discord_role_id"] = ROLE_ID
    assert (await client.post("/api/admin/discord-roles", json=body, headers=_auth(admin))).status_code == 201

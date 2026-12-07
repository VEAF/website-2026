"""Radio messages: ROLE_RADIO (or admin) sends, the port comes from the bot, the gateway's answers become clear messages, every send is logged."""

import json
from unittest.mock import patch

import httpx
import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.config import settings
from app.models.discord_role_mapping import DiscordRoleMapping
from app.models.radio import RadioMessage
from app.services import dcsbot as dcsbot_service
from app.services import srs_gateway
from tests.factories import AdminFactory, ServerFactory, UserFactory

PRIVATE_1 = "VEAF (www.veaf.org) [fr] - Privé 1"
PUBLIC_1 = "VEAF (www.veaf.org) [fr] - Public 1"
BOT_SERVERS = [
    {
        "name": PRIVATE_1,
        "status": "Paused",
        "extensions": [
            {"name": "SRS", "version": "2.4.1.0", "value": "srs.veaf.org:5102\n🔹 Pass: (hidden)"},
            {"name": "Tacview", "value": "- dcs.veaf.org:42874"},
        ],
    },
    {"name": PUBLIC_1, "status": "Paused", "extensions": [{"name": "SRS", "value": "srs.veaf.org:5002"}]},
    # A stopped server lists no extension: it cannot be chosen
    {"name": "VEAF (www.veaf.org) [fr] - Public Foothold 1", "status": "Shutdown", "extensions": []},
]
MESSAGE = {
    "server_name": PRIVATE_1,
    "frequencies": [{"mhz": 251.0, "modulation": "AM"}, {"mhz": 30.0, "modulation": "FM"}],
    "coalition": 2,
    "text": "  Kobuleti, piste 07 en service.  ",
}


@pytest.fixture(autouse=True)
def configured(monkeypatch):
    monkeypatch.setattr(settings, "SRS_GATEWAY_URL", "http://srs-gateway:8080/")
    monkeypatch.setattr(settings, "SRS_GATEWAY_KEY", SecretStr("gateway-key"))


@pytest.fixture(autouse=True)
def bot():
    async def fake():
        return BOT_SERVERS

    with patch.object(dcsbot_service, "get_servers", new=fake):
        yield


@pytest.fixture
def gateway():
    """A fake gateway: records the requests, answers `answer` (status, json body; status None = network error)."""
    state = {"answer": (202, {"id": "abc123", "queued": 1}), "requests": []}

    def handler(request: httpx.Request) -> httpx.Response:
        state["requests"].append(request)
        status_code, body = state["answer"]
        if status_code is None:
            raise httpx.ConnectError("refused", request=request)
        return httpx.Response(status_code, json=body)

    with patch.object(srs_gateway, "_client", new=lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler))):
        yield state


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _save(db: AsyncSession, user):
    db.add(user)
    await db.commit()
    return user


async def _radio_user(db: AsyncSession, roles: str = "ROLE_USER,ROLE_RADIO"):
    return await _save(db, UserFactory.build(roles=roles))


async def _log(db: AsyncSession) -> list[RadioMessage]:
    return list((await db.execute(select(RadioMessage))).scalars())


async def test_radio_role_sends_on_the_web_channel_and_the_send_is_logged(
    client: AsyncClient, db_session: AsyncSession, gateway
):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))

    # THEN
    assert resp.status_code == 202
    assert resp.json()["gateway_id"] == "abc123"
    assert resp.json()["queued"] == 1
    sent = gateway["requests"][0]
    assert str(sent.url) == "http://srs-gateway:8080/say"
    assert sent.headers["X-API-Key"] == "gateway-key"
    assert json.loads(sent.content) == {
        "srs_port": 5102,
        "frequencies": [251.0, 30.0],
        "modulations": ["AM", "FM"],
        "coalition": 2,
        "name": f"Site VEAF - {user.nickname}",
        "text": "Kobuleti, piste 07 en service.",
        "voice": None,
        "channel": "web",
    }
    [entry] = await _log(db_session)
    assert entry.user_id == user.id
    assert entry.author_nickname == user.nickname
    assert entry.server_name == PRIVATE_1
    assert entry.srs_port == 5102
    assert entry.frequencies == "251.000 AM, 30.000 FM"
    assert entry.coalition == 2
    assert entry.text == "Kobuleti, piste 07 en service."
    assert entry.status_code == 202
    assert entry.gateway_id == "abc123"


async def test_admin_may_send_without_the_radio_role(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())

    # WHEN
    resp = await client.post(
        "/api/radio/messages", json={**MESSAGE, "voice": "fr_FR-siwis-medium"}, headers=_auth(admin)
    )

    # THEN
    assert resp.status_code == 202
    assert json.loads(gateway["requests"][0].content)["voice"] == "fr_FR-siwis-medium"


async def test_member_without_the_radio_role_is_refused(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session, roles="ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")

    # WHEN
    send = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    servers = await client.get("/api/radio/servers", headers=_auth(user))

    # THEN
    assert send.status_code == 403
    assert servers.status_code == 403
    assert gateway["requests"] == []
    assert await _log(db_session) == []


async def test_anonymous_is_refused(client: AsyncClient, gateway):
    # WHEN
    resp = await client.post("/api/radio/messages", json=MESSAGE)

    # THEN
    assert resp.status_code == 401
    assert gateway["requests"] == []


@pytest.mark.parametrize(
    "url,key",
    [
        ("", "gateway-key"),
        ("http://srs-gateway:8080", ""),
        # the key would cross the internet in clear text
        ("http://srs.veaf.org:8080", "gateway-key"),
    ],
)
async def test_unconfigured_gateway_disables_the_feature(
    client: AsyncClient, db_session: AsyncSession, gateway, monkeypatch, url, key
):
    # GIVEN
    monkeypatch.setattr(settings, "SRS_GATEWAY_URL", url)
    monkeypatch.setattr(settings, "SRS_GATEWAY_KEY", SecretStr(key))
    user = await _radio_user(db_session)

    # WHEN
    send = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    servers = await client.get("/api/radio/servers", headers=_auth(user))

    # THEN
    assert send.status_code == 503
    assert servers.status_code == 503
    assert "pas configuré" in servers.json()["detail"]
    assert gateway["requests"] == []


async def test_servers_list_the_running_servers_with_their_srs_port_and_site_label(
    client: AsyncClient, db_session: AsyncSession
):
    # GIVEN
    user = await _radio_user(db_session)
    db_session.add(ServerFactory.build(name="Privé 1", code="prive1", dcsbot_name=PRIVATE_1))
    await db_session.commit()

    # WHEN
    resp = await client.get("/api/radio/servers", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json()["servers"] == [
        {"name": PRIVATE_1, "label": "Privé 1", "srs_port": 5102},
        {"name": PUBLIC_1, "label": PUBLIC_1, "srs_port": 5002},
    ]


async def test_stopped_or_unknown_server_is_refused_before_the_gateway(
    client: AsyncClient, db_session: AsyncSession, gateway
):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.post(
        "/api/radio/messages",
        json={**MESSAGE, "server_name": "VEAF (www.veaf.org) [fr] - Public Foothold 1"},
        headers=_auth(user),
    )

    # THEN
    assert resp.status_code == 400
    assert "pas démarré" in resp.json()["detail"]
    assert gateway["requests"] == []


async def test_bot_down_is_a_503(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)

    async def down():
        return None

    # WHEN
    with patch.object(dcsbot_service, "get_servers", new=down):
        resp = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))

    # THEN
    assert resp.status_code == 503
    assert "DCSServerBot" in resp.json()["detail"]
    assert gateway["requests"] == []


@pytest.mark.parametrize(
    "gateway_status,body,expected_status,expected_words",
    [
        (400, {"detail": "unknown voice"}, 400, "unknown voice"),
        (401, {"detail": "bad key"}, 502, "clé"),
        (404, {"detail": "unknown srs_port"}, 502, "ne connaît pas"),
        (413, {"detail": "too long"}, 413, "trop long"),
        (429, {"detail": "queue full"}, 429, "réessayez"),
        (503, {"detail": "not connected"}, 503, "pas connecté"),
        (500, {"detail": "boom"}, 502, "code 500"),
        (None, None, 502, "ne répond pas"),
    ],
)
async def test_gateway_refusals_become_clear_messages_and_are_logged(
    client: AsyncClient, db_session: AsyncSession, gateway, gateway_status, body, expected_status, expected_words
):
    # GIVEN
    user = await _radio_user(db_session)
    gateway["answer"] = (gateway_status, body)

    # WHEN
    resp = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))

    # THEN
    assert resp.status_code == expected_status
    assert expected_words in resp.json()["detail"]
    [entry] = await _log(db_session)
    assert entry.status_code == gateway_status
    assert entry.gateway_id is None


@pytest.mark.parametrize(
    "change",
    [
        {"text": "x" * 1001},
        {"text": "   "},
        {"frequencies": []},
        {"frequencies": [{"mhz": 251.0, "modulation": "AM"}] * 11},
        {"frequencies": [{"mhz": 0, "modulation": "AM"}]},
        {"frequencies": [{"mhz": 251.0, "modulation": "USB"}]},
        {"coalition": 3},
    ],
)
async def test_invalid_message_is_refused_before_the_gateway(
    client: AsyncClient, db_session: AsyncSession, gateway, change
):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.post("/api/radio/messages", json={**MESSAGE, **change}, headers=_auth(user))

    # THEN
    assert resp.status_code == 422
    assert gateway["requests"] == []


async def test_admin_log_lists_the_newest_first(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)
    admin = await _save(db_session, AdminFactory.build())
    await client.post("/api/radio/messages", json={**MESSAGE, "text": "premier"}, headers=_auth(user))
    gateway["answer"] = (429, {"detail": "queue full"})
    await client.post("/api/radio/messages", json={**MESSAGE, "text": "second"}, headers=_auth(user))

    # WHEN
    resp = await client.get("/api/admin/radio-messages", headers=_auth(admin))
    refused = await client.get("/api/admin/radio-messages", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 2
    assert [m["text"] for m in body["items"]] == ["second", "premier"]
    assert [m["status_code"] for m in body["items"]] == [429, 202]
    assert refused.status_code == 403


async def test_radio_role_can_be_mapped_from_discord(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())

    # WHEN
    resp = await client.post(
        "/api/admin/discord-roles",
        json={"discord_role_id": "123456789012345678", "label": "Contrôleurs", "role": "ROLE_RADIO"},
        headers=_auth(admin),
    )

    # THEN
    assert resp.status_code == 201
    [mapping] = (await db_session.execute(select(DiscordRoleMapping))).scalars()
    assert mapping.role == "ROLE_RADIO"


@pytest.mark.parametrize(
    "url,allowed",
    [
        ("https://srs.veaf.org", True),
        ("http://srs-gateway:8080", True),
        ("http://127.0.0.1:8080", True),
        ("http://172.18.0.5:8080", True),
        ("http://srs.veaf.org:8080", False),
        ("http://116.202.81.42:8080", False),
    ],
)
def test_the_key_only_travels_over_https_or_inside_the_host(url, allowed):
    # WHEN / THEN
    assert srs_gateway.can_send_key(url) is allowed

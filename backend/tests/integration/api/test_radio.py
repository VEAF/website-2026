"""Radio messages: the server's rule (cadets and members on a private server, every account on a public one) or
ROLE_RADIO (or admin) sends unless banned, the port comes from the bot, the gateway's answers
become clear messages, every send is logged; send limit and guard frequencies for non-admins."""

import json
from datetime import UTC, datetime, timedelta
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
from app.models.radio import RadioBan, RadioMessage
from app.services import dcsbot as dcsbot_service
from app.api import radio as radio_api
from app.services import discord_role_sync, radio_presets, srs_gateway
from app.models.user import User
from tests.factories import AdminFactory, ServerFactory, UserFactory

PRIVATE_1 = "VEAF (www.veaf.org) [fr] - Privé 1"
PUBLIC_1 = "VEAF (www.veaf.org) [fr] - Public 1"
BOT_SERVERS = [
    {
        "name": PRIVATE_1,
        "status": "Paused",
        "password": "secret",
        "extensions": [
            {"name": "SRS", "version": "2.4.1.0", "value": "srs.veaf.org:5102\n🔹 Pass: (hidden)"},
            {"name": "Tacview", "value": "- dcs.veaf.org:42874"},
        ],
    },
    {
        "name": PUBLIC_1,
        "status": "Paused",
        "password": "",
        "extensions": [{"name": "SRS", "value": "srs.veaf.org:5002"}],
    },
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


@pytest.fixture(autouse=True)
def gateway():
    """A fake gateway: records the requests, answers `answer` (status, json body; status None = network error).

    Autouse: a radio ban also tells the gateway (live radio), and no test may reach the network.
    """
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


async def _radio_user(db: AsyncSession, roles: str = "ROLE_USER,ROLE_RADIO", status: int = User.STATUS_GUEST):
    """A guest by default: the roles alone decide on a private server."""
    return await _save(db, UserFactory.build(roles=roles, status=status))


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


async def test_a_guest_without_the_radio_role_is_refused_on_a_private_server(
    client: AsyncClient, db_session: AsyncSession, gateway
):
    # GIVEN
    user = await _radio_user(db_session, roles="ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER")

    # WHEN
    send = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    servers = await client.get("/api/radio/servers", headers=_auth(user))

    # THEN: refused on the private server, which the list leaves out, inviting them to join the VEAF
    assert send.status_code == 403
    assert servers.status_code == 200
    assert [s["name"] for s in servers.json()["servers"]] == [PUBLIC_1]
    assert servers.json()["join"] == "join"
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
        {"name": PRIVATE_1, "label": "Privé 1", "srs_port": 5102, "private": True, "transmit": True},
        {"name": PUBLIC_1, "label": PUBLIC_1, "srs_port": 5002, "private": False, "transmit": True},
    ]
    assert resp.json()["join"] is None
    assert resp.json()["voices"] == [
        {"id": "fr_FR-siwis-medium", "label": "Française, femme"},
        {"id": "en_GB-cori-medium", "label": "Anglaise (britannique), femme"},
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


# --- Radio bans --------------------------------------------------------------------------------------------------


async def _ban(db: AsyncSession, user, **fields) -> RadioBan:
    ban = RadioBan(user_id=user.id, reason="Spam radio", created_by_nickname="admin", **fields)
    db.add(ban)
    await db.commit()
    return ban


async def test_banned_user_is_refused_without_the_reason(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)
    await _ban(db_session, user)

    # WHEN
    send = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    servers = await client.get("/api/radio/servers", headers=_auth(user))
    me = await client.get("/api/users/me", headers=_auth(user))

    # THEN
    assert send.status_code == 403
    assert send.json()["detail"] == "Vous n'avez pas accès à la radio."
    assert "Spam" not in send.text
    # the ban takes sending away, not listening
    assert servers.status_code == 200
    assert me.json()["can_send_radio"] is False
    assert me.json()["can_listen_radio"] is True
    assert gateway["requests"] == []
    assert await _log(db_session) == []


async def test_expired_or_lifted_ban_no_longer_counts(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)
    await _ban(db_session, user, ends_at=datetime.now(UTC) - timedelta(minutes=1))
    await _ban(db_session, user, lifted_at=datetime.now(UTC), lifted_by_nickname="admin")

    # WHEN
    send = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    me = await client.get("/api/users/me", headers=_auth(user))

    # THEN
    assert send.status_code == 202
    assert me.json()["can_send_radio"] is True


async def test_ban_until_a_future_date_counts(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)
    await _ban(db_session, user, ends_at=datetime.now(UTC) + timedelta(days=3))

    # WHEN
    resp = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))

    # THEN
    assert resp.status_code == 403


async def test_discord_giving_the_role_back_does_not_lift_the_ban(
    client: AsyncClient, db_session: AsyncSession, gateway, monkeypatch
):
    # GIVEN a banned user without ROLE_RADIO, who holds the Discord role mapped to it
    user = await _save(db_session, UserFactory.build(roles="ROLE_USER", discord_id="42"))
    db_session.add(DiscordRoleMapping(discord_role_id="777", label="Contrôleurs", role="ROLE_RADIO"))
    await db_session.commit()
    await _ban(db_session, user)

    async def held(discord_id):
        return {"777"}

    monkeypatch.setattr(discord_role_sync, "get_member_role_ids", held)

    # WHEN the hourly sync gives the role back
    changed = await discord_role_sync.sync_user_roles(db_session, user)
    await db_session.commit()
    resp = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))

    # THEN
    assert changed is True
    assert user.has_role("ROLE_RADIO")
    assert resp.status_code == 403
    assert gateway["requests"] == []


async def test_admin_bans_a_user_for_good_or_until_a_date_and_lifts_it(
    client: AsyncClient, db_session: AsyncSession, gateway
):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())
    user = await _radio_user(db_session)
    other = await _radio_user(db_session)
    until = (datetime.now(UTC) + timedelta(days=7)).replace(microsecond=0)

    # WHEN
    for_good = await client.post(
        "/api/admin/radio-bans", json={"user_id": user.id, "reason": "  Spam  "}, headers=_auth(admin)
    )
    dated = await client.post(
        "/api/admin/radio-bans",
        json={"user_id": other.id, "reason": "Insultes", "ends_at": until.isoformat()},
        headers=_auth(admin),
    )
    twice = await client.post("/api/admin/radio-bans", json={"user_id": user.id, "reason": "x"}, headers=_auth(admin))
    refused = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    lifted = await client.post(f"/api/admin/radio-bans/{for_good.json()['id']}/lift", headers=_auth(admin))
    lifted_twice = await client.post(f"/api/admin/radio-bans/{for_good.json()['id']}/lift", headers=_auth(admin))
    allowed = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    active = await client.get("/api/admin/radio-bans", params={"active": True}, headers=_auth(admin))
    past = await client.get("/api/admin/radio-bans", params={"active": False}, headers=_auth(admin))
    every = await client.get("/api/admin/radio-bans", headers=_auth(admin))

    # THEN
    assert for_good.status_code == 201
    assert for_good.json()["reason"] == "Spam"
    assert for_good.json()["ends_at"] is None
    assert for_good.json()["created_by_nickname"] == admin.nickname
    assert for_good.json()["active"] is True
    assert dated.status_code == 201
    assert datetime.fromisoformat(dated.json()["ends_at"]) == until
    assert twice.status_code == 409
    assert refused.status_code == 403
    assert lifted.status_code == 200
    assert lifted.json()["active"] is False
    assert lifted.json()["lifted_by_nickname"] == admin.nickname
    assert lifted_twice.status_code == 409
    assert allowed.status_code == 202
    assert [b["user_nickname"] for b in active.json()["items"]] == [other.nickname]
    assert [b["user_nickname"] for b in past.json()["items"]] == [user.nickname]
    assert every.json()["total"] == 2


async def test_an_admin_cannot_be_banned(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())
    other_admin = await _save(db_session, AdminFactory.build())

    # WHEN
    resp = await client.post(
        "/api/admin/radio-bans", json={"user_id": other_admin.id, "reason": "Spam"}, headers=_auth(admin)
    )

    # THEN
    assert resp.status_code == 400
    assert "administrateur" in resp.json()["detail"]
    assert (await db_session.execute(select(RadioBan))).scalars().all() == []


async def test_a_ban_ending_in_the_past_or_by_a_non_admin_is_refused(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())
    user = await _radio_user(db_session)
    past = (datetime.now(UTC) - timedelta(hours=1)).isoformat()

    # WHEN
    in_the_past = await client.post(
        "/api/admin/radio-bans", json={"user_id": user.id, "reason": "Spam", "ends_at": past}, headers=_auth(admin)
    )
    by_a_user = await client.post(
        "/api/admin/radio-bans", json={"user_id": admin.id, "reason": "x"}, headers=_auth(user)
    )

    # THEN
    assert in_the_past.status_code == 400
    assert by_a_user.status_code == 403


async def test_admin_log_says_who_can_be_banned_and_what_went_on_the_guard(
    client: AsyncClient, db_session: AsyncSession, gateway
):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())
    user = await _radio_user(db_session)
    await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    await client.post("/api/radio/messages", json={**MESSAGE, "guard": "uhf"}, headers=_auth(admin))
    await _ban(db_session, user)

    # WHEN
    resp = await client.get("/api/admin/radio-messages", headers=_auth(admin))

    # THEN
    by_author = {m["author_nickname"]: m for m in resp.json()["items"]}
    assert by_author[user.nickname]["author_banned"] is True
    assert by_author[user.nickname]["author_is_admin"] is False
    assert by_author[user.nickname]["on_guard"] is False
    assert by_author[admin.nickname]["author_is_admin"] is True
    assert by_author[admin.nickname]["on_guard"] is True
    assert by_author[admin.nickname]["frequencies"] == "251.000 AM, 30.000 FM, 243.000 AM"


# --- Send limit -------------------------------------------------------------------------------------------------


async def test_a_user_may_send_five_messages_a_minute(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)
    for _ in range(5):
        assert (await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))).status_code == 202

    # WHEN
    resp = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))

    # THEN
    assert resp.status_code == 429
    assert resp.json()["detail"] == "Trop de messages, réessayez dans une minute."
    assert len(gateway["requests"]) == 5
    assert len(await _log(db_session)) == 5


async def test_the_limit_counts_the_last_minute_of_the_log_only(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN five messages logged two minutes ago (the count is read from the database, not from memory)
    user = await _radio_user(db_session)
    for _ in range(5):
        await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    for entry in await _log(db_session):
        entry.created_at = datetime.now(UTC) - timedelta(minutes=2)
    await db_session.commit()

    # WHEN
    resp = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))

    # THEN
    assert resp.status_code == 202


async def test_the_limit_is_set_by_environment_and_admins_are_exempt(
    client: AsyncClient, db_session: AsyncSession, gateway, monkeypatch
):
    # GIVEN
    monkeypatch.setattr(settings, "RADIO_RATE_LIMIT_PER_MINUTE", 2)
    user = await _radio_user(db_session)
    admin = await _save(db_session, AdminFactory.build())

    # WHEN
    user_codes = [
        (await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))).status_code for _ in range(3)
    ]
    admin_codes = [
        (await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(admin))).status_code for _ in range(6)
    ]

    # THEN
    assert user_codes == [202, 202, 429]
    assert admin_codes == [202] * 6


# --- Guard ------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        {"guard": "uhf"},
        {"guard": "both"},
        {"frequencies": [{"mhz": 243.0, "modulation": "AM"}]},
        {"frequencies": [{"mhz": 251.0, "modulation": "AM"}, {"mhz": 121.501, "modulation": "AM"}]},
    ],
)
async def test_the_guard_is_refused_to_a_non_admin(client: AsyncClient, db_session: AsyncSession, gateway, change):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.post("/api/radio/messages", json={**MESSAGE, **change}, headers=_auth(user))

    # THEN
    assert resp.status_code == 403
    assert "garde" in resp.json()["detail"]
    assert gateway["requests"] == []
    assert await _log(db_session) == []


async def test_a_frequency_next_to_the_guard_is_allowed(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)
    message = {**MESSAGE, "frequencies": [{"mhz": 243.002, "modulation": "AM"}]}

    # WHEN
    resp = await client.post("/api/radio/messages", json=message, headers=_auth(user))

    # THEN
    assert resp.status_code == 202


async def test_the_guard_choice_adds_its_frequencies_without_duplicates(
    client: AsyncClient, db_session: AsyncSession, gateway
):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())
    message = {**MESSAGE, "frequencies": [{"mhz": 251.0, "modulation": "AM"}, {"mhz": 243.0, "modulation": "AM"}]}

    # WHEN
    resp = await client.post("/api/radio/messages", json={**message, "guard": "both"}, headers=_auth(admin))

    # THEN
    assert resp.status_code == 202
    sent = json.loads(gateway["requests"][0].content)
    assert sent["frequencies"] == [251.0, 243.0, 121.5]
    assert sent["modulations"] == ["AM", "AM", "AM"]
    [entry] = await _log(db_session)
    assert entry.on_guard is True


async def test_the_guard_may_not_push_the_list_beyond_the_gateway_maximum(
    client: AsyncClient, db_session: AsyncSession, gateway
):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())
    ten = [{"mhz": 250.0 + i, "modulation": "AM"} for i in range(10)]

    # WHEN
    resp = await client.post(
        "/api/radio/messages", json={**MESSAGE, "frequencies": ten, "guard": "vhf"}, headers=_auth(admin)
    )

    # THEN
    assert resp.status_code == 400
    assert "10 au plus" in resp.json()["detail"]
    assert gateway["requests"] == []


# --- Voices -----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("voice", ["fr_FR-siwis-medium", "en_GB-cori-medium"])
async def test_a_voice_of_the_list_is_sent(client: AsyncClient, db_session: AsyncSession, gateway, voice):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.post("/api/radio/messages", json={**MESSAGE, "voice": voice}, headers=_auth(user))

    # THEN
    assert resp.status_code == 202
    assert json.loads(gateway["requests"][0].content)["voice"] == voice


async def test_a_voice_outside_the_list_is_refused(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.post(
        "/api/radio/messages", json={**MESSAGE, "voice": "de_DE-thorsten-medium"}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 400
    assert "Voix inconnue" in resp.json()["detail"]
    assert gateway["requests"] == []
    assert await _log(db_session) == []


# --------------------------------------------------------------------------- live radio (gateway's web client)

LIVE = {"server_name": PRIVATE_1}
TICKET = {"ticket": "t" * 43, "expires_in": 60, "callsign": "WEB Zip"}


@pytest.fixture(autouse=True)
def fresh_live_limit():
    radio_api._live_tickets.clear()
    yield
    radio_api._live_tickets.clear()


async def test_radio_role_gets_a_live_ticket_for_the_server_srs(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)
    gateway["answer"] = (201, TICKET)

    # WHEN
    resp = await client.post("/api/radio/live", json=LIVE, headers=_auth(user))

    # THEN
    assert resp.status_code == 201
    assert resp.json() == {
        "ticket": "t" * 43,
        "expires_in": 60,
        "ws_path": "/srs/ws",
        "callsign": "WEB Zip",
        "srs_port": 5102,
        "transmit": True,
        "guard": False,
        "tx_per_minute": 5,
    }
    sent = gateway["requests"][0]
    assert str(sent.url) == "http://srs-gateway:8080/web/tickets"
    assert sent.headers["X-API-Key"] == "gateway-key"
    assert json.loads(sent.content) == {
        "user": str(user.id),
        "nickname": user.nickname,
        "srs_port": 5102,
        "transmit": True,
        "guard": False,
        "tx_per_minute": 5,
    }


async def test_admin_live_ticket_has_the_guard_and_no_limit(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())
    gateway["answer"] = (201, TICKET)

    # WHEN
    resp = await client.post("/api/radio/live", json=LIVE, headers=_auth(admin))

    # THEN
    assert resp.status_code == 201
    assert resp.json()["guard"] is True
    assert resp.json()["tx_per_minute"] == 0
    sent = json.loads(gateway["requests"][0].content)
    assert sent["guard"] is True and sent["tx_per_minute"] == 0


async def test_live_radio_needs_the_listen_right(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN a guest, on a private server
    member = await _radio_user(db_session, roles="ROLE_USER")

    # WHEN
    no_role = await client.post("/api/radio/live", json=LIVE, headers=_auth(member))
    anonymous = await client.post("/api/radio/live", json=LIVE)

    # THEN
    assert no_role.status_code == 403
    assert no_role.json()["detail"] == "Vous n'avez pas accès à la radio."
    assert anonymous.status_code == 401
    assert gateway["requests"] == []


@pytest.mark.parametrize("banned", [False, True])
async def test_listener_or_banned_sender_gets_a_listen_only_ticket(
    client: AsyncClient, db_session: AsyncSession, gateway, banned
):
    # GIVEN a listener, or a sender whose ban takes sending away but not listening
    if banned:
        user = await _radio_user(db_session)
        db_session.add(RadioBan(user_id=user.id, reason="Spam", created_at=datetime.now(UTC), created_by_nickname="x"))
        await db_session.commit()
    else:
        user = await _radio_user(db_session, roles="ROLE_USER,ROLE_RADIO_LISTEN")
    gateway["answer"] = (201, TICKET)

    # WHEN
    resp = await client.post("/api/radio/live", json=LIVE, headers=_auth(user))

    # THEN
    assert resp.status_code == 201
    assert resp.json()["transmit"] is False
    assert resp.json()["guard"] is False
    sent = json.loads(gateway["requests"][0].content)
    assert sent["transmit"] is False and sent["guard"] is False


async def test_listener_cannot_send_a_radio_message(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session, roles="ROLE_USER,ROLE_RADIO_LISTEN")

    # WHEN
    send = await client.post("/api/radio/messages", json=MESSAGE, headers=_auth(user))
    servers = await client.get("/api/radio/servers", headers=_auth(user))
    me = await client.get("/api/users/me", headers=_auth(user))

    # THEN: on the private server it listens only; on a public one a guest speaks like everyone
    assert send.status_code == 403
    assert servers.status_code == 200
    assert [(s["name"], s["transmit"]) for s in servers.json()["servers"]] == [(PRIVATE_1, False), (PUBLIC_1, True)]
    assert me.json()["can_send_radio"] is True
    assert me.json()["can_listen_radio"] is True
    assert gateway["requests"] == []
    assert await _log(db_session) == []


async def test_live_radio_refuses_an_unknown_server_before_the_gateway(
    client: AsyncClient, db_session: AsyncSession, gateway
):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.post(
        "/api/radio/live", json={"server_name": "VEAF (www.veaf.org) [fr] - Public Foothold 1"}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 400
    assert gateway["requests"] == []


@pytest.mark.parametrize(
    ("answer", "code", "words"),
    [
        ((None, None), 502, "ne répond pas"),
        ((401, {"detail": "clé absente ou fausse"}), 502, "clé du site"),
        ((403, {"detail": "le client site ne peut pas demander de ticket"}), 502, "n'autorise pas le site"),
        ((404, {"detail": "srs_port inconnu : 5102"}), 502, "ne connaît pas"),
        ((429, {"detail": "trop d'utilisateurs web"}), 429, "Trop d'auditeurs"),
        ((503, {"detail": "réception coupée"}), 503, "pas disponible"),
        ((201, {"pas": "de ticket"}), 502, "ne répond pas"),
        ((500, {"detail": "boum"}), 502, "code 500"),
    ],
)
async def test_live_radio_gateway_refusals_become_clear_messages(
    client: AsyncClient, db_session: AsyncSession, gateway, answer, code, words
):
    # GIVEN
    user = await _radio_user(db_session)
    gateway["answer"] = answer

    # WHEN
    resp = await client.post("/api/radio/live", json=LIVE, headers=_auth(user))

    # THEN
    assert resp.status_code == code
    assert words in resp.json()["detail"]


async def test_live_tickets_are_limited_per_user_except_admins(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN
    user = await _radio_user(db_session)
    admin = await _save(db_session, AdminFactory.build())
    gateway["answer"] = (201, TICKET)

    # WHEN
    users = [(await client.post("/api/radio/live", json=LIVE, headers=_auth(user))).status_code for _ in range(11)]
    admins = [(await client.post("/api/radio/live", json=LIVE, headers=_auth(admin))).status_code for _ in range(11)]

    # THEN
    assert users == [201] * 10 + [429]
    assert admins == [201] * 11


async def test_live_radio_disabled_without_the_gateway(
    client: AsyncClient, db_session: AsyncSession, gateway, monkeypatch
):
    # GIVEN
    user = await _radio_user(db_session)
    monkeypatch.setattr(settings, "SRS_GATEWAY_KEY", SecretStr(""))

    # WHEN
    resp = await client.post("/api/radio/live", json=LIVE, headers=_auth(user))

    # THEN
    assert resp.status_code == 503
    assert gateway["requests"] == []


@pytest.mark.parametrize("answer", [(200, {"closed": 1}), (200, {"closed": 0}), (None, None), (403, {"detail": "x"})])
async def test_a_ban_closes_the_live_radio_whatever_the_gateway_says(
    client: AsyncClient, db_session: AsyncSession, gateway, answer
):
    # GIVEN
    admin = await _save(db_session, AdminFactory.build())
    user = await _radio_user(db_session)
    gateway["answer"] = answer

    # WHEN
    resp = await client.post("/api/admin/radio-bans", json={"user_id": user.id, "reason": "Spam"}, headers=_auth(admin))

    # THEN
    assert resp.status_code == 201
    [kick] = gateway["requests"]
    assert str(kick.url) == "http://srs-gateway:8080/web/kick"
    assert json.loads(kick.content) == {"user": str(user.id)}


# --- airfield presets of the live radio


@pytest.fixture
def airbases():
    """What radio_presets.airbase_presets answers (None: the bot cannot say), and the servers asked."""
    state = {"answer": [{"name": "Batumi", "code": "UGSB", "coalition": 2, "vhf_mhz": [131.0]}], "asked": []}

    async def fake(server_name: str):
        state["asked"].append(server_name)
        if isinstance(state["answer"], Exception):
            raise state["answer"]
        return state["answer"]

    with patch.object(radio_presets, "airbase_presets", new=fake):
        yield state


async def test_airbases_lists_the_vhf_of_the_running_mission(client: AsyncClient, db_session: AsyncSession, airbases):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.get("/api/radio/airbases", params={"server_name": PRIVATE_1}, headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json() == {
        "server_name": PRIVATE_1,
        "airbases": [{"name": "Batumi", "code": "UGSB", "coalition": 2, "vhf_mhz": [131.0]}],
    }
    assert airbases["asked"] == [PRIVATE_1]


async def test_airbases_needs_the_listen_right(client: AsyncClient, db_session: AsyncSession, airbases):
    # GIVEN a guest, a listener and a banned sender, on a private server
    member = await _radio_user(db_session, roles="ROLE_USER")
    listener = await _radio_user(db_session, roles="ROLE_USER,ROLE_RADIO_LISTEN")
    banned = await _radio_user(db_session)
    db_session.add(RadioBan(user_id=banned.id, reason="Spam", created_at=datetime.now(UTC), created_by_nickname="x"))
    await db_session.commit()

    # WHEN
    anonymous = await client.get("/api/radio/airbases", params={"server_name": PRIVATE_1})
    without_role = await client.get("/api/radio/airbases", params={"server_name": PRIVATE_1}, headers=_auth(member))
    listening = await client.get("/api/radio/airbases", params={"server_name": PRIVATE_1}, headers=_auth(listener))
    while_banned = await client.get("/api/radio/airbases", params={"server_name": PRIVATE_1}, headers=_auth(banned))

    # THEN
    assert anonymous.status_code == 401
    assert without_role.status_code == 403 and without_role.json()["detail"] == radio_api.NO_ACCESS
    # a ban takes sending away, not listening
    assert listening.status_code == 200
    assert while_banned.status_code == 200
    assert airbases["asked"] == [PRIVATE_1, PRIVATE_1]


async def test_airbases_unavailable_is_a_503(client: AsyncClient, db_session: AsyncSession, airbases):
    # GIVEN
    user = await _radio_user(db_session)
    airbases["answer"] = None

    # WHEN
    resp = await client.get("/api/radio/airbases", params={"server_name": PRIVATE_1}, headers=_auth(user))

    # THEN
    assert resp.status_code == 503
    assert resp.json()["detail"] == radio_api.AIRBASES_DOWN


async def test_airbases_of_a_server_the_bot_does_not_know_is_a_404(
    client: AsyncClient, db_session: AsyncSession, airbases
):
    # GIVEN
    user = await _radio_user(db_session)
    airbases["answer"] = dcsbot_service.UnknownServerError(PRIVATE_1)

    # WHEN
    resp = await client.get("/api/radio/airbases", params={"server_name": PRIVATE_1}, headers=_auth(user))

    # THEN
    assert resp.status_code == 404
    assert resp.json()["detail"] == radio_api.BOT_UNKNOWN_SERVER


async def test_airbases_needs_a_server_name(client: AsyncClient, db_session: AsyncSession, airbases):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.get("/api/radio/airbases", headers=_auth(user))

    # THEN
    assert resp.status_code == 422


# --- named channels of the mission's radio plan


@pytest.fixture
def channels():
    """What radio_presets.mission_presets answers (None: the bot cannot say), and the servers asked."""
    magic = {
        "side": "blue",
        "kind": "support",
        "name": "Magic",
        "title": "Magic",
        "freq_mhz": 282.2,
        "modulation": "AM",
    }
    state = {"answer": {"theatre": "Caucasus", "seq": 7, "channels": [magic]}, "asked": []}

    async def fake(server_name: str):
        state["asked"].append(server_name)
        if isinstance(state["answer"], Exception):
            raise state["answer"]
        return state["answer"]

    with patch.object(radio_presets, "mission_presets", new=fake):
        yield state


async def test_presets_lists_the_channels_of_the_running_mission(
    client: AsyncClient, db_session: AsyncSession, channels
):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.get("/api/radio/presets", params={"server_name": PRIVATE_1}, headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json() == {
        "server_name": PRIVATE_1,
        "theatre": "Caucasus",
        "seq": 7,
        "channels": [
            {
                "side": "blue",
                "kind": "support",
                "name": "Magic",
                "title": "Magic",
                "freq_mhz": 282.2,
                "modulation": "AM",
            }
        ],
    }
    assert channels["asked"] == [PRIVATE_1]


async def test_presets_needs_the_listen_right(client: AsyncClient, db_session: AsyncSession, channels):
    # GIVEN a guest, a listener and a banned sender, on a private server
    member = await _radio_user(db_session, roles="ROLE_USER")
    listener = await _radio_user(db_session, roles="ROLE_USER,ROLE_RADIO_LISTEN")
    banned = await _radio_user(db_session)
    db_session.add(RadioBan(user_id=banned.id, reason="Spam", created_at=datetime.now(UTC), created_by_nickname="x"))
    await db_session.commit()

    # WHEN
    anonymous = await client.get("/api/radio/presets", params={"server_name": PRIVATE_1})
    without_role = await client.get("/api/radio/presets", params={"server_name": PRIVATE_1}, headers=_auth(member))
    listening = await client.get("/api/radio/presets", params={"server_name": PRIVATE_1}, headers=_auth(listener))
    while_banned = await client.get("/api/radio/presets", params={"server_name": PRIVATE_1}, headers=_auth(banned))

    # THEN
    assert anonymous.status_code == 401
    assert without_role.status_code == 403 and without_role.json()["detail"] == radio_api.NO_ACCESS
    # a ban takes sending away, not listening
    assert listening.status_code == 200
    assert while_banned.status_code == 200
    assert channels["asked"] == [PRIVATE_1, PRIVATE_1]


async def test_presets_without_channels_is_an_empty_list(client: AsyncClient, db_session: AsyncSession, channels):
    # GIVEN a mission that published nothing
    user = await _radio_user(db_session)
    channels["answer"] = {"theatre": None, "seq": None, "channels": []}

    # WHEN
    resp = await client.get("/api/radio/presets", params={"server_name": PRIVATE_1}, headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json() == {"server_name": PRIVATE_1, "theatre": None, "seq": None, "channels": []}


async def test_presets_unavailable_is_a_503(client: AsyncClient, db_session: AsyncSession, channels):
    # GIVEN
    user = await _radio_user(db_session)
    channels["answer"] = None

    # WHEN
    resp = await client.get("/api/radio/presets", params={"server_name": PRIVATE_1}, headers=_auth(user))

    # THEN
    assert resp.status_code == 503
    assert resp.json()["detail"] == radio_api.CHANNELS_DOWN


async def test_presets_of_a_server_the_bot_does_not_know_is_a_404(
    client: AsyncClient, db_session: AsyncSession, channels
):
    # GIVEN
    user = await _radio_user(db_session)
    channels["answer"] = dcsbot_service.UnknownServerError(PRIVATE_1)

    # WHEN
    resp = await client.get("/api/radio/presets", params={"server_name": PRIVATE_1}, headers=_auth(user))

    # THEN
    assert resp.status_code == 404
    assert resp.json()["detail"] == radio_api.BOT_UNKNOWN_SERVER


async def test_presets_needs_a_server_name(client: AsyncClient, db_session: AsyncSession, channels):
    # GIVEN
    user = await _radio_user(db_session)

    # WHEN
    resp = await client.get("/api/radio/presets", headers=_auth(user))

    # THEN
    assert resp.status_code == 422


# (status, roles) x private/public -> (listens, speaks): VMCT FEAT-CAMPAIGN-SITAC-ACCESS, decision 5
ACCESS_TABLE = [
    (User.STATUS_CADET, "ROLE_USER", PRIVATE_1, (True, True)),
    (User.STATUS_MEMBER, "ROLE_USER", PRIVATE_1, (True, True)),
    (User.STATUS_GUEST, "ROLE_USER", PRIVATE_1, (False, False)),
    (User.STATUS_GUEST, "ROLE_USER,ROLE_RADIO_LISTEN", PRIVATE_1, (True, False)),
    (User.STATUS_GUEST, "ROLE_USER,ROLE_RADIO", PRIVATE_1, (True, True)),
    (User.STATUS_CADET, "ROLE_USER", PUBLIC_1, (True, True)),
    (User.STATUS_MEMBER, "ROLE_USER", PUBLIC_1, (True, True)),
    (User.STATUS_GUEST, "ROLE_USER", PUBLIC_1, (True, True)),
    (User.STATUS_GUEST, "ROLE_USER,ROLE_RADIO_LISTEN", PUBLIC_1, (True, True)),
]


@pytest.mark.parametrize(("status", "roles", "server", "rights"), ACCESS_TABLE)
async def test_the_radio_follows_the_servers_rule(
    client: AsyncClient, db_session: AsyncSession, gateway, status, roles, server, rights
):
    # GIVEN
    user = await _radio_user(db_session, roles=roles, status=status)
    gateway["answer"] = (201, TICKET)

    # WHEN: open the live radio, then send a message
    live = await client.post("/api/radio/live", json={"server_name": server}, headers=_auth(user))
    gateway["answer"] = (202, {"id": "abc123", "queued": 1})
    send = await client.post("/api/radio/messages", json={**MESSAGE, "server_name": server}, headers=_auth(user))

    # THEN
    listens, speaks = rights
    assert live.status_code == (201 if listens else 403)
    if listens:
        assert live.json()["transmit"] is speaks
    assert send.status_code == (202 if speaks else 403)


@pytest.mark.parametrize("server", [PRIVATE_1, PUBLIC_1])
async def test_an_anonymous_visitor_neither_listens_nor_speaks(client: AsyncClient, gateway, server):
    # WHEN
    live = await client.post("/api/radio/live", json={"server_name": server})
    send = await client.post("/api/radio/messages", json={**MESSAGE, "server_name": server})
    servers = await client.get("/api/radio/servers")

    # THEN
    assert (live.status_code, send.status_code, servers.status_code) == (401, 401, 401)
    assert gateway["requests"] == []


async def test_a_ban_takes_a_members_voice_away_on_every_server(client: AsyncClient, db_session: AsyncSession, gateway):
    # GIVEN a banned member
    user = await _radio_user(db_session, roles="ROLE_USER", status=User.STATUS_MEMBER)
    db_session.add(RadioBan(user_id=user.id, reason="Spam", created_at=datetime.now(UTC), created_by_nickname="x"))
    await db_session.commit()

    # WHEN
    servers = await client.get("/api/radio/servers", headers=_auth(user))
    send = await client.post("/api/radio/messages", json={**MESSAGE, "server_name": PUBLIC_1}, headers=_auth(user))

    # THEN: listening stays, speaking goes
    assert [(s["name"], s["transmit"]) for s in servers.json()["servers"]] == [(PRIVATE_1, False), (PUBLIC_1, False)]
    assert send.status_code == 403


async def test_a_server_the_bot_does_not_say_is_public_is_private(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a bot too old to send the password
    async def old_bot():
        return [{k: v for k, v in s.items() if k != "password"} for s in BOT_SERVERS]

    guest = await _radio_user(db_session, roles="ROLE_USER")

    # WHEN
    with patch.object(dcsbot_service, "get_servers", new=old_bot):
        resp = await client.get("/api/radio/servers", headers=_auth(guest))

    # THEN: a guest gets nothing
    assert resp.json()["servers"] == []
    assert resp.json()["join"] == "join"


# The banner of the radio page (David, 2026-12-14): `join` for whoever a private server leaves out; nothing for a
# logged-in account when only public servers run. An anonymous visitor never reaches the list (401): the page itself
# shows them both ways in, sign up for the public servers and join the VEAF for the private ones.
@pytest.mark.parametrize("public_only", [False, True], ids=["private and public", "public only"])
@pytest.mark.parametrize(
    ("status", "left_out"),
    [(User.STATUS_GUEST, True), (User.STATUS_CADET, False), (User.STATUS_MEMBER, False)],
    ids=["logged-in non-member", "cadet", "member"],
)
async def test_the_join_banner_by_status_and_servers(
    client: AsyncClient, db_session: AsyncSession, public_only, status, left_out
):
    # GIVEN
    async def running():
        return [s for s in BOT_SERVERS if not (public_only and s.get("password", ""))]

    user = await _radio_user(db_session, roles="ROLE_USER", status=status)

    # WHEN
    with patch.object(dcsbot_service, "get_servers", new=running):
        resp = await client.get("/api/radio/servers", headers=_auth(user))

    # THEN
    assert resp.json()["join"] == ("join" if left_out and not public_only else None)


async def test_an_anonymous_visitor_gets_no_server_list(client: AsyncClient):
    # WHEN
    resp = await client.get("/api/radio/servers")

    # THEN: the page shows its own banners instead
    assert resp.status_code == 401

"""Integration tests for auth endpoints."""

import threading
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch
from urllib.parse import parse_qs, urlparse

import jwt
import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.auth.password import hash_password, verify_password
from app.config import settings
from app.models.user import User
from app.utils.cache import discord_oauth_states
from tests.factories import UserFactory


@pytest.mark.asyncio
async def test_register(client: AsyncClient):
    # WHEN
    with patch("app.services.email._get_fastmail") as mock_fm:
        mock_fm.return_value.send_message = AsyncMock()
        response = await client.post(
            "/api/auth/register",
            json={
                "email": "test@veaf.org",
                "password": "Password123!",
                "nickname": "TestPilot",
            },
        )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert "access_token" in data
    assert data["token_type"] == "bearer"


@pytest.mark.asyncio
async def test_reset_password_sends_email(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = UserFactory(email="reset@veaf.org", nickname="ResetUser")
    db_session.add(user)
    await db_session.flush()

    # WHEN
    with patch("app.services.email._get_fastmail") as mock_fm:
        mock_fm.return_value.send_message = AsyncMock()
        response = await client.post("/api/auth/reset-password", json={"email": "reset@veaf.org"})

    # THEN
    assert response.status_code == 200
    await db_session.refresh(user)
    assert user.password_request_token is not None


@pytest.mark.asyncio
async def test_login_wrong_password(client: AsyncClient):
    response = await client.post(
        "/api/auth/login",
        json={
            "email": "nonexistent@veaf.org",
            "password": "wrong",
        },
    )
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stored",
    ["$argon2id$v=19$m=65536,t=4,p=1$c2FsdHNhbHQ$aGFzaGhhc2g", ""],
    ids=["legacy-argon2", "empty"],
)
async def test_login_with_non_bcrypt_hash_rejected(client: AsyncClient, db_session: AsyncSession, stored: str):
    # GIVEN
    user = UserFactory.build(email="legacy@test.com", password=stored)
    db_session.add(user)
    await db_session.commit()

    # WHEN
    response = await client.post("/api/auth/login", json={"email": "legacy@test.com", "password": "whatever"})

    # THEN
    assert response.status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("password", "status", "detail"),
    [("right", 403, "Ce compte est désactivé."), ("wrong", 401, "E-mail ou mot de passe incorrect.")],
)
async def test_login_says_an_account_is_disabled_to_its_owner_only(
    client: AsyncClient, db_session: AsyncSession, password: str, status: int, detail: str
):
    # GIVEN
    db_session.add(UserFactory.build(email="off@test.com", password=hash_password("right"), disabled=True))
    await db_session.commit()

    # WHEN
    response = await client.post("/api/auth/login", json={"email": "off@test.com", "password": password})

    # THEN
    assert response.status_code == status
    assert response.json()["detail"] == detail


@pytest.mark.asyncio
async def test_health(client: AsyncClient):
    response = await client.get("/api/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert "version" in data


@pytest.mark.asyncio
async def test_api_info(client: AsyncClient):
    # WHEN
    response = await client.get("/api")

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["title"] == "VEAF Website API"
    assert "version" in data
    assert "description" in data


@pytest.mark.asyncio
async def test_api_info_without_esri_key(client: AsyncClient, monkeypatch: pytest.MonkeyPatch):
    # GIVEN no Esri key configured (local dev)
    monkeypatch.setattr(settings, "ESRI_API_KEY", SecretStr(""))

    # WHEN
    response = await client.get("/api")

    # THEN the Satellite base map falls back on the keyless tiles
    assert response.json()["esri_api_key"] is None


@pytest.mark.asyncio
async def test_api_info_gives_the_esri_key(client: AsyncClient, monkeypatch: pytest.MonkeyPatch):
    # GIVEN the server's Esri key
    monkeypatch.setattr(settings, "ESRI_API_KEY", SecretStr("esri-test-key"))

    # WHEN
    response = await client.get("/api")

    # THEN the browser gets it, without logging in
    assert response.json()["esri_api_key"] == "esri-test-key"


# --- Discord OAuth2 Tests ---

DISCORD_USER_RESPONSE = {
    "id": "123456789012345678",
    "username": "testpilot",
    "global_name": "Test Pilot",
    "email": "discord@veaf.org",
    "verified": True,
}


def _mock_httpx_post(token_status=200):
    """Create a mock for httpx token exchange (json() is sync in httpx)."""
    mock_resp = MagicMock()
    mock_resp.status_code = token_status
    mock_resp.json.return_value = {"access_token": "discord_token_123", "token_type": "Bearer"}
    return mock_resp


def _mock_httpx_get(user_data=None, user_status=200):
    """Create a mock for httpx user info fetch (json() is sync in httpx)."""
    mock_resp = MagicMock()
    mock_resp.status_code = user_status
    mock_resp.json.return_value = user_data or DISCORD_USER_RESPONSE
    return mock_resp


@pytest.mark.asyncio
async def test_discord_authorize_returns_url(client: AsyncClient):
    # GIVEN
    original = settings.DISCORD_CLIENT_ID
    settings.DISCORD_CLIENT_ID = "test-client-id"

    # WHEN
    response = await client.get("/api/auth/discord/authorize")

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert "authorization_url" in data
    assert "discord.com/oauth2/authorize" in data["authorization_url"]
    assert "client_id=test-client-id" in data["authorization_url"]
    assert "scope=identify+email" in data["authorization_url"]

    settings.DISCORD_CLIENT_ID = original


@pytest.mark.asyncio
async def test_discord_authorize_disabled_without_config(client: AsyncClient):
    # GIVEN
    original = settings.DISCORD_CLIENT_ID
    settings.DISCORD_CLIENT_ID = ""

    # WHEN
    response = await client.get("/api/auth/discord/authorize")

    # THEN
    assert response.status_code == 501

    settings.DISCORD_CLIENT_ID = original


@pytest.mark.asyncio
async def test_discord_callback_invalid_state(client: AsyncClient):
    # WHEN
    response = await client.post(
        "/api/auth/discord/callback",
        json={
            "code": "some_code",
            "state": "invalid_state",
        },
    )

    # THEN
    assert response.status_code == 400
    assert response.json()["detail"] == "Cette connexion a expiré : reconnectez-vous avec Discord."


@pytest.mark.asyncio
async def test_discord_callback_asks_before_creating_an_account(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    state = "test-state-new-user"
    discord_oauth_states[state] = {"intent": "login", "browser": "my-browser"}
    client.cookies.set("discord_browser", "my-browser")

    original_id = settings.DISCORD_CLIENT_ID
    original_secret = settings.DISCORD_CLIENT_SECRET
    settings.DISCORD_CLIENT_ID = "test-client-id"
    settings.DISCORD_CLIENT_SECRET = SecretStr("test-secret")

    mock_client = AsyncMock()
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)
    mock_client.post = AsyncMock(return_value=_mock_httpx_post())
    mock_client.get = AsyncMock(return_value=_mock_httpx_get())

    # WHEN
    with patch("app.api.auth.httpx.AsyncClient", return_value=mock_client):
        response = await client.post(
            "/api/auth/discord/callback",
            json={
                "code": "auth_code_123",
                "state": state,
            },
        )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["signup_token"]
    assert data["access_token"] is None
    assert data["created"] is False
    assert "refresh_token" not in response.cookies
    assert (await db_session.execute(select(User))).first() is None

    # Verify state was consumed
    assert state not in discord_oauth_states

    settings.DISCORD_CLIENT_ID = original_id
    settings.DISCORD_CLIENT_SECRET = original_secret


@pytest.mark.asyncio
async def test_discord_callback_links_existing_user_by_email(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = UserFactory(email="discord@veaf.org", nickname="ExistingPilot")
    db_session.add(user)
    await db_session.flush()

    state = "test-state-link"
    discord_oauth_states[state] = {"intent": "login", "browser": "my-browser"}
    client.cookies.set("discord_browser", "my-browser")

    original_id = settings.DISCORD_CLIENT_ID
    original_secret = settings.DISCORD_CLIENT_SECRET
    settings.DISCORD_CLIENT_ID = "test-client-id"
    settings.DISCORD_CLIENT_SECRET = SecretStr("test-secret")

    mock_client = AsyncMock()
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)
    mock_client.post = AsyncMock(return_value=_mock_httpx_post())
    mock_client.get = AsyncMock(return_value=_mock_httpx_get())

    # WHEN
    with patch("app.api.auth.httpx.AsyncClient", return_value=mock_client):
        response = await client.post(
            "/api/auth/discord/callback",
            json={
                "code": "auth_code_123",
                "state": state,
            },
        )

    # THEN
    assert response.status_code == 200
    await db_session.refresh(user)
    assert user.discord_id == "123456789012345678"
    assert user.discord == "Test Pilot"

    settings.DISCORD_CLIENT_ID = original_id
    settings.DISCORD_CLIENT_SECRET = original_secret


@pytest.mark.asyncio
async def test_discord_callback_logs_in_existing_linked_user(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = UserFactory(email="linked@veaf.org", nickname="LinkedPilot", discord_id="123456789012345678")
    db_session.add(user)
    await db_session.flush()

    state = "test-state-existing"
    discord_oauth_states[state] = {"intent": "login", "browser": "my-browser"}
    client.cookies.set("discord_browser", "my-browser")

    original_id = settings.DISCORD_CLIENT_ID
    original_secret = settings.DISCORD_CLIENT_SECRET
    settings.DISCORD_CLIENT_ID = "test-client-id"
    settings.DISCORD_CLIENT_SECRET = SecretStr("test-secret")

    mock_client = AsyncMock()
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)
    mock_client.post = AsyncMock(return_value=_mock_httpx_post())
    mock_client.get = AsyncMock(return_value=_mock_httpx_get())

    # WHEN
    with patch("app.api.auth.httpx.AsyncClient", return_value=mock_client):
        response = await client.post(
            "/api/auth/discord/callback",
            json={
                "code": "auth_code_123",
                "state": state,
            },
        )

    # THEN
    assert response.status_code == 200
    assert "access_token" in response.json()

    settings.DISCORD_CLIENT_ID = original_id
    settings.DISCORD_CLIENT_SECRET = original_secret


@pytest.mark.asyncio
async def test_discord_callback_rejects_unverified_email(client: AsyncClient):
    # GIVEN
    state = "test-state-unverified"
    discord_oauth_states[state] = {"intent": "login", "browser": "my-browser"}
    client.cookies.set("discord_browser", "my-browser")

    original_id = settings.DISCORD_CLIENT_ID
    original_secret = settings.DISCORD_CLIENT_SECRET
    settings.DISCORD_CLIENT_ID = "test-client-id"
    settings.DISCORD_CLIENT_SECRET = SecretStr("test-secret")

    unverified_user = {**DISCORD_USER_RESPONSE, "verified": False}

    mock_client = AsyncMock()
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)
    mock_client.post = AsyncMock(return_value=_mock_httpx_post())
    mock_client.get = AsyncMock(return_value=_mock_httpx_get(user_data=unverified_user))

    # WHEN
    with patch("app.api.auth.httpx.AsyncClient", return_value=mock_client):
        response = await client.post(
            "/api/auth/discord/callback",
            json={
                "code": "auth_code_123",
                "state": state,
            },
        )

    # THEN
    assert response.status_code == 400
    assert "vérifié" in response.json()["detail"]

    settings.DISCORD_CLIENT_ID = original_id
    settings.DISCORD_CLIENT_SECRET = original_secret


@pytest.mark.asyncio
async def test_login_rejects_user_without_password(client: AsyncClient, db_session: AsyncSession):
    # GIVEN - user created via Discord SSO (no password)
    user = UserFactory(email="discord_only@veaf.org", nickname="DiscordOnly", password=None, discord_id="999888777")
    db_session.add(user)
    await db_session.flush()

    # WHEN
    response = await client.post(
        "/api/auth/login",
        json={
            "email": "discord_only@veaf.org",
            "password": "any_password",
        },
    )

    # THEN
    assert response.status_code == 401


async def _login(client: AsyncClient, email: str, password: str):
    return await client.post("/api/auth/login", json={"email": email, "password": password})


async def _refresh(client: AsyncClient, refresh_token: str):
    client.cookies.clear()
    return await client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={refresh_token}"})


@pytest.mark.asyncio
async def test_discord_login_by_email_drops_earlier_credentials(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN an account registered on the site, with an open session and a pending reset link
    registered = await client.post(
        "/api/auth/register",
        json={"email": "discord@veaf.org", "password": "first-password", "nickname": "Registered"},
    )
    old_access = registered.json()["access_token"]
    old_refresh = registered.cookies["refresh_token"]
    user = (await db_session.execute(select(User).where(User.email == "discord@veaf.org"))).scalar_one()
    user.password_request_token = "pending-token"
    user.password_request_expired_at = datetime.now(UTC) + timedelta(hours=1)
    await db_session.commit()
    assert (await _refresh(client, old_refresh)).status_code == 200

    # WHEN the owner of the email logs in with Discord
    state = "test-state-drop"
    discord_oauth_states[state] = {"intent": "login", "browser": "my-browser"}
    client.cookies.set("discord_browser", "my-browser")
    response = await _post_callback(client, state)

    # THEN the Discord session works, and nothing set before it does
    assert response.status_code == 200
    assert response.json()["password_removed"] is True
    new_refresh = response.cookies["refresh_token"]
    new_headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    assert (await client.get("/api/users/me", headers=new_headers)).status_code == 200
    assert (await _refresh(client, new_refresh)).status_code == 200

    assert (await _login(client, "discord@veaf.org", "first-password")).status_code == 401
    assert (await _refresh(client, old_refresh)).status_code == 401
    old_headers = {"Authorization": f"Bearer {old_access}"}
    assert (await client.get("/api/users/me", headers=old_headers)).status_code == 401
    await db_session.refresh(user)
    assert user.password_request_token is None
    assert user.password_request_expired_at is None


@pytest.mark.asyncio
async def test_discord_login_on_linked_account_keeps_password_and_sessions(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN an account already linked to this Discord, with a password
    user = UserFactory(
        email="linked@veaf.org", nickname="Linked", discord_id="123456789012345678", password=hash_password("kept")
    )
    db_session.add(user)
    await db_session.commit()
    old_refresh = (await _login(client, "linked@veaf.org", "kept")).cookies["refresh_token"]

    # WHEN
    state = "test-state-keep"
    discord_oauth_states[state] = {"intent": "login", "browser": "my-browser"}
    client.cookies.set("discord_browser", "my-browser")
    response = await _post_callback(client, state)

    # THEN
    assert response.json()["password_removed"] is False
    assert (await _login(client, "linked@veaf.org", "kept")).status_code == 200
    assert (await _refresh(client, old_refresh)).status_code == 200


@pytest.mark.asyncio
async def test_password_reset_ends_open_sessions(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = UserFactory(
        email="reset@veaf.org", nickname="Reset", password=hash_password("old"), password_request_token="reset-token"
    )
    db_session.add(user)
    await db_session.commit()
    old_refresh = (await _login(client, "reset@veaf.org", "old")).cookies["refresh_token"]

    # WHEN
    response = await client.post(
        "/api/auth/reset-password/confirm", json={"token": "reset-token", "password": "new-password"}
    )

    # THEN
    assert response.status_code == 200
    assert (await _refresh(client, old_refresh)).status_code == 401
    assert (await _login(client, "reset@veaf.org", "new-password")).status_code == 200


@pytest.mark.asyncio
async def test_token_issued_before_versions_still_works(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a refresh token without the "ver" claim, as issued before this claim existed
    user = UserFactory(email="old-token@veaf.org", nickname="OldToken")
    db_session.add(user)
    await db_session.commit()
    token = jwt.encode(
        {"sub": str(user.id), "exp": datetime.now(UTC) + timedelta(days=1), "type": "refresh"},
        settings.JWT_SECRET.get_secret_value(),
        algorithm=settings.JWT_ALGORITHM,
    )

    # WHEN
    response = await _refresh(client, token)

    # THEN
    assert response.status_code == 200


# --- Discord account linking (profile button) ---


@pytest.fixture
def discord_configured():
    original_id = settings.DISCORD_CLIENT_ID
    original_secret = settings.DISCORD_CLIENT_SECRET
    settings.DISCORD_CLIENT_ID = "test-client-id"
    settings.DISCORD_CLIENT_SECRET = SecretStr("test-secret")
    yield
    settings.DISCORD_CLIENT_ID = original_id
    settings.DISCORD_CLIENT_SECRET = original_secret


def _discord_http_mock(user_data=None):
    mock_client = AsyncMock()
    mock_client.__aenter__ = AsyncMock(return_value=mock_client)
    mock_client.__aexit__ = AsyncMock(return_value=False)
    mock_client.post = AsyncMock(return_value=_mock_httpx_post())
    mock_client.get = AsyncMock(return_value=_mock_httpx_get(user_data=user_data))
    return mock_client


def _bearer(user: User) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _post_callback(client: AsyncClient, state: str, headers: dict | None = None, user_data=None):
    with patch("app.api.auth.httpx.AsyncClient", return_value=_discord_http_mock(user_data)):
        return await client.post(
            "/api/auth/discord/callback", json={"code": "auth_code_123", "state": state}, headers=headers or {}
        )


async def _start_signup(client: AsyncClient) -> str:
    """A Discord login no account matches: the token the frontend answers with."""
    discord_oauth_states["test-state-signup"] = {"intent": "login", "browser": "my-browser"}
    client.cookies.set("discord_browser", "my-browser")
    response = await _post_callback(client, "test-state-signup")
    assert response.status_code == 200
    return response.json()["signup_token"]


@pytest.mark.asyncio
@pytest.mark.parametrize("cookie", [None, "another-browser"])
async def test_discord_login_finishes_only_where_it_started(client: AsyncClient, discord_configured, cookie):
    # GIVEN a login started in another browser, its callback link sent here
    discord_oauth_states["their-state"] = {"intent": "login", "browser": "my-browser"}
    if cookie:
        client.cookies.set("discord_browser", cookie)

    # WHEN
    response = await _post_callback(client, "their-state")

    # THEN
    assert response.status_code == 400
    assert "their-state" in discord_oauth_states


@pytest.mark.asyncio
async def test_discord_authorize_identifies_the_browser_once(client: AsyncClient, discord_configured):
    # WHEN a login is started in two tabs
    first = await client.get("/api/auth/discord/authorize")
    browser = first.headers["set-cookie"].split("discord_browser=")[1].split(";")[0]
    client.cookies.set("discord_browser", browser)
    second = await client.get("/api/auth/discord/authorize")

    # THEN both belong to this browser
    assert "HttpOnly" in first.headers["set-cookie"]
    for response in (first, second):
        state = parse_qs(urlparse(response.json()["authorization_url"]).query)["state"][0]
        assert discord_oauth_states[state]["browser"] == browser


@pytest.mark.asyncio
async def test_discord_signup_link_stops_after_five_wrong_passwords(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN
    db_session.add(UserFactory.build(email="old@veaf.org", password=hash_password("secret123")))
    await db_session.commit()
    token = await _start_signup(client)
    body = {"signup_token": token, "email": "old@veaf.org"}

    # WHEN
    wrong = [
        (await client.post("/api/auth/discord/signup/link", json={**body, "password": "wrong"})).status_code
        for _ in range(5)
    ]
    right = await client.post("/api/auth/discord/signup/link", json={**body, "password": "secret123"})

    # THEN
    assert wrong == [400, 400, 400, 400, 410]
    assert right.status_code == 410


@pytest.mark.asyncio
async def test_discord_signup_creates_the_account(client: AsyncClient, db_session: AsyncSession, discord_configured):
    # GIVEN
    token = await _start_signup(client)

    # WHEN
    response = await client.post("/api/auth/discord/signup", json={"signup_token": token})

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["created"] is True
    assert data["access_token"]
    assert "refresh_token" in response.cookies
    user = (await db_session.execute(select(User))).scalar_one()
    assert user.discord_id == "123456789012345678"
    assert user.email == "discord@veaf.org"
    assert user.password is None

    # the token serves once
    again = await client.post("/api/auth/discord/signup", json={"signup_token": token})
    assert again.status_code == 410


@pytest.mark.asyncio
async def test_discord_signup_links_an_existing_account(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN a member whose site email is not the Discord one
    user = UserFactory.build(email="old@veaf.org", password=hash_password("secret123"), status=User.STATUS_MEMBER)
    db_session.add(user)
    await db_session.commit()
    token = await _start_signup(client)

    # WHEN a mistyped password, then the right one
    body = {"signup_token": token, "email": "old@veaf.org"}
    wrong = await client.post("/api/auth/discord/signup/link", json={**body, "password": "wrong"})
    right = await client.post("/api/auth/discord/signup/link", json={**body, "password": "secret123"})

    # THEN the first one leaves the token usable and links nothing
    assert wrong.status_code == 400
    assert right.status_code == 200
    data = right.json()
    assert data["access_token"]
    assert data["created"] is False
    linked = (await db_session.execute(select(User))).scalar_one()
    await db_session.refresh(linked)
    assert linked.discord_id == "123456789012345678"
    assert linked.email == "old@veaf.org"
    assert verify_password("secret123", linked.password)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("account", "expected"),
    [
        ({"disabled": True}, 400),
        ({"password": None}, 400),
        ({"discord_id": "999999999999999999"}, 409),
    ],
)
async def test_discord_signup_link_refused(
    client: AsyncClient, db_session: AsyncSession, discord_configured, account, expected
):
    # GIVEN
    user = UserFactory.build(**{"email": "old@veaf.org", "password": hash_password("secret123"), **account})
    db_session.add(user)
    await db_session.commit()
    token = await _start_signup(client)

    # WHEN
    response = await client.post(
        "/api/auth/discord/signup/link",
        json={"signup_token": token, "email": "old@veaf.org", "password": "secret123"},
    )

    # THEN
    assert response.status_code == expected
    await db_session.refresh(user)
    assert user.discord_id == account.get("discord_id")


@pytest.mark.asyncio
async def test_discord_signup_unknown_token(client: AsyncClient):
    # WHEN
    create = await client.post("/api/auth/discord/signup", json={"signup_token": "nope"})
    link = await client.post(
        "/api/auth/discord/signup/link", json={"signup_token": "nope", "email": "a@veaf.org", "password": "x"}
    )

    # THEN
    assert create.status_code == 410
    assert link.status_code == 410


@pytest.mark.asyncio
async def test_discord_callback_existing_account_not_flagged_new(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN
    user = UserFactory(email="other@veaf.org", nickname="Known", discord_id="123456789012345678")
    db_session.add(user)
    await db_session.flush()
    state = "test-state-not-created"
    discord_oauth_states[state] = {"intent": "login", "browser": "my-browser"}
    client.cookies.set("discord_browser", "my-browser")

    # WHEN
    response = await _post_callback(client, state)

    # THEN
    assert response.status_code == 200
    assert response.json()["created"] is False


@pytest.mark.asyncio
async def test_discord_link_authorize_requires_login(client: AsyncClient, discord_configured):
    # WHEN
    response = await client.get("/api/auth/discord/link/authorize")

    # THEN
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_discord_link_authorize_keeps_user_server_side(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN
    user = UserFactory(email="pilot@veaf.org", nickname="Pilot", discord_id=None)
    db_session.add(user)
    await db_session.flush()

    # WHEN
    response = await client.get("/api/auth/discord/link/authorize", headers=_bearer(user))

    # THEN - the browser only sees an opaque state; intent and user stay in the server cache
    assert response.status_code == 200
    query = parse_qs(urlparse(response.json()["authorization_url"]).query)
    assert query["scope"] == ["identify"]
    state = query["state"][0]
    assert discord_oauth_states[state] == {"intent": "link", "user_id": user.id}


@pytest.mark.asyncio
async def test_discord_link_authorize_refused_when_already_linked(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN
    user = UserFactory(email="pilot@veaf.org", nickname="Pilot", discord_id="555")
    db_session.add(user)
    await db_session.flush()

    # WHEN
    response = await client.get("/api/auth/discord/link/authorize", headers=_bearer(user))

    # THEN
    assert response.status_code == 409


@pytest.mark.asyncio
async def test_discord_link_sets_discord_on_current_user(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN - site email differs from the Discord email: the login flow would have made a duplicate
    user = UserFactory(email="site@veaf.org", nickname="SitePilot", discord_id=None, discord=None)
    db_session.add(user)
    await db_session.flush()
    state = "test-state-link-ok"
    discord_oauth_states[state] = {"intent": "link", "user_id": user.id}
    users_before = await db_session.scalar(select(func.count()).select_from(User))

    # WHEN
    response = await _post_callback(client, state, headers=_bearer(user))

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["intent"] == "link"
    assert data["access_token"] is None
    assert data["discord"] == "Test Pilot"
    await db_session.refresh(user)
    assert user.discord_id == "123456789012345678"
    assert user.discord == "Test Pilot"
    assert user.email == "site@veaf.org"
    assert await db_session.scalar(select(func.count()).select_from(User)) == users_before
    assert state not in discord_oauth_states

    me = await client.get("/api/users/me", headers=_bearer(user))
    assert me.json()["discord_linked"] is True


@pytest.mark.asyncio
async def test_discord_link_does_not_need_discord_email(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN - the link flow only asks for the "identify" scope: no email comes back
    user = UserFactory(email="site@veaf.org", nickname="SitePilot", discord_id=None)
    db_session.add(user)
    await db_session.flush()
    state = "test-state-link-noemail"
    discord_oauth_states[state] = {"intent": "link", "user_id": user.id}
    no_email = {"id": "123456789012345678", "username": "testpilot", "global_name": None}

    # WHEN
    response = await _post_callback(client, state, headers=_bearer(user), user_data=no_email)

    # THEN
    assert response.status_code == 200
    await db_session.refresh(user)
    assert user.discord_id == "123456789012345678"
    assert user.discord == "testpilot"


@pytest.mark.asyncio
async def test_discord_link_refused_when_discord_on_another_account(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN
    owner = UserFactory(email="owner@veaf.org", nickname="Owner", discord_id="123456789012345678", discord="Old")
    user = UserFactory(email="site@veaf.org", nickname="SitePilot", discord_id=None, discord=None)
    db_session.add_all([owner, user])
    await db_session.flush()
    state = "test-state-link-taken"
    discord_oauth_states[state] = {"intent": "link", "user_id": user.id}

    # WHEN
    response = await _post_callback(client, state, headers=_bearer(user))

    # THEN - refused, nothing moved
    assert response.status_code == 409
    assert "admin" in response.json()["detail"]
    await db_session.refresh(owner)
    await db_session.refresh(user)
    assert owner.discord_id == "123456789012345678"
    assert owner.discord == "Old"
    assert user.discord_id is None


@pytest.mark.asyncio
async def test_discord_link_refused_when_not_logged_in(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN
    user = UserFactory(email="site@veaf.org", nickname="SitePilot", discord_id=None)
    db_session.add(user)
    await db_session.flush()
    state = "test-state-link-anon"
    discord_oauth_states[state] = {"intent": "link", "user_id": user.id}

    # WHEN
    response = await _post_callback(client, state)

    # THEN - refused, state kept so the frontend can replay the call once logged in again
    assert response.status_code == 401
    await db_session.refresh(user)
    assert user.discord_id is None
    assert state in discord_oauth_states


@pytest.mark.asyncio
async def test_discord_link_replayed_after_token_refresh(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN - the access token expired during the Discord round trip: first call is anonymous
    user = UserFactory(email="site@veaf.org", nickname="SitePilot", discord_id=None)
    db_session.add(user)
    await db_session.flush()
    state = "test-state-link-replay"
    discord_oauth_states[state] = {"intent": "link", "user_id": user.id}
    first = await _post_callback(client, state)

    # WHEN - the frontend refreshes its token and replays the same call
    response = await _post_callback(client, state, headers=_bearer(user))

    # THEN
    assert first.status_code == 401
    assert response.status_code == 200
    await db_session.refresh(user)
    assert user.discord_id == "123456789012345678"
    assert state not in discord_oauth_states


@pytest.mark.asyncio
async def test_discord_link_refused_for_another_logged_in_user(
    client: AsyncClient, db_session: AsyncSession, discord_configured
):
    # GIVEN - a link started by "starter", completed in the browser of "victim"
    starter = UserFactory(email="starter@veaf.org", nickname="Starter", discord_id=None)
    victim = UserFactory(email="victim@veaf.org", nickname="Victim", discord_id=None)
    db_session.add_all([starter, victim])
    await db_session.flush()
    state = "test-state-link-other"
    discord_oauth_states[state] = {"intent": "link", "user_id": starter.id}

    # WHEN
    response = await _post_callback(client, state, headers=_bearer(victim))

    # THEN
    assert response.status_code == 401
    await db_session.refresh(starter)
    await db_session.refresh(victim)
    assert starter.discord_id is None
    assert victim.discord_id is None


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        {"password": "short"},
        {"password": "x" * 257},
        {"nickname": ""},
        {"nickname": "   "},
        {"nickname": "x" * 51},
        {"nickname": "two\nlines"},
        {"email": "a" * 60 + "@" + "b" * 60 + "." + "c" * 60 + ".org"},
    ],
)
async def test_register_refuses_what_the_account_cannot_hold(client: AsyncClient, change: dict):
    # WHEN
    response = await client.post(
        "/api/auth/register",
        json={"email": "new@veaf.org", "password": "Password123!", "nickname": "NewPilot", **change},
    )

    # THEN
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_register_with_the_email_of_one_account_and_the_nickname_of_another(
    client: AsyncClient, db_session: AsyncSession
):
    # GIVEN
    db_session.add_all([UserFactory.build(email="one@veaf.org"), UserFactory.build(nickname="Two")])
    await db_session.commit()

    # WHEN
    response = await client.post(
        "/api/auth/register", json={"email": "one@veaf.org", "password": "Password123!", "nickname": "Two"}
    )

    # THEN
    assert response.status_code == 409


@pytest.mark.asyncio
async def test_reset_password_refuses_a_short_password(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    user = UserFactory.build(
        password_request_token="reset-token", password_request_expired_at=datetime.now(UTC) + timedelta(hours=1)
    )
    db_session.add(user)
    await db_session.commit()

    # WHEN
    response = await client.post(
        "/api/auth/reset-password/confirm", json={"token": "reset-token", "password": "seven77"}
    )

    # THEN the token may still be used with a longer one
    assert response.status_code == 422
    await db_session.refresh(user)
    assert user.password_request_token == "reset-token"


@pytest.mark.asyncio
@pytest.mark.parametrize("account", [None, {"password": None}])
async def test_login_checks_a_password_even_without_one_to_match(
    client: AsyncClient, db_session: AsyncSession, account: dict | None
):
    """The delay of the answer does not say whether the email has an account."""
    # GIVEN
    if account is not None:
        db_session.add(UserFactory.build(email="who@veaf.org", **account))
        await db_session.commit()

    # WHEN
    with patch("app.auth.password.verify_password", wraps=verify_password) as check:
        response = await _login(client, "who@veaf.org", "no account")

    # THEN the password of the stand-in hash itself opens nothing
    assert response.status_code == 401
    assert check.call_count == 1


@pytest.mark.asyncio
async def test_login_checks_the_password_out_of_the_event_loop(client: AsyncClient, db_session: AsyncSession):
    """bcrypt is slow on purpose: it must not hold the other requests."""
    # GIVEN
    db_session.add(UserFactory.build(email="loop@veaf.org"))
    await db_session.commit()
    threads = []

    def check(plain: str, hashed: str) -> bool:
        threads.append(threading.current_thread())
        return verify_password(plain, hashed)

    # WHEN
    with patch("app.auth.password.verify_password", side_effect=check):
        response = await _login(client, "loop@veaf.org", "password123")

    # THEN
    assert response.status_code == 200
    assert threads and threads[0] is not threading.main_thread()

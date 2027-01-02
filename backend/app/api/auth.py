import secrets
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, Cookie, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user, get_optional_user
from app.auth.jwt import create_access_token, create_refresh_token, decode_token, is_token_current
from app.auth.password import check_password, hash_password_async
from app.config import settings
from app.database import get_db
from app.models.user import User
from app.schemas.auth import (
    DiscordAuthUrlResponse,
    DiscordCallbackRequest,
    DiscordCallbackResponse,
    DiscordSignupLinkRequest,
    DiscordSignupRequest,
    LoginRequest,
    RegisterRequest,
    ResetPasswordConfirm,
    ResetPasswordRequest,
    TokenResponse,
)
from app.services.discord_role_sync import sync_user_roles
from app.services.email import send_password_reset_email, send_welcome_email
from app.utils.cache import discord_oauth_states, discord_signups

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/login", response_model=TokenResponse)
async def login(data: LoginRequest, response: Response, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(User).where(User.email == data.email))
    user = result.scalar_one_or_none()

    if not await check_password(data.password, user.password if user else None):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="E-mail ou mot de passe incorrect.")

    # Said only to who knows the password: the token of a disabled account is refused everywhere
    if user.disabled:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Ce compte est désactivé.")

    if await sync_user_roles(db, user):
        await db.commit()
    access_token = create_access_token(user.id, user.get_roles_list(), user.token_version)
    refresh_token = create_refresh_token(user.id, user.token_version)

    response.set_cookie(
        key="refresh_token",
        value=refresh_token,
        httponly=True,
        secure=True,
        samesite="strict",
        max_age=7 * 24 * 60 * 60,
    )

    return TokenResponse(access_token=access_token)


@router.post("/register", response_model=TokenResponse)
async def register(
    data: RegisterRequest, response: Response, background_tasks: BackgroundTasks, db: AsyncSession = Depends(get_db)
):
    # Check uniqueness
    existing = await db.execute(select(User).where((User.email == data.email) | (User.nickname == data.nickname)))
    # The email of one account and the nickname of another make two rows
    if existing.scalars().first():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Cet e-mail ou ce pseudo est déjà utilisé.")

    user = User(
        email=data.email,
        password=await hash_password_async(data.password),
        nickname=data.nickname,
        roles="ROLE_USER",
        sim_dcs=True,
        status=User.STATUS_UNKNOWN,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    background_tasks.add_task(send_welcome_email, user.email, user.nickname)

    access_token = create_access_token(user.id, user.get_roles_list(), user.token_version)
    refresh_token = create_refresh_token(user.id, user.token_version)

    response.set_cookie(
        key="refresh_token",
        value=refresh_token,
        httponly=True,
        secure=True,
        samesite="strict",
        max_age=7 * 24 * 60 * 60,
    )

    return TokenResponse(access_token=access_token)


@router.post("/refresh", response_model=TokenResponse)
async def refresh(
    response: Response, refresh_token: str | None = Cookie(default=None), db: AsyncSession = Depends(get_db)
):
    if not refresh_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="No refresh token")

    payload = decode_token(refresh_token)
    if payload is None or payload.get("type") != "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")

    user_id = int(payload["sub"])
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Utilisateur introuvable.")
    if not is_token_current(payload, user.token_version):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session revoked")

    new_access = create_access_token(user.id, user.get_roles_list(), user.token_version)
    new_refresh = create_refresh_token(user.id, user.token_version)

    response.set_cookie(
        key="refresh_token",
        value=new_refresh,
        httponly=True,
        secure=True,
        samesite="strict",
        max_age=7 * 24 * 60 * 60,
    )

    return TokenResponse(access_token=new_access)


@router.post("/logout")
async def logout(response: Response):
    response.delete_cookie("refresh_token")
    return {"detail": "Logged out"}


@router.post("/reset-password")
async def reset_password(
    data: ResetPasswordRequest, background_tasks: BackgroundTasks, db: AsyncSession = Depends(get_db)
):
    result = await db.execute(select(User).where(User.email == data.email))
    user = result.scalar_one_or_none()

    if user is None:
        # Don't reveal if email exists
        return {"detail": "If this email exists, a reset link has been sent."}

    token = str(uuid.uuid4())
    user.password_request_token = token
    user.password_request_expired_at = datetime.now(UTC) + timedelta(hours=24)
    await db.commit()

    background_tasks.add_task(send_password_reset_email, user.email, user.nickname or user.email, token)
    return {"detail": "If this email exists, a reset link has been sent."}


@router.post("/reset-password/confirm")
async def reset_password_confirm(data: ResetPasswordConfirm, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(User).where(User.password_request_token == data.token))
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Ce lien n'est plus valable : demandez-en un nouveau."
        )

    if user.password_request_expired_at and user.password_request_expired_at < datetime.now(UTC):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Ce lien n'est plus valable : demandez-en un nouveau."
        )

    user.password = await hash_password_async(data.password)
    user.password_request_token = None
    user.password_request_expired_at = None
    user.revoke_sessions()
    user.updated_at = datetime.now(UTC)
    await db.commit()

    return {"detail": "Password updated"}


# --- Discord OAuth2 ---

DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize"
DISCORD_TOKEN_URL = "https://discord.com/api/oauth2/token"
DISCORD_USER_URL = "https://discord.com/api/users/@me"


DISCORD_LINK_TAKEN_DETAIL = (
    "Ce compte Discord est déjà lié à un autre compte du site. Contactez un admin VEAF pour regrouper vos comptes."
)
DISCORD_ALREADY_LINKED_DETAIL = (
    "Votre compte est déjà lié à un autre compte Discord. Contactez un admin VEAF pour le changer."
)


# A random id of the browser that starts a login, kept with its state: a callback link sent to someone else is refused.
# Otherwise they could be led to link the sender's Discord to their own account. One id for all the tabs.
DISCORD_BROWSER_COOKIE = "discord_browser"
# Wrong passwords before the Discord login must be started again
SIGNUP_LINK_MAX_FAILURES = 5


def _discord_authorization_url(state_payload: dict, scope: str) -> str:
    """Store an opaque state server-side and build the Discord authorize URL.

    The browser only ever sees the random state: the intent and the user id it carries stay in the
    server cache, so they cannot be altered on the way back.
    """
    state = secrets.token_urlsafe(32)
    discord_oauth_states[state] = state_payload

    params = urlencode(
        {
            "client_id": settings.DISCORD_CLIENT_ID,
            "redirect_uri": settings.DISCORD_REDIRECT_URI,
            "response_type": "code",
            "scope": scope,
            "state": state,
        }
    )
    return f"{DISCORD_AUTHORIZE_URL}?{params}"


@router.get("/discord/authorize", response_model=DiscordAuthUrlResponse)
async def discord_authorize(
    response: Response, browser: str | None = Cookie(default=None, alias=DISCORD_BROWSER_COOKIE)
):
    if not settings.DISCORD_CLIENT_ID:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="La connexion avec Discord n'est pas configurée sur ce site.",
        )

    browser = browser or secrets.token_urlsafe(32)
    url = _discord_authorization_url({"intent": "login", "browser": browser}, "identify email")
    response.set_cookie(
        key=DISCORD_BROWSER_COOKIE,
        value=browser,
        httponly=True,
        secure=True,
        samesite="lax",
        max_age=int(discord_oauth_states.ttl),
        path="/api/auth/discord",
    )
    return DiscordAuthUrlResponse(authorization_url=url)


@router.get("/discord/link/authorize", response_model=DiscordAuthUrlResponse)
async def discord_link_authorize(user: User = Depends(get_current_user)):
    """Start linking a Discord account to the logged-in user (profile button)."""
    if not settings.DISCORD_CLIENT_ID:
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="La connexion avec Discord n'est pas configurée sur ce site.",
        )
    if user.discord_id is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DISCORD_ALREADY_LINKED_DETAIL)

    url = _discord_authorization_url({"intent": "link", "user_id": user.id}, "identify")
    return DiscordAuthUrlResponse(authorization_url=url)


@router.post("/discord/callback", response_model=DiscordCallbackResponse)
async def discord_callback(
    data: DiscordCallbackRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_optional_user),
    browser: str | None = Cookie(default=None, alias=DISCORD_BROWSER_COOKIE),
):
    # Validate state (CSRF protection) — check first to reject forged requests early.
    state_payload = discord_oauth_states.get(data.state)
    if state_payload is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Cette connexion a expiré : reconnectez-vous avec Discord."
        )
    intent = state_payload["intent"]

    if intent == "link":
        # The link must be completed by the very user who started it: otherwise someone could send
        # their own link URL to another member and get that member's Discord attached to their account.
        # Checked before the state is consumed: an access token that expired during the Discord round trip
        # gives a 401, the frontend refreshes it and replays this call with the same state.
        if current_user is None or current_user.id != state_payload.get("user_id"):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Connectez-vous au site avec votre compte avant de lier votre Discord.",
            )

    elif browser is None or browser != state_payload.get("browser"):
        # Not consumed: the browser that started this login may still finish it
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cette connexion n'a pas commencé dans ce navigateur : reconnectez-vous avec Discord.",
        )

    # From here the state is single-use: consumed whatever the outcome.
    discord_oauth_states.pop(data.state, None)

    # Validate Discord OAuth configuration before attempting token exchange
    if (
        not settings.DISCORD_CLIENT_ID
        or not settings.DISCORD_CLIENT_SECRET.get_secret_value()
        or not settings.DISCORD_REDIRECT_URI
    ):
        raise HTTPException(
            status_code=status.HTTP_501_NOT_IMPLEMENTED,
            detail="La connexion avec Discord n'est pas configurée sur ce site.",
        )

    # Exchange code for Discord access token
    async with httpx.AsyncClient() as client:
        token_resp = await client.post(
            DISCORD_TOKEN_URL,
            data={
                "client_id": settings.DISCORD_CLIENT_ID,
                "client_secret": settings.DISCORD_CLIENT_SECRET.get_secret_value(),
                "grant_type": "authorization_code",
                "code": data.code,
                "redirect_uri": settings.DISCORD_REDIRECT_URI,
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )

    if token_resp.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Discord a refusé la connexion : réessayez."
        )

    discord_access_token = token_resp.json()["access_token"]

    # Fetch Discord user info
    async with httpx.AsyncClient() as client:
        user_resp = await client.get(
            DISCORD_USER_URL,
            headers={"Authorization": f"Bearer {discord_access_token}"},
        )

    if user_resp.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Discord ne répond pas : réessayez dans un moment."
        )

    discord_user = user_resp.json()
    discord_id = discord_user["id"]
    discord_username = discord_user.get("global_name") or discord_user["username"]

    if intent == "link":
        return await _link_discord(db, current_user, discord_id, discord_username)

    discord_email = discord_user.get("email")
    email_verified = discord_user.get("verified", False)

    if not discord_email or not email_verified:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Votre email Discord n'est pas vérifié. Veuillez vérifier votre email Discord avant de vous connecter.",
        )

    # Find or create user
    password_removed = False
    # 1. Try by discord_id
    result = await db.execute(select(User).where(User.discord_id == discord_id))
    user = result.scalar_one_or_none()

    if user is None:
        # 2. Try by email
        result = await db.execute(select(User).where(User.email == discord_email))
        user = result.scalar_one_or_none()

        if user is not None:
            # Link discord_id to existing account. From here on Discord is how its owner logs in:
            # the local credentials and the open sessions are reset. The owner may set a new password
            # through « mot de passe oublié ».
            password_removed = user.password is not None
            user.password = None
            user.password_request_token = None
            user.password_request_expired_at = None
            user.revoke_sessions()
            user.discord_id = discord_id
            user.discord = discord_username
            user.updated_at = datetime.now(UTC)
        else:
            # 3. No account: ask before making one, as a member whose site email is not the Discord one would get a
            # second account, apart from their history
            token = secrets.token_urlsafe(32)
            discord_signups[token] = {
                "discord_id": discord_id,
                "discord": discord_username,
                "email": discord_email,
            }
            return DiscordCallbackResponse(intent="login", signup_token=token, discord=discord_username)
    else:
        # Update discord username if changed
        if user.discord != discord_username:
            user.discord = discord_username
            user.updated_at = datetime.now(UTC)

    await sync_user_roles(db, user)
    await db.commit()
    await db.refresh(user)
    return _discord_session(response, user, password_removed=password_removed)


def _discord_session(
    response: Response, user: User, *, created: bool = False, password_removed: bool = False
) -> DiscordCallbackResponse:
    """Log the user in: the tokens of a Discord login."""
    response.set_cookie(
        key="refresh_token",
        value=create_refresh_token(user.id, user.token_version),
        httponly=True,
        secure=True,
        samesite="strict",
        max_age=7 * 24 * 60 * 60,
    )
    return DiscordCallbackResponse(
        intent="login",
        access_token=create_access_token(user.id, user.get_roles_list(), user.token_version),
        created=created,
        password_removed=password_removed,
        discord=user.discord,
    )


def _pending_signup(token: str) -> dict:
    signup = discord_signups.get(token)
    if signup is None:
        raise HTTPException(
            status_code=status.HTTP_410_GONE, detail="Cette connexion a expiré : reconnectez-vous avec Discord."
        )
    return signup


@router.post("/discord/signup", response_model=DiscordCallbackResponse)
async def discord_signup(data: DiscordSignupRequest, response: Response, db: AsyncSession = Depends(get_db)):
    """Create the account of a Discord login, once the person said they have none."""
    signup = _pending_signup(data.signup_token)

    nickname = signup["discord"]
    for _ in range(5):
        existing = await db.execute(select(User).where(User.nickname == nickname))
        if existing.scalar_one_or_none() is None:
            break
        nickname = f"{signup['discord']}_{secrets.randbelow(10000):04d}"

    user = User(
        email=signup["email"],
        password=None,
        nickname=nickname,
        discord_id=signup["discord_id"],
        discord=signup["discord"],
        roles="ROLE_USER",
        status=User.STATUS_UNKNOWN,
        sim_dcs=True,
        created_at=datetime.now(UTC),
        updated_at=datetime.now(UTC),
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError:
        # Made meanwhile, by a double click or in another tab
        await db.rollback()
        discord_signups.pop(data.signup_token, None)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Ce compte existe déjà : reconnectez-vous avec Discord."
        ) from None
    discord_signups.pop(data.signup_token, None)
    if await sync_user_roles(db, user):
        await db.commit()
    await db.refresh(user)
    return _discord_session(response, user, created=True)


@router.post("/discord/signup/link", response_model=DiscordCallbackResponse)
async def discord_signup_link(data: DiscordSignupLinkRequest, response: Response, db: AsyncSession = Depends(get_db)):
    """Link a Discord login to the account the person already has; its password proves it is theirs."""
    signup = _pending_signup(data.signup_token)

    user = (await db.execute(select(User).where(User.email == data.email))).scalar_one_or_none()
    known = user is not None and not user.disabled
    if not await check_password(data.password, user.password if known else None):
        # Counted on the pending login, as nothing else limits the tries; nginx also limits this route per IP
        signup["failures"] = signup.get("failures", 0) + 1
        if signup["failures"] >= SIGNUP_LINK_MAX_FAILURES:
            discord_signups.pop(data.signup_token, None)
            raise HTTPException(
                status_code=status.HTTP_410_GONE, detail="Trop d'essais : reconnectez-vous avec Discord."
            )
        # 400, not 401: the frontend takes a 401 for an expired session and leaves the page
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="E-mail ou mot de passe incorrect.")

    await _link_discord(db, user, signup["discord_id"], signup["discord"])
    discord_signups.pop(data.signup_token, None)
    if await sync_user_roles(db, user):
        await db.commit()
    await db.refresh(user)
    return _discord_session(response, user)


async def _link_discord(
    db: AsyncSession, user: User, discord_id: str, discord_username: str
) -> DiscordCallbackResponse:
    """Attach a Discord account to the logged-in user, never moving it from another account."""
    owner = (await db.execute(select(User).where(User.discord_id == discord_id))).scalar_one_or_none()
    if owner is not None and owner.id != user.id:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DISCORD_LINK_TAKEN_DETAIL)
    if user.discord_id is not None and user.discord_id != discord_id:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DISCORD_ALREADY_LINKED_DETAIL)

    user.discord_id = discord_id
    user.discord = discord_username
    user.updated_at = datetime.now(UTC)
    try:
        await db.commit()
    except IntegrityError:
        # Another account took this Discord between the check and the commit (unique discord_id)
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DISCORD_LINK_TAKEN_DETAIL) from None

    return DiscordCallbackResponse(intent="link", discord=discord_username)

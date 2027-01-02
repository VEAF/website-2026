from datetime import UTC, datetime, timedelta

import jwt

from app.config import settings


def create_access_token(user_id: int, roles: list[str], token_version: int = 0) -> str:
    expire = datetime.now(UTC) + timedelta(minutes=settings.JWT_ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {
        "sub": str(user_id),
        "ver": token_version,
        "roles": roles,
        "exp": expire,
        "type": "access",
    }
    return jwt.encode(payload, settings.JWT_SECRET.get_secret_value(), algorithm=settings.JWT_ALGORITHM)


def create_refresh_token(user_id: int, token_version: int = 0) -> str:
    expire = datetime.now(UTC) + timedelta(days=settings.JWT_REFRESH_TOKEN_EXPIRE_DAYS)
    payload = {
        "sub": str(user_id),
        "ver": token_version,
        "exp": expire,
        "type": "refresh",
    }
    return jwt.encode(payload, settings.JWT_SECRET.get_secret_value(), algorithm=settings.JWT_ALGORITHM)


def create_link_token(user_id: int, token_version: int, link_type: str, seconds: int, **claims) -> str:
    """Sign a link a browser opens without the Authorization header (a file, an audio track), for one user."""
    payload = {
        **claims,
        "sub": str(user_id),
        "ver": token_version,
        "type": link_type,
        "exp": datetime.now(UTC) + timedelta(seconds=seconds),
    }
    return jwt.encode(payload, settings.JWT_SECRET.get_secret_value(), algorithm=settings.JWT_ALGORITHM)


def is_token_current(payload: dict, token_version: int) -> bool:
    """False once the user's sessions were revoked (User.revoke_sessions) after this token was issued.

    A token without a version predates them and counts as version 0, so nobody is logged out by the upgrade.
    """
    return payload.get("ver", 0) == token_version


def decode_token(token: str) -> dict | None:
    try:
        payload = jwt.decode(token, settings.JWT_SECRET.get_secret_value(), algorithms=[settings.JWT_ALGORITHM])
        return payload
    except jwt.PyJWTError:
        return None

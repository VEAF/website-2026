import hmac

from fastapi import Depends, Header, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import decode_token, is_token_current
from app.config import settings
from app.database import get_db
from app.models.user import User

security = HTTPBearer(auto_error=False)


async def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: AsyncSession = Depends(get_db),
) -> User:
    if credentials is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated")

    payload = decode_token(credentials.credentials)
    if payload is None or payload.get("type") != "access":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")

    user_id = int(payload["sub"])
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Utilisateur introuvable.")

    if not is_token_current(payload, user.token_version):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session revoked")

    if user.disabled:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Ce compte est désactivé.")

    return user


async def get_optional_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: AsyncSession = Depends(get_db),
) -> User | None:
    """The token's user, or None for no token and for any token that cannot be honoured (expired included).

    Only for a route that must work with a dead session, such as signing in. A route that shows more to some users
    takes `get_user_if_token`: here, a member whose token expired would silently get the visitor's answer.
    """
    if credentials is None:
        return None

    payload = decode_token(credentials.credentials)
    if payload is None or payload.get("type") != "access":
        return None

    user_id = int(payload["sub"])
    user = await db.get(User, user_id)
    if user is None or user.disabled or not is_token_current(payload, user.token_version):
        return None
    return user


async def get_user_if_token(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: AsyncSession = Depends(get_db),
) -> User | None:
    """No token: an anonymous visitor (None). A token: its user, or a 401 when it cannot be honoured.

    Unlike `get_optional_user`, an expired or invalid token is not silently read as anonymous: the client's
    401 interceptor then refreshes the token and retries, instead of showing a lower level with no sign.
    """
    if credentials is None:
        return None
    return await get_current_user(credentials, db)


def require_role(role: str):
    async def checker(user: User = Depends(get_current_user)) -> User:
        if not user.has_role(role):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Vous n'avez pas le droit de faire cette action."
            )
        return user

    return checker


def require_admin(user: User = Depends(get_current_user)) -> User:
    if not user.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Cette action est réservée aux administrateurs."
        )
    return user


async def require_admin_or_pages_key(
    x_api_key: str | None = Header(None, alias="X-API-Key"),
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
    db: AsyncSession = Depends(get_db),
) -> User | None:
    """Pages admin access: either the API_PAGES_KEY in the X-API-Key header, or a site admin JWT.

    Returns the admin user for a JWT, None for the API key. A wrong key is refused outright,
    even when a valid JWT is also sent, so a misconfigured client fails loudly.
    """
    if x_api_key is not None:
        expected = settings.API_PAGES_KEY.get_secret_value()
        if not expected or not hmac.compare_digest(x_api_key.encode(), expected.encode()):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid API key")
        return None

    user = await get_current_user(credentials, db)
    return require_admin(user)

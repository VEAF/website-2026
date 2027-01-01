"""A route that shows more to some users answers an expired token with a 401, never with the visitor's view.

The client renews the token on a 401 and asks again. With a 200, a member whose page stayed open for more than
15 minutes lost parts of the site with no sign: a cadet's integration, menu items, the servers' passwords.
"""

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from jose import jwt
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.config import settings
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from tests.factories import PageFactory, UserFactory

ROUTES = [
    "/api/users/by-nickname/Cadet1",
    "/api/users/{cadet_id}",
    "/api/users/{cadet_id}/dcs-site-stats",
    "/api/menu",
    "/api/pages/public-page",
    "/api/dcsbot/servers/Public",
]


@pytest.fixture
async def cadet(db_session: AsyncSession) -> User:
    user = UserFactory.build(nickname="Cadet1", status=User.STATUS_CADET)
    db_session.add_all([user, PageFactory.build(path="public-page", enabled=True, restriction=0)])
    await db_session.commit()
    return user


@pytest.fixture
async def member(db_session: AsyncSession) -> User:
    user = UserFactory.build(status=User.STATUS_MEMBER)
    db_session.add(user)
    await db_session.commit()
    return user


@pytest.fixture(autouse=True)
def bot(monkeypatch):
    async def get_server(name: str):
        return [{"name": name, "status": "Running", "password": "secret"}]

    async def nothing(name: str):
        return None

    monkeypatch.setattr(dcsbot_service, "get_server", get_server)
    monkeypatch.setattr(dcsbot_service, "get_server_stats_by_name", nothing)
    monkeypatch.setattr(dcsbot_service, "get_server_attendance", nothing)


def _expired(user: User) -> dict:
    payload = {"sub": str(user.id), "roles": [], "exp": datetime.now(UTC) - timedelta(minutes=1), "type": "access"}
    token = jwt.encode(payload, settings.JWT_SECRET.get_secret_value(), algorithm=settings.JWT_ALGORITHM)
    return {"Authorization": f"Bearer {token}"}


def _fresh(user: User) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


@pytest.mark.parametrize("route", ROUTES)
async def test_an_expired_token_is_a_401(client: AsyncClient, cadet: User, member: User, route: str):
    # WHEN
    resp = await client.get(route.format(cadet_id=cadet.id), headers=_expired(member))

    # THEN
    assert resp.status_code == 401


@pytest.mark.parametrize("route", ROUTES)
async def test_a_visitor_without_a_token_still_gets_the_public_view(client: AsyncClient, cadet: User, route: str):
    # WHEN
    resp = await client.get(route.format(cadet_id=cadet.id))

    # THEN
    assert resp.status_code == 200


async def test_the_renewed_token_shows_the_cadet_integration(client: AsyncClient, cadet: User, member: User):
    # WHEN: a member, then a visitor, opens the cadet's profile
    as_member = (await client.get("/api/users/by-nickname/Cadet1", headers=_fresh(member))).json()
    as_visitor = (await client.get("/api/users/by-nickname/Cadet1")).json()

    # THEN
    assert as_member["need_presentation"] is not None
    assert as_member["cadet_flights"] is not None
    assert as_visitor["need_presentation"] is None


async def test_an_expired_token_does_not_stop_a_discord_login(client: AsyncClient, member: User):
    # WHEN: the login callback, sent with the dead token the browser still holds
    resp = await client.post(
        "/api/auth/discord/callback", json={"code": "c", "state": "unknown"}, headers=_expired(member)
    )

    # THEN: the state is judged, not the token
    assert resp.status_code == 400

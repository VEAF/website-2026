"""Pages admin API key (X-API-Key) and Discord role access to pages."""

import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.config import settings
from app.models.content import MenuItem, Page
from app.models.user import User
from app.services import discord_roles
from app.services.discord_roles import DiscordUnavailableError
from tests.factories import AdminFactory, MenuItemFactory, PageBlockFactory, PageFactory, UserFactory

KEY = "s3cret-pages-key"


@pytest.fixture
def pages_key():
    original = settings.API_PAGES_KEY
    settings.API_PAGES_KEY = SecretStr(KEY)
    yield KEY
    settings.API_PAGES_KEY = original


@pytest.fixture
def discord(monkeypatch):
    """Simulated Discord: {discord_id: set of role names}; a missing id is not on the server."""
    members: dict[str, set[str]] = {}
    state = {"down": False, "calls": 0}

    async def fake_get_member_role_names(discord_id: str) -> set[str]:
        state["calls"] += 1
        if state["down"]:
            raise DiscordUnavailableError("simulated outage")
        return set(members.get(discord_id, set()))

    monkeypatch.setattr(discord_roles, "get_member_role_names", fake_get_member_role_names)
    return members, state


async def _add(db: AsyncSession, obj):
    db.add(obj)
    await db.commit()
    await db.refresh(obj)
    return obj


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _role_page(db: AsyncSession, roles: list[str], **overrides) -> Page:
    page = await _add(db, PageFactory.build(path="serveurs-dcs/admins", discord_roles=roles, **overrides))
    await _add(db, PageBlockFactory.build(page_id=page.id, number=1, enabled=True, content="secret"))
    return page


# =============================================================================
# A. API key on the pages admin endpoints
# =============================================================================


@pytest.mark.asyncio
async def test_pages_admin_accepts_the_right_key(client: AsyncClient, pages_key):
    # GIVEN
    payload = {
        "title": "Admins",
        "route": "admins",
        "path": "serveurs-dcs/admins",
        "enabled": True,
        "restriction": 3,
        "discord_roles": [" Admin serveurs ", "Admin serveurs", ""],
    }

    # WHEN
    created = await client.post("/api/admin/pages", json=payload, headers={"X-API-Key": pages_key})
    listed = await client.get("/api/admin/pages", params={"search": "admins"}, headers={"X-API-Key": pages_key})

    # THEN
    assert created.status_code == 201
    assert created.json()["discord_roles"] == ["Admin serveurs"]
    assert listed.status_code == 200
    assert [p["path"] for p in listed.json()["items"]] == ["serveurs-dcs/admins"]


@pytest.mark.asyncio
async def test_pages_admin_key_covers_block_endpoints(client: AsyncClient, db_session: AsyncSession, pages_key):
    # GIVEN
    page = await _add(db_session, PageFactory.build())
    headers = {"X-API-Key": pages_key}

    # WHEN
    created = await client.post(
        f"/api/admin/pages/{page.id}/blocks", json={"content": "x", "number": 1}, headers=headers
    )
    block_id = created.json()["blocks"][0]["id"]
    updated = await client.put(
        f"/api/admin/pages/{page.id}/blocks/{block_id}",
        json={"content": "y", "number": 1, "enabled": True},
        headers=headers,
    )
    deleted = await client.delete(f"/api/admin/pages/{page.id}/blocks/{block_id}", headers=headers)
    page_deleted = await client.delete(f"/api/admin/pages/{page.id}", headers=headers)

    # THEN
    assert created.status_code == 201
    assert updated.status_code == 200
    assert deleted.status_code in (200, 204)
    assert page_deleted.status_code == 204


@pytest.mark.asyncio
async def test_pages_admin_refuses_a_wrong_key(client: AsyncClient, db_session: AsyncSession, pages_key):
    # GIVEN
    admin = await _add(db_session, AdminFactory.build())

    # WHEN: a wrong key is refused even with a valid admin JWT alongside
    response = await client.get("/api/admin/pages", headers={"X-API-Key": "wrong", **_auth(admin)})

    # THEN
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_pages_admin_refuses_no_key_no_token(client: AsyncClient, pages_key):
    # WHEN
    response = await client.get("/api/admin/pages")

    # THEN
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_pages_admin_refuses_any_key_when_not_configured(client: AsyncClient):
    # GIVEN: API_PAGES_KEY is empty by default
    assert settings.API_PAGES_KEY.get_secret_value() == ""

    # WHEN
    empty = await client.get("/api/admin/pages", headers={"X-API-Key": ""})
    some = await client.get("/api/admin/pages", headers={"X-API-Key": "anything"})

    # THEN
    assert empty.status_code == 401
    assert some.status_code == 401


@pytest.mark.asyncio
@pytest.mark.parametrize("url", ["/api/admin/users", "/api/admin/menu", "/api/admin/urls"])
async def test_other_admin_routers_refuse_the_key(client: AsyncClient, pages_key, url):
    # WHEN
    response = await client.get(url, headers={"X-API-Key": pages_key})

    # THEN
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_pages_admin_still_accepts_an_admin_jwt(client: AsyncClient, db_session: AsyncSession, pages_key):
    # GIVEN
    admin = await _add(db_session, AdminFactory.build())
    member = await _add(db_session, UserFactory.build())

    # WHEN
    as_admin = await client.get("/api/admin/pages", headers=_auth(admin))
    as_member = await client.get("/api/admin/pages", headers=_auth(member))

    # THEN
    assert as_admin.status_code == 200
    assert as_member.status_code == 403


# =============================================================================
# B. Discord roles on a page
# =============================================================================


@pytest.mark.asyncio
async def test_role_page_open_to_member_with_the_role(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    user = await _add(db_session, UserFactory.build(discord_id="111"))
    members["111"] = {"Pilote", "Admin serveurs"}
    await _role_page(db_session, ["Admin serveurs", "Bureau"])

    # WHEN
    response = await client.get("/api/pages/serveurs-dcs/admins", headers=_auth(user))

    # THEN
    assert response.status_code == 200
    assert response.json()["discord_roles"] == ["Admin serveurs", "Bureau"]
    assert response.json()["blocks"][0]["content"] == "secret"


@pytest.mark.asyncio
async def test_role_page_refused_without_the_role(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    members, _ = discord
    user = await _add(db_session, UserFactory.build(discord_id="222"))
    members["222"] = {"Pilote"}
    await _role_page(db_session, ["Admin serveurs"])

    # WHEN
    response = await client.get("/api/pages/serveurs-dcs/admins", headers=_auth(user))

    # THEN
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_role_page_refused_without_discord_id(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    _, state = discord
    user = await _add(db_session, UserFactory.build(discord_id=None))
    await _role_page(db_session, ["Admin serveurs"])

    # WHEN
    response = await client.get("/api/pages/serveurs-dcs/admins", headers=_auth(user))

    # THEN
    assert response.status_code == 403
    assert state["calls"] == 0


@pytest.mark.asyncio
async def test_role_page_refused_to_anonymous(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    await _role_page(db_session, ["Admin serveurs"])

    # WHEN
    response = await client.get("/api/pages/serveurs-dcs/admins")

    # THEN
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_role_page_open_to_site_admin_without_asking_discord(
    client: AsyncClient, db_session: AsyncSession, discord
):
    # GIVEN
    _, state = discord
    admin = await _add(db_session, AdminFactory.build(discord_id=None))
    await _role_page(db_session, ["Admin serveurs"], restriction=Page.LEVEL_MEMBER)

    # WHEN
    response = await client.get("/api/pages/serveurs-dcs/admins", headers=_auth(admin))

    # THEN
    assert response.status_code == 200
    assert state["calls"] == 0


@pytest.mark.asyncio
async def test_role_page_refused_when_discord_is_down(client: AsyncClient, db_session: AsyncSession, discord, caplog):
    # GIVEN
    members, state = discord
    user = await _add(db_session, UserFactory.build(discord_id="333"))
    members["333"] = {"Admin serveurs"}
    state["down"] = True
    await _role_page(db_session, ["Admin serveurs"])

    # WHEN
    response = await client.get("/api/pages/serveurs-dcs/admins", headers=_auth(user))

    # THEN
    assert response.status_code == 403
    assert "Discord role lookup failed" in caplog.text


@pytest.mark.asyncio
async def test_role_still_needs_the_level(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN: the role is there but the page is for members and the user is a guest
    members, _ = discord
    guest = await _add(db_session, UserFactory.build(discord_id="444", status=User.STATUS_GUEST))
    members["444"] = {"Admin serveurs"}
    await _role_page(db_session, ["Admin serveurs"], restriction=Page.LEVEL_MEMBER)

    # WHEN
    response = await client.get("/api/pages/serveurs-dcs/admins", headers=_auth(guest))

    # THEN
    assert response.status_code == 403


@pytest.mark.asyncio
async def test_menu_hides_pages_the_user_cannot_open(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    members, state = discord
    user = await _add(db_session, UserFactory.build(discord_id="555"))
    members["555"] = {"Pilote"}
    open_page = await _add(db_session, PageFactory.build(path="doc/pilotes", discord_roles=["Pilote"]))
    closed_page = await _add(db_session, PageFactory.build(path="doc/admins", discord_roles=["Admin serveurs"]))
    disabled_page = await _add(db_session, PageFactory.build(path="doc/off", enabled=False))
    for label, page in [("Pilotes", open_page), ("Admins", closed_page), ("Off", disabled_page)]:
        await _add(db_session, MenuItemFactory.build(label=label, type=MenuItem.TYPE_PAGE, link=None, page_id=page.id))

    # WHEN
    response = await client.get("/api/menu", headers=_auth(user))
    anonymous = await client.get("/api/menu")

    # THEN
    assert response.status_code == 200
    assert [i["label"] for i in response.json()] == ["Pilotes"]
    assert state["calls"] == 1  # Discord asked once per menu
    assert [i["label"] for i in anonymous.json()] == []


@pytest.mark.asyncio
async def test_menu_shows_role_pages_to_site_admin(client: AsyncClient, db_session: AsyncSession, discord):
    # GIVEN
    admin = await _add(db_session, AdminFactory.build())
    page = await _add(db_session, PageFactory.build(path="doc/admins", discord_roles=["Admin serveurs"]))
    await _add(db_session, MenuItemFactory.build(label="Admins", type=MenuItem.TYPE_PAGE, link=None, page_id=page.id))

    # WHEN
    response = await client.get("/api/menu", headers=_auth(admin))

    # THEN
    assert [i["label"] for i in response.json()] == ["Admins"]

import json
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.content import MenuItem
from tests.factories import AdminFactory, MenuItemFactory, PageFactory, UrlFactory, UserFactory


async def _create_admin(db: AsyncSession):
    user = AdminFactory.build()
    db.add(user)
    await db.commit()
    await db.refresh(user)
    token = create_access_token(user.id, user.get_roles_list())
    return user, {"Authorization": f"Bearer {token}"}


async def _create_user(db: AsyncSession):
    user = UserFactory.build()
    db.add(user)
    await db.commit()
    await db.refresh(user)
    token = create_access_token(user.id, user.get_roles_list())
    return user, {"Authorization": f"Bearer {token}"}


async def _create_menu_item(db: AsyncSession, **overrides) -> MenuItem:
    item = MenuItemFactory.build(**overrides)
    db.add(item)
    await db.commit()
    await db.refresh(item)
    return item


# ── Types ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_types_returns_all_menu_types(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.get("/api/admin/menu/types", headers=headers)

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert len(data) == len(MenuItem.TYPES)
    values = {entry["value"] for entry in data}
    assert values == set(MenuItem.TYPES.keys())
    for entry in data:
        assert entry["label"] == MenuItem.TYPES[entry["value"]]


@pytest.mark.asyncio
async def test_types_includes_discord_voice(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.get("/api/admin/menu/types", headers=headers)

    # THEN
    data = response.json()
    discord_entries = [e for e in data if e["value"] == MenuItem.TYPE_DISCORD_VOICE]
    assert len(discord_entries) == 1
    assert discord_entries[0]["label"] == "Discord (vocal)"


@pytest.mark.asyncio
async def test_types_unauthenticated(client: AsyncClient):
    # WHEN
    response = await client.get("/api/admin/menu/types")

    # THEN
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_types_unauthorized(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_user(db_session)

    # WHEN
    response = await client.get("/api/admin/menu/types", headers=headers)

    # THEN
    assert response.status_code == 403


# ── List ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_list_menu_items_success(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    await _create_menu_item(db_session, label="News", position=1)
    await _create_menu_item(db_session, label="Forum", position=2)

    # WHEN
    response = await client.get("/api/admin/menu", headers=headers)

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["total"] == 2
    assert len(data["items"]) == 2


@pytest.mark.asyncio
async def test_list_menu_items_search(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    await _create_menu_item(db_session, label="Actualités")
    await _create_menu_item(db_session, label="Forum")

    # WHEN
    response = await client.get("/api/admin/menu", headers=headers, params={"search": "actu"})

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["total"] == 1
    assert data["items"][0]["label"] == "Actualités"


@pytest.mark.asyncio
async def test_list_menu_items_filter_type(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    await _create_menu_item(db_session, type=MenuItem.TYPE_MENU, link=None)
    await _create_menu_item(db_session, type=MenuItem.TYPE_LINK)

    # WHEN
    response = await client.get(
        "/api/admin/menu", headers=headers, params={"filters": json.dumps({"type": {"in": [MenuItem.TYPE_MENU]}})}
    )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["total"] == 1
    assert data["items"][0]["type"] == MenuItem.TYPE_MENU


@pytest.mark.asyncio
async def test_list_menu_items_filter_enabled(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    await _create_menu_item(db_session, enabled=True)
    await _create_menu_item(db_session, enabled=False)

    # WHEN
    response = await client.get(
        "/api/admin/menu", headers=headers, params={"filters": json.dumps({"enabled": {"in": [True]}})}
    )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["total"] == 1
    assert data["items"][0]["enabled"] is True


@pytest.mark.asyncio
async def test_list_menu_items_unauthenticated(client: AsyncClient):
    # WHEN
    response = await client.get("/api/admin/menu")

    # THEN
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_list_menu_items_unauthorized(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_user(db_session)

    # WHEN
    response = await client.get("/api/admin/menu", headers=headers)

    # THEN
    assert response.status_code == 403


# ── Tree ──────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_tree_returns_hierarchical_structure(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    parent = await _create_menu_item(db_session, label="Parent", type=MenuItem.TYPE_MENU, position=1, link=None)
    await _create_menu_item(db_session, label="Child", type=MenuItem.TYPE_LINK, position=1, menu_id=parent.id)

    # WHEN
    response = await client.get("/api/admin/menu/tree", headers=headers)

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1
    assert data[0]["label"] == "Parent"
    assert len(data[0]["items"]) == 1
    assert data[0]["items"][0]["label"] == "Child"


@pytest.mark.asyncio
async def test_tree_orders_by_position(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    await _create_menu_item(db_session, label="Second", position=2)
    await _create_menu_item(db_session, label="First", position=1)

    # WHEN
    response = await client.get("/api/admin/menu/tree", headers=headers)

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data[0]["label"] == "First"
    assert data[1]["label"] == "Second"


# ── Create ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_create_link_item(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.post(
        "/api/admin/menu",
        json={
            "label": "External",
            "type": MenuItem.TYPE_LINK,
            "link": "https://example.com",
            "enabled": True,
            "position": 1,
            "restriction": 0,
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 201
    data = response.json()
    assert data["label"] == "External"
    assert data["type"] == MenuItem.TYPE_LINK
    assert data["link"] == "https://example.com"


@pytest.mark.asyncio
async def test_create_url_type_requires_url_id(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.post(
        "/api/admin/menu",
        json={"label": "Redirect", "type": MenuItem.TYPE_URL, "enabled": True, "position": 1, "restriction": 0},
        headers=headers,
    )

    # THEN
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_create_page_type_requires_page_id(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.post(
        "/api/admin/menu",
        json={"label": "Page Link", "type": MenuItem.TYPE_PAGE, "enabled": True, "position": 1, "restriction": 0},
        headers=headers,
    )

    # THEN
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_create_link_type_requires_link(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.post(
        "/api/admin/menu",
        json={"label": "Link", "type": MenuItem.TYPE_LINK, "enabled": True, "position": 1, "restriction": 0},
        headers=headers,
    )

    # THEN
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_create_validates_parent_is_menu_type(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    non_menu_parent = await _create_menu_item(db_session, type=MenuItem.TYPE_LINK)

    # WHEN
    response = await client.post(
        "/api/admin/menu",
        json={
            "label": "Child",
            "type": MenuItem.TYPE_LINK,
            "link": "https://test.com",
            "enabled": True,
            "position": 1,
            "restriction": 0,
            "menu_id": non_menu_parent.id,
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_create_with_url_reference(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    url = UrlFactory.build()
    db_session.add(url)
    await db_session.commit()
    await db_session.refresh(url)

    # WHEN
    response = await client.post(
        "/api/admin/menu",
        json={
            "label": "Redirect",
            "type": MenuItem.TYPE_URL,
            "url_id": url.id,
            "enabled": True,
            "position": 1,
            "restriction": 0,
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 201
    data = response.json()
    assert data["url_id"] == url.id
    assert data["url_slug"] == url.slug


@pytest.mark.asyncio
async def test_create_with_page_reference(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    page = PageFactory.build()
    db_session.add(page)
    await db_session.commit()
    await db_session.refresh(page)

    # WHEN
    response = await client.post(
        "/api/admin/menu",
        json={
            "label": "Custom Page",
            "type": MenuItem.TYPE_PAGE,
            "page_id": page.id,
            "enabled": True,
            "position": 1,
            "restriction": 0,
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 201
    data = response.json()
    assert data["page_id"] == page.id
    assert data["page_title"] == page.title


@pytest.mark.asyncio
async def test_create_unauthenticated(client: AsyncClient):
    # WHEN
    response = await client.post("/api/admin/menu", json={"label": "Test", "type": 2, "link": "https://test.com"})

    # THEN
    assert response.status_code == 401


# ── Get ───────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_get_item_success(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    item = await _create_menu_item(db_session, label="Test Item")

    # WHEN
    response = await client.get(f"/api/admin/menu/{item.id}", headers=headers)

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["label"] == "Test Item"
    assert data["id"] == item.id


@pytest.mark.asyncio
async def test_get_item_not_found(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.get("/api/admin/menu/9999", headers=headers)

    # THEN
    assert response.status_code == 404


# ── Update ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_update_item_success(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    item = await _create_menu_item(db_session, label="Old Label")

    # WHEN
    response = await client.put(
        f"/api/admin/menu/{item.id}",
        json={
            "label": "New Label",
            "type": MenuItem.TYPE_LINK,
            "link": "https://updated.com",
            "enabled": True,
            "position": 1,
            "restriction": 0,
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["label"] == "New Label"
    assert data["link"] == "https://updated.com"


@pytest.mark.asyncio
async def test_update_prevents_circular_parent(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    item = await _create_menu_item(db_session, type=MenuItem.TYPE_MENU, link=None)

    # WHEN
    response = await client.put(
        f"/api/admin/menu/{item.id}",
        json={
            "label": "Self Parent",
            "type": MenuItem.TYPE_MENU,
            "enabled": True,
            "position": 1,
            "restriction": 0,
            "menu_id": item.id,
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_update_cleans_unused_fields(client: AsyncClient, db_session: AsyncSession):
    # GIVEN — Create a LINK item with a link value
    _, headers = await _create_admin(db_session)
    item = await _create_menu_item(db_session, type=MenuItem.TYPE_LINK, link="https://old.com")

    # WHEN — Change to TYPE_SERVERS (special type, should clear link)
    response = await client.put(
        f"/api/admin/menu/{item.id}",
        json={
            "label": "Servers",
            "type": MenuItem.TYPE_SERVERS,
            "enabled": True,
            "position": 1,
            "restriction": 0,
            "link": "https://old.com",
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data["link"] is None
    assert data["url_id"] is None
    assert data["page_id"] is None


@pytest.mark.asyncio
async def test_update_not_found(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.put(
        "/api/admin/menu/9999",
        json={
            "label": "Ghost",
            "type": MenuItem.TYPE_LINK,
            "link": "https://test.com",
            "enabled": True,
            "position": 1,
            "restriction": 0,
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 404


# ── Delete ────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_delete_item_success(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    item = await _create_menu_item(db_session)

    # WHEN
    response = await client.delete(f"/api/admin/menu/{item.id}", headers=headers)

    # THEN
    assert response.status_code == 204
    deleted = await db_session.get(MenuItem, item.id)
    assert deleted is None


@pytest.mark.asyncio
async def test_delete_prevents_if_has_children(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    parent = await _create_menu_item(db_session, type=MenuItem.TYPE_MENU, link=None)
    await _create_menu_item(db_session, menu_id=parent.id)

    # WHEN
    response = await client.delete(f"/api/admin/menu/{parent.id}", headers=headers)

    # THEN
    assert response.status_code == 409


@pytest.mark.asyncio
async def test_delete_not_found(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)

    # WHEN
    response = await client.delete("/api/admin/menu/9999", headers=headers)

    # THEN
    assert response.status_code == 404


# ── Reorder ───────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_reorder_updates_positions(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    item1 = await _create_menu_item(db_session, label="First", position=1)
    item2 = await _create_menu_item(db_session, label="Second", position=2)

    # WHEN — Swap positions
    response = await client.put(
        "/api/admin/menu/reorder",
        json={
            "items": [
                {"id": item2.id, "menu_id": None, "position": 1},
                {"id": item1.id, "menu_id": None, "position": 2},
            ]
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert data[0]["label"] == "Second"
    assert data[1]["label"] == "First"


@pytest.mark.asyncio
async def test_reorder_moves_to_different_parent(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    parent = await _create_menu_item(db_session, label="Parent", type=MenuItem.TYPE_MENU, position=1, link=None)
    child = await _create_menu_item(db_session, label="Child", position=2)

    # WHEN — Move child under parent
    response = await client.put(
        "/api/admin/menu/reorder",
        json={
            "items": [
                {"id": parent.id, "menu_id": None, "position": 1},
                {"id": child.id, "menu_id": parent.id, "position": 1},
            ]
        },
        headers=headers,
    )

    # THEN
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1  # Only parent at root
    assert data[0]["label"] == "Parent"
    assert len(data[0]["items"]) == 1
    assert data[0]["items"][0]["label"] == "Child"


# ── Places ────────────────────────────────────────────────────────────


async def _places(client: AsyncClient, headers: dict, parent: str | None = None) -> list[tuple[str, int]]:
    tree = (await client.get("/api/admin/menu/tree", headers=headers)).json()
    items = tree if parent is None else next(i for i in tree if i["label"] == parent)["items"]
    return [(i["label"], i["position"]) for i in items]


def _link(label: str, **overrides) -> dict:
    return {
        "label": label,
        "type": MenuItem.TYPE_LINK,
        "link": "https://test.com",
        "enabled": True,
        "restriction": 0,
        **overrides,
    }


@pytest.mark.asyncio
async def test_create_first_in_submenu_shifts_the_others(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a submenu whose old numbers have a duplicate and a gap
    _, headers = await _create_admin(db_session)
    parent = await _create_menu_item(db_session, label="Parent", type=MenuItem.TYPE_MENU, position=4, link=None)
    await _create_menu_item(db_session, label="A", position=1, menu_id=parent.id)
    await _create_menu_item(db_session, label="B", position=1, menu_id=parent.id)
    await _create_menu_item(db_session, label="C", position=7, menu_id=parent.id)

    # WHEN
    response = await client.post("/api/admin/menu", json=_link("New", position=1, menu_id=parent.id), headers=headers)

    # THEN
    assert response.status_code == 201
    assert response.json()["position"] == 1
    assert await _places(client, headers, "Parent") == [("New", 1), ("A", 2), ("B", 3), ("C", 4)]
    assert await _places(client, headers) == [("Parent", 4)]  # the other menus are left alone


@pytest.mark.asyncio
@pytest.mark.parametrize("position", [None, 99])
async def test_create_without_a_place_or_past_the_end_goes_last(
    client: AsyncClient, db_session: AsyncSession, position: int | None
):
    # GIVEN
    _, headers = await _create_admin(db_session)
    await _create_menu_item(db_session, label="A", position=1)

    # WHEN
    await client.post("/api/admin/menu", json=_link("New", position=position), headers=headers)

    # THEN
    assert await _places(client, headers) == [("A", 1), ("New", 2)]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("position", "expected"),
    [(1, ["C", "A", "B"]), (2, ["A", "C", "B"]), (3, ["A", "B", "C"]), (None, ["A", "B", "C"])],
)
async def test_update_moves_among_siblings(
    client: AsyncClient, db_session: AsyncSession, position: int | None, expected: list[str]
):
    # GIVEN
    _, headers = await _create_admin(db_session)
    await _create_menu_item(db_session, label="A", position=1)
    await _create_menu_item(db_session, label="B", position=2)
    item = await _create_menu_item(db_session, label="C", position=3)

    # WHEN
    response = await client.put(f"/api/admin/menu/{item.id}", json=_link("C", position=position), headers=headers)

    # THEN
    assert response.status_code == 200
    assert await _places(client, headers) == [(label, i + 1) for i, label in enumerate(expected)]


@pytest.mark.asyncio
async def test_update_without_a_place_keeps_it(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    item = await _create_menu_item(db_session, label="A", position=1)
    await _create_menu_item(db_session, label="B", position=2)

    # WHEN
    await client.put(f"/api/admin/menu/{item.id}", json=_link("Renamed"), headers=headers)

    # THEN
    assert await _places(client, headers) == [("Renamed", 1), ("B", 2)]


@pytest.mark.asyncio
async def test_update_to_another_parent_renumbers_both(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    item = await _create_menu_item(db_session, label="Moved", position=1)
    parent = await _create_menu_item(db_session, label="Parent", type=MenuItem.TYPE_MENU, position=2, link=None)
    await _create_menu_item(db_session, label="A", position=1, menu_id=parent.id)

    # WHEN
    await client.put(f"/api/admin/menu/{item.id}", json=_link("Moved", position=1, menu_id=parent.id), headers=headers)

    # THEN
    assert await _places(client, headers) == [("Parent", 1)]
    assert await _places(client, headers, "Parent") == [("Moved", 1), ("A", 2)]


@pytest.mark.asyncio
async def test_delete_closes_the_gap(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    _, headers = await _create_admin(db_session)
    item = await _create_menu_item(db_session, label="A", position=1)
    await _create_menu_item(db_session, label="B", position=2)

    # WHEN
    await client.delete(f"/api/admin/menu/{item.id}", headers=headers)

    # THEN
    assert await _places(client, headers) == [("B", 1)]

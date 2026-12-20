from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.dependencies import get_optional_user
from app.auth.permissions import can_listen_radio, can_open_replays_page, is_granted_to_level
from app.database import get_db
from app.models.content import MenuItem
from app.models.user import User
from app.schemas.content import MenuItemOut
from app.services.discord_roles import PageAccessChecker

router = APIRouter(prefix="/menu", tags=["menu"])


async def build_menu_tree(
    items: list[MenuItem], user: User | None, checker: PageAccessChecker, *, radio: bool
) -> list[MenuItemOut]:
    """`radio`: whether the user may listen to the radio. The Radio item depends on it alone, not on its level."""
    result = []
    for item in items:
        if not item.enabled or item.type in MenuItem.RETIRED_TYPES:
            continue
        if item.type == MenuItem.TYPE_RADIO:
            allowed = radio
        elif item.type == MenuItem.TYPE_REPLAYS:
            allowed = user is not None and can_open_replays_page(user)  # the page's own rule
        else:
            allowed = is_granted_to_level(user, item.restriction)
        if not allowed:
            continue
        # Never show a link to a page the user cannot open (disabled, level or Discord role)
        if item.page is not None and not (item.page.enabled and await checker.can_open(item.page)):
            continue

        children = await build_menu_tree(item.items, user, checker, radio=radio) if item.items else []
        result.append(
            MenuItemOut(
                id=item.id,
                label=item.label,
                type=item.type,
                type_as_string=item.type_as_string,
                icon=item.icon,
                theme_classes=item.theme_classes,
                enabled=item.enabled,
                position=item.position,
                link=item.link,
                restriction=item.restriction,
                url_slug=item.url.slug if item.url else None,
                page_path=item.page.path if item.page else None,
                items=children,
            )
        )
    return result


@router.get("", response_model=list[MenuItemOut])
async def get_menu(user: User | None = Depends(get_optional_user), db: AsyncSession = Depends(get_db)):
    result = await db.execute(
        select(MenuItem)
        .where(MenuItem.menu_id.is_(None))
        .options(
            selectinload(MenuItem.items).selectinload(MenuItem.items),
            selectinload(MenuItem.url),
            selectinload(MenuItem.page),
            selectinload(MenuItem.items).selectinload(MenuItem.url),
            selectinload(MenuItem.items).selectinload(MenuItem.page),
        )
        .order_by(MenuItem.position)
    )
    root_items = result.scalars().all()
    # The Radio item: whoever may listen on a public server, a banned user too (a ban takes sending away, not
    # listening); the page lists the servers the user may use and offers sending where the user may send
    radio = user is not None and can_listen_radio(user, private=False)
    return await build_menu_tree(list(root_items), user, PageAccessChecker(user), radio=radio)

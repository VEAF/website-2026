from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import Select, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.auth.dependencies import require_admin_or_pages_key
from app.database import get_db
from app.models.content import Page, PageBlock
from app.models.user import User
from app.schemas.content import (
    AdminPageListOut,
    AdminPageOut,
    PageBlockCreate,
    PageBlockOut,
    PageBlockUpdate,
    PageCreate,
    PageUpdate,
)
from app.utils.table import Column, ColumnValuesOut, Filters, Table, ValuesOf

router = APIRouter(prefix="/admin/pages", tags=["admin-pages"])


def _build_admin_page_out(page: Page, include_blocks: bool = True) -> AdminPageOut:
    """Build an AdminPageOut DTO from a Page model instance."""
    blocks = []
    if include_blocks:
        blocks = [
            PageBlockOut(id=b.id, type=b.type, content=b.content, number=b.number, enabled=b.enabled)
            for b in sorted(page.blocks, key=lambda b: b.number)
        ]
    return AdminPageOut(
        id=page.id,
        route=page.route,
        path=page.path,
        title=page.title,
        enabled=page.enabled,
        restriction=page.restriction,
        discord_roles=page.discord_roles or [],
        created_at=page.created_at,
        updated_at=page.updated_at,
        blocks=blocks,
    )


def _clean_role_names(names: list[str]) -> list[str]:
    """Strip names, drop empty ones and duplicates, keep the given order."""
    cleaned: list[str] = []
    for name in names:
        name = name.strip()
        if name and name not in cleaned:
            cleaned.append(name)
    return cleaned


def _normalize_block_numbers(page: Page) -> None:
    """Re-sequence all blocks to 1, 2, 3... based on current number order."""
    sorted_blocks = sorted(page.blocks, key=lambda b: b.number)
    for i, block in enumerate(sorted_blocks, start=1):
        block.number = i


# --- Page endpoints ---


TABLE = Table(
    {
        "title": Column(Page.title),
        "route": Column(Page.route),
        "path": Column(Page.path),
        "enabled": Column(Page.enabled, "flag"),
        "restriction": Column(Page.restriction, "number"),
        "updated_at": Column(Page.updated_at, "date"),
    },
    default="title",
    tie=Page.id,
)


def _listed(search: str | None) -> Select:
    query = select(Page)
    if search:
        pattern = f"%{search}%"
        query = query.where(or_(Page.title.ilike(pattern), Page.route.ilike(pattern), Page.path.ilike(pattern)))
    return query


@router.get("", response_model=AdminPageListOut)
async def list_pages(
    filters: Filters,
    search: str | None = Query(None),
    sort: str | None = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    query = _listed(search).where(*TABLE.where(filters))
    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar_one()

    # no blocks for list view
    result = await db.execute(query.order_by(*TABLE.order_by(sort)).offset(skip).limit(limit))
    return AdminPageListOut(
        items=[_build_admin_page_out(p, include_blocks=False) for p in result.scalars().all()], total=total
    )


@router.get("/values", response_model=ColumnValuesOut)
async def list_pages_values(
    asked: ValuesOf,
    search: str | None = Query(None),
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    """The values of a column of the list, for its filter."""
    return await TABLE.values(db, _listed(search), asked)


@router.post("", response_model=AdminPageOut, status_code=status.HTTP_201_CREATED)
async def create_page(
    data: PageCreate,
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    now = datetime.now(UTC)
    page = Page(
        title=data.title,
        route=data.route,
        path=data.path,
        enabled=data.enabled,
        restriction=data.restriction,
        discord_roles=_clean_role_names(data.discord_roles),
        created_at=now,
        updated_at=now,
    )

    try:
        db.add(page)
        await db.commit()
        await db.refresh(page)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Une page avec cette route ou ce chemin existe déjà",
        )

    # Reload with blocks relationship
    result = await db.execute(select(Page).where(Page.id == page.id).options(selectinload(Page.blocks)))
    page = result.scalar_one()
    return _build_admin_page_out(page)


@router.get("/{page_id}", response_model=AdminPageOut)
async def get_page(
    page_id: int,
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Page).where(Page.id == page_id).options(selectinload(Page.blocks)))
    page = result.scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page non trouvée")
    return _build_admin_page_out(page)


@router.put("/{page_id}", response_model=AdminPageOut)
async def update_page(
    page_id: int,
    data: PageUpdate,
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Page).where(Page.id == page_id).options(selectinload(Page.blocks)))
    page = result.scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page non trouvée")

    page.title = data.title
    page.route = data.route
    page.path = data.path
    page.enabled = data.enabled
    page.restriction = data.restriction
    page.discord_roles = _clean_role_names(data.discord_roles)
    page.updated_at = datetime.now(UTC)

    try:
        await db.commit()
        await db.refresh(page)
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Une page avec cette route ou ce chemin existe déjà",
        )

    result = await db.execute(select(Page).where(Page.id == page.id).options(selectinload(Page.blocks)))
    page = result.scalar_one()
    return _build_admin_page_out(page)


@router.delete("/{page_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_page(
    page_id: int,
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(Page).where(Page.id == page_id).options(selectinload(Page.blocks)))
    page = result.scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page non trouvée")

    await db.delete(page)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# --- Block endpoints ---


async def _get_page_with_blocks(page_id: int, db: AsyncSession) -> Page:
    """Fetch a page with eager-loaded blocks or raise 404."""
    result = await db.execute(select(Page).where(Page.id == page_id).options(selectinload(Page.blocks)))
    page = result.scalar_one_or_none()
    if page is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Page non trouvée")
    return page


@router.post("/{page_id}/blocks", response_model=AdminPageOut, status_code=status.HTTP_201_CREATED)
async def create_block(
    page_id: int,
    data: PageBlockCreate,
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    page = await _get_page_with_blocks(page_id, db)

    block = PageBlock(
        type=PageBlock.TYPE_MARKDOWN,
        content=data.content,
        number=data.number,
        enabled=data.enabled,
        page_id=page.id,
    )
    db.add(block)
    page.blocks.append(block)
    _normalize_block_numbers(page)
    page.updated_at = datetime.now(UTC)

    await db.commit()

    page = await _get_page_with_blocks(page_id, db)
    return _build_admin_page_out(page)


@router.put("/{page_id}/blocks/{block_id}", response_model=AdminPageOut)
async def update_block(
    page_id: int,
    block_id: int,
    data: PageBlockUpdate,
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    page = await _get_page_with_blocks(page_id, db)

    block = next((b for b in page.blocks if b.id == block_id), None)
    if block is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bloc non trouvé")

    block.content = data.content
    block.number = data.number
    block.enabled = data.enabled
    _normalize_block_numbers(page)
    page.updated_at = datetime.now(UTC)

    await db.commit()

    page = await _get_page_with_blocks(page_id, db)
    return _build_admin_page_out(page)


@router.delete("/{page_id}/blocks/{block_id}", response_model=AdminPageOut)
async def delete_block(
    page_id: int,
    block_id: int,
    _auth: User | None = Depends(require_admin_or_pages_key),
    db: AsyncSession = Depends(get_db),
):
    page = await _get_page_with_blocks(page_id, db)

    block = next((b for b in page.blocks if b.id == block_id), None)
    if block is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bloc non trouvé")

    page.blocks.remove(block)
    await db.delete(block)
    _normalize_block_numbers(page)
    page.updated_at = datetime.now(UTC)

    await db.commit()

    page = await _get_page_with_blocks(page_id, db)
    return _build_admin_page_out(page)

"""The VEAF flights list (« Archer »…), a setting global to the website: the admin adds, renames, removes and orders
the flights; the contact card of the campaign map offers them for its callsign."""

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_admin
from app.database import get_db
from app.models.campaign_control import VeafFlight
from app.models.user import User
from app.schemas.campaign_control import VeafFlightIn, VeafFlightListOut, VeafFlightOrderIn, VeafFlightOut

router = APIRouter(prefix="/admin/veaf-flights", tags=["admin-veaf-flights"])

_DUPLICATE = "Un vol porte déjà ce nom"


async def _ordered(db: AsyncSession) -> list[VeafFlight]:
    return list((await db.execute(select(VeafFlight).order_by(VeafFlight.position, VeafFlight.id))).scalars().all())


@router.get("", response_model=VeafFlightListOut)
async def list_flights(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    total = (await db.execute(select(func.count()).select_from(VeafFlight))).scalar_one()
    query = select(VeafFlight).order_by(VeafFlight.position, VeafFlight.id).offset(skip).limit(limit)
    flights = (await db.execute(query)).scalars().all()
    return VeafFlightListOut(items=[VeafFlightOut.model_validate(f) for f in flights], total=total)


@router.post("", response_model=VeafFlightOut, status_code=status.HTTP_201_CREATED)
async def create_flight(data: VeafFlightIn, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    # A new flight goes at the end of the list
    last = (await db.execute(select(func.max(VeafFlight.position)))).scalar_one_or_none()
    flight = VeafFlight(name=data.name, aircraft_types=data.aircraft_types, position=(last or 0) + 1)
    db.add(flight)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_DUPLICATE) from exc
    await db.refresh(flight)
    return VeafFlightOut.model_validate(flight)


@router.put("/order", response_model=VeafFlightListOut)
async def reorder_flights(
    data: VeafFlightOrderIn, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    """Set the order: `ids` holds every flight once, first to last."""
    flights = {f.id: f for f in await _ordered(db)}
    if sorted(data.ids) != sorted(flights):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="La liste doit citer chaque vol une fois"
        )
    for position, flight_id in enumerate(data.ids, start=1):
        flights[flight_id].position = position
    await db.commit()
    ordered = await _ordered(db)
    return VeafFlightListOut(items=[VeafFlightOut.model_validate(f) for f in ordered], total=len(ordered))


@router.put("/{flight_id}", response_model=VeafFlightOut)
async def update_flight(
    flight_id: int, data: VeafFlightIn, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)
):
    flight = await db.get(VeafFlight, flight_id)
    if flight is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vol introuvable")
    flight.name, flight.aircraft_types = data.name, data.aircraft_types
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_DUPLICATE) from exc
    await db.refresh(flight)
    return VeafFlightOut.model_validate(flight)


@router.delete("/{flight_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_flight(flight_id: int, user: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    flight = await db.get(VeafFlight, flight_id)
    if flight is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Vol introuvable")
    await db.delete(flight)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)

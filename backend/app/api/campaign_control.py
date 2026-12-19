"""What the controllers keep about a campaign (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part C): the zones they draw, the
contact cards of the pilots and their private notes, and the VEAF flights list the cards offer.

Rights: the controller and the game master write; the base pilots and up read the zones; everyone who sees an
aircraft reads its callsign; the mission, the zone and the parameters are read by the controllers and the game master;
a note by its writer only.

On a server's map (no campaign), the zones have a side, and the controllers leave tactical notes the side's players read
here and on their F10 map (VMCT FEAT-SITAC-LIVE-FEEDBACK). The controllers and the game master choose the side they read;
a pilot reads the one of his slot (VMCT FEAT-SITAC-PILOT-SIDE-BY-SLOT, `server_side`).
"""

import asyncio
import logging
import time
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.campaign import server_side
from app.auth.dependencies import get_user_if_token
from app.database import get_db
from app.models.campaign_control import (
    CampaignContactCard,
    CampaignContactNote,
    CampaignMapNote,
    CampaignZone,
    VeafFlight,
)
from app.models.user import User
from app.schemas.campaign_control import (
    CampaignZoneIn,
    CampaignZoneListOut,
    CampaignZoneOut,
    ContactCardIn,
    ContactCardKey,
    ContactCardListOut,
    ContactCardOut,
    ContactNoteIn,
    ContactRespawnIn,
    MapNoteIn,
    MapNoteListOut,
    MapNoteOut,
    Side,
    VeafFlightListOut,
    VeafFlightOut,
)
from app.services import dcsbot as dcsbot_service
from app.services import sitac_objects
from app.services.sitac_objects import card_data, note_data, zone_data
from app.services.campaign_view import action_role, view_for
from app.services.dcsbot import CampaignBotError
from app.services.discord_role_sync import ROLE_CAMPAIGN_CONTROLLER, ROLE_CAMPAIGN_GAMEMASTER

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/campaign-control", tags=["campaign-control"])

# The fields a controller sets and every controller shares; the callsign is read by everyone
SHARED_FIELDS = ("callsign", "mission", "zone", "report_distance", "coord_format", "show_circle")

# A save may leave any of them out: it stays as it is, for what another controller just set by hand (VMCT
# FEAT-SITAC-CARD-COMMON-SETTINGS), or for a field the saving controller hides on his sheet (FEAT-SITAC-CARD-CONTENT)


def is_controller(user: User | None) -> bool:
    """True for the controller and the game master: they write the zones and the cards and read their details."""
    return user is not None and (user.has_role(ROLE_CAMPAIGN_CONTROLLER) or user.has_role(ROLE_CAMPAIGN_GAMEMASTER))


def _require_controller(user: User | None) -> User:
    if user is None or not is_controller(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "controller_needed"})
    return user


def _bad_request(reason: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail={"reason": reason})


@router.get("/flights", response_model=VeafFlightListOut)
async def list_flights(db: AsyncSession = Depends(get_db)):
    """The VEAF flights list, in the admin's order: public, the names are no secret."""
    flights = (await db.execute(select(VeafFlight).order_by(VeafFlight.position, VeafFlight.id))).scalars().all()
    return VeafFlightListOut(items=[VeafFlightOut.model_validate(f) for f in flights], total=len(flights))


# ----------------------------------------------------------------------------------------------------------------------
# Zones
# ----------------------------------------------------------------------------------------------------------------------


async def _require_reader(key: str, user: User | None) -> None:
    """Base pilots and up read what the controllers draw; a visitor does not."""
    if view_for(user, private=await dcsbot_service.campaign_is_private(key)) == "public":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail={"reason": "advanced_needed"})


@router.get("/zones", response_model=CampaignZoneListOut)
async def list_zones(
    key: str = Query(min_length=1, max_length=255),
    side: Side | None = None,
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    """The zones of a campaign; on a server's map, those of `side`, or of the user's own without it."""
    await _require_reader(key, user)
    wanted = [CampaignZone.campaign_key == key]
    asked = await server_side(key, side, user, db)
    if asked is not None:
        wanted.append(CampaignZone.side == asked)
    zones = (await db.execute(select(CampaignZone).where(*wanted).order_by(CampaignZone.id))).scalars().all()
    return CampaignZoneListOut(zones=[CampaignZoneOut.model_validate(z) for z in zones])


@router.post("/zones", response_model=CampaignZoneOut, status_code=status.HTTP_201_CREATED)
async def create_zone(
    data: CampaignZoneIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)
):
    author = _require_controller(user)
    try:
        geometry = data.checked_geometry()
    except ValueError as exc:
        raise _bad_request("bad_geometry") from exc
    zone = CampaignZone(
        campaign_key=data.key,
        side=await server_side(data.key, data.side, user, db),
        name=data.name,
        shape=data.shape,
        geometry=geometry,
        created_by_nickname=author.nickname,
    )
    db.add(zone)
    await db.commit()
    await db.refresh(zone)
    sitac_objects.changed(zone.campaign_key, "zone", "create", zone.id, zone_data(zone), author.nickname)
    return CampaignZoneOut.model_validate(zone)


async def _zone(db: AsyncSession, zone_id: int, key: str) -> CampaignZone:
    zone = await db.get(CampaignZone, zone_id)
    if zone is None or zone.campaign_key != key:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail={"reason": "unknown_zone"})
    return zone


@router.put("/zones/{zone_id}", response_model=CampaignZoneOut)
async def update_zone(
    zone_id: int,
    data: CampaignZoneIn,
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    """Rename or move a zone: the whole zone is sent again."""
    author = _require_controller(user)
    zone = await _zone(db, zone_id, data.key)
    try:
        geometry = data.checked_geometry()
    except ValueError as exc:
        raise _bad_request("bad_geometry") from exc
    zone.name, zone.shape, zone.geometry, zone.updated_at = data.name, data.shape, geometry, datetime.now(UTC)
    await db.commit()
    await db.refresh(zone)
    sitac_objects.changed(zone.campaign_key, "zone", "update", zone.id, zone_data(zone), author.nickname)
    return CampaignZoneOut.model_validate(zone)


@router.delete("/zones/{zone_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_zone(
    zone_id: int,
    key: str = Query(min_length=1, max_length=255),
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    author = _require_controller(user)
    await db.delete(await _zone(db, zone_id, key))
    await db.commit()
    sitac_objects.changed(key, "zone", "delete", zone_id, None, author.nickname)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ----------------------------------------------------------------------------------------------------------------------
# Tactical notes of a server's map
# ----------------------------------------------------------------------------------------------------------------------

# Notes of one side on one theatre; the bot takes both sides' in one set of 100
MAX_NOTES_PER_SIDE = 50

# A write and its push go one at a time: the bot gets whole sets, and the last one it gets must be the last one written
_notes_lock = asyncio.Lock()

# The sets the bot could not be given (server key, theatre), with the user and the role to send them as and when they were
# last tried: the bot draws its own copy again at each mission start, so a note deleted here would come back for ever.
# The next read of the notes, which each open page does every 10 s, sends them again (one uvicorn worker: see dcsbot.py)
RETRY_SECONDS = 30.0
_unsent: dict[tuple[str, str], tuple[str, str, float]] = {}


def _require_server(key: str) -> None:
    """A campaign has its own tasks (`_task`): the notes are a server map's."""
    if dcsbot_service.server_of_key(key) is None:
        raise _bad_request("server_only")


async def _map_notes(db: AsyncSession, key: str, theatre: str, side: str | None = None) -> list[CampaignMapNote]:
    wanted = [CampaignMapNote.campaign_key == key, CampaignMapNote.theatre == theatre]
    if side is not None:
        wanted.append(CampaignMapNote.side == side)
    return list((await db.execute(select(CampaignMapNote).where(*wanted).order_by(CampaignMapNote.id))).scalars())


async def _push_map_notes(db: AsyncSession, key: str, theatre: str, nickname: str, role: str) -> bool:
    """Hand the bot the notes of both sides for the F10 map. False when no mission drew them: the notes are kept here
    all the same, and a set the bot did not take is sent again (`_unsent`)."""
    notes = [
        {
            "id": str(n.id),
            "side": n.side,
            "kind": n.kind,
            "text": n.text,
            "author": n.author_nickname[:100],
            "lat": n.lat,
            "lon": n.lon,
        }
        for n in await _map_notes(db, key, theatre)
    ]
    try:
        drawn = await dcsbot_service.push_server_notes(key, nickname, role, theatre, notes)
    except CampaignBotError as exc:
        logger.warning("The tactical notes of %s did not reach the bot: %s", key, exc.reason)
        _unsent[(key, theatre)] = (nickname, role, time.monotonic())
        return False
    _unsent.pop((key, theatre), None)
    return drawn


async def _push_unsent(db: AsyncSession, key: str, theatre: str) -> None:
    waiting = _unsent.get((key, theatre))
    if waiting is None or time.monotonic() - waiting[2] < RETRY_SECONDS or _notes_lock.locked():
        return
    async with _notes_lock:
        await _push_map_notes(db, key, theatre, waiting[0], waiting[1])


async def _notes_answer(db: AsyncSession, key: str, theatre: str, side: str, user: User) -> MapNoteListOut:
    role = action_role(user, private=await dcsbot_service.campaign_is_private(key)) or ""
    drawn = await _push_map_notes(db, key, theatre, user.nickname, role)
    notes = await _map_notes(db, key, theatre, side)
    return MapNoteListOut(notes=[MapNoteOut.model_validate(n) for n in notes], drawn=drawn)


@router.get("/map-notes", response_model=MapNoteListOut)
async def list_map_notes(
    key: str = Query(min_length=1, max_length=255),
    theatre: str = Query(min_length=1, max_length=64),
    side: Side | None = None,
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    """The notes of a side on a server and a theatre, for its pilots and controllers; of the user's own side when he
    names none."""
    _require_server(key)
    await _require_reader(key, user)
    own = await server_side(key, side, user, db)
    await _push_unsent(db, key, theatre)
    return MapNoteListOut(notes=[MapNoteOut.model_validate(n) for n in await _map_notes(db, key, theatre, own)])


@router.post("/map-notes", response_model=MapNoteListOut, status_code=status.HTTP_201_CREATED)
async def create_map_note(
    data: MapNoteIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)
):
    author = _require_controller(user)
    _require_server(data.key)
    async with _notes_lock:
        if len(await _map_notes(db, data.key, data.theatre, data.side)) >= MAX_NOTES_PER_SIDE:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"reason": "too_many_notes"})
        fields = data.model_dump(exclude={"key"})
        note = CampaignMapNote(campaign_key=data.key, author_nickname=author.nickname, **fields)
        db.add(note)
        await db.commit()
        sitac_objects.changed(data.key, "note", "create", note.id, note_data(note), author.nickname)
        return await _notes_answer(db, data.key, data.theatre, data.side, author)


async def _map_note(db: AsyncSession, note_id: int, key: str) -> CampaignMapNote:
    note = await db.get(CampaignMapNote, note_id)
    if note is None or note.campaign_key != key:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail={"reason": "unknown_note"})
    return note


@router.put("/map-notes/{note_id}", response_model=MapNoteListOut)
async def update_map_note(
    note_id: int,
    data: MapNoteIn,
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    """Change or move a note, whoever wrote it: its side and its theatre stay."""
    writer = _require_controller(user)
    async with _notes_lock:
        note = await _map_note(db, note_id, data.key)
        note.kind, note.text, note.lat, note.lon = data.kind, data.text, data.lat, data.lon
        note.author_nickname, note.updated_at = writer.nickname, datetime.now(UTC)
        theatre, side = note.theatre, note.side
        await db.commit()
        sitac_objects.changed(data.key, "note", "update", note.id, note_data(note), writer.nickname)
        return await _notes_answer(db, data.key, theatre, side, writer)


@router.delete("/map-notes/{note_id}", response_model=MapNoteListOut)
async def delete_map_note(
    note_id: int,
    key: str = Query(min_length=1, max_length=255),
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    writer = _require_controller(user)
    async with _notes_lock:
        note = await _map_note(db, note_id, key)
        theatre, side = note.theatre, note.side
        await db.delete(note)
        await db.commit()
        sitac_objects.changed(key, "note", "delete", note_id, None, writer.nickname)
        return await _notes_answer(db, key, theatre, side, writer)


# ----------------------------------------------------------------------------------------------------------------------
# Contact cards
# ----------------------------------------------------------------------------------------------------------------------


def _card_out(card: CampaignContactCard, controller: bool, note: str | None) -> ContactCardOut:
    out = ContactCardOut(
        player_name=card.player_name, spawned_at=card.spawned_at, callsign=card.callsign, superseded=card.superseded
    )
    if controller:
        for field in SHARED_FIELDS:
            setattr(out, field, getattr(card, field))
        out.note = note
    return out


async def _forget_earlier_runs(db: AsyncSession, key: str, started: int) -> bool:
    """A mission restart clears every card of the campaign: the cards of an earlier run go on the first write of the
    new one. Only earlier runs: a page left open on the old run never deletes the new one's cards. True when some
    went."""
    result = await db.execute(
        delete(CampaignContactCard).where(
            CampaignContactCard.campaign_key == key, CampaignContactCard.started < started
        )
    )
    return bool(result.rowcount)


def _record_cards(key: str, started: int, cleared: bool, cards: list[CampaignContactCard], by: str) -> None:
    """The cards a write changed, for the SITAC's recording (after the commit)."""
    if cleared:
        sitac_objects.changed(key, "card", "clear_before", None, {"started": started}, by)
    for card in cards:
        sitac_objects.changed(key, "card", "update", card.id, card_data(card), by)


async def _card(db: AsyncSession, data: ContactCardKey, spawned_at: int | None = None) -> CampaignContactCard | None:
    return (
        await db.execute(
            select(CampaignContactCard).where(
                CampaignContactCard.campaign_key == data.key,
                CampaignContactCard.started == data.started,
                CampaignContactCard.player_name == data.player_name,
                CampaignContactCard.spawned_at == (data.spawned_at if spawned_at is None else spawned_at),
            )
        )
    ).scalar_one_or_none()


async def _note(db: AsyncSession, card_id: int, user_id: int) -> CampaignContactNote | None:
    return (
        await db.execute(
            select(CampaignContactNote).where(
                CampaignContactNote.card_id == card_id, CampaignContactNote.user_id == user_id
            )
        )
    ).scalar_one_or_none()


def _new_card(data: ContactCardKey, author: User, spawned_at: int | None = None) -> CampaignContactCard:
    return CampaignContactCard(
        campaign_key=data.key,
        started=data.started,
        player_name=data.player_name,
        spawned_at=data.spawned_at if spawned_at is None else spawned_at,
        updated_by_nickname=author.nickname,
    )


@router.get("/cards", response_model=ContactCardListOut)
async def list_cards(
    key: str = Query(min_length=1, max_length=255),
    started: int = Query(),
    user: User | None = Depends(get_user_if_token),
    db: AsyncSession = Depends(get_db),
):
    """The cards of the mission run `started`, in the reader's view; the cards of another run are not served."""
    controller = is_controller(user)
    cards = (
        (
            await db.execute(
                select(CampaignContactCard)
                .where(CampaignContactCard.campaign_key == key, CampaignContactCard.started == started)
                .order_by(CampaignContactCard.player_name, CampaignContactCard.spawned_at)
            )
        )
        .scalars()
        .all()
    )
    notes: dict[int, str] = {}
    if controller and user is not None and cards:
        rows = await db.execute(
            select(CampaignContactNote.card_id, CampaignContactNote.text).where(
                CampaignContactNote.user_id == user.id, CampaignContactNote.card_id.in_([c.id for c in cards])
            )
        )
        notes = dict(rows.tuples().all())
    return ContactCardListOut(started=started, cards=[_card_out(c, controller, notes.get(c.id)) for c in cards])


@router.put("/cards", response_model=ContactCardOut)
async def save_card(
    data: ContactCardIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)
):
    """Create or replace the shared fields of a card; a field the body does not name stays as it is."""
    author = _require_controller(user)
    cleared = await _forget_earlier_runs(db, data.key, data.started)
    card = await _card(db, data)
    if card is None:
        card = _new_card(data, author)
        db.add(card)
    for field in SHARED_FIELDS:
        if field in data.model_fields_set:
            setattr(card, field, getattr(data, field))
    card.updated_by_nickname, card.updated_at = author.nickname, datetime.now(UTC)
    await db.commit()
    await db.refresh(card)
    _record_cards(data.key, data.started, cleared, [card], author.nickname)
    note = await _note(db, card.id, author.id)
    return _card_out(card, True, note.text if note else None)


@router.put("/notes", response_model=ContactCardOut)
async def save_note(
    data: ContactNoteIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)
):
    """Write the reader's own notes on a card (created empty when missing); empty notes are deleted."""
    author = _require_controller(user)
    cleared = await _forget_earlier_runs(db, data.key, data.started)
    card = await _card(db, data)
    created = card is None
    if card is None:
        card = _new_card(data, author)
        db.add(card)
        await db.flush()
    note = await _note(db, card.id, author.id)
    text = data.text.strip()
    if not text:
        if note is not None:
            await db.delete(note)
        note = None
    elif note is None:
        note = CampaignContactNote(card_id=card.id, user_id=author.id, text=text)
        db.add(note)
    else:
        note.text = text
    await db.commit()
    await db.refresh(card)
    # the notes are their writer's alone: only a card they made appear is recorded
    _record_cards(data.key, data.started, cleared, [card] if created else [], author.nickname)
    return _card_out(card, True, text or None)


@router.post("/respawn", response_model=ContactCardOut)
async def answer_respawn(
    data: ContactRespawnIn, user: User | None = Depends(get_user_if_token), db: AsyncSession = Depends(get_db)
):
    """« <callsign> a respawn : reprendre sa fiche ou repartir de zéro ? »

    The shared fields follow the first controller who answers, for all: a later answer finds the new card already
    there and leaves it. Each controller answers for their own notes: kept, they move to the new card; else they go.
    Any answer settles the question (the old card superseded), also when the new card was written before it.
    """
    author = _require_controller(user)
    if data.to_spawned_at <= data.from_spawned_at:
        raise _bad_request("respawn_not_later")
    key = ContactCardKey(
        key=data.key, started=data.started, player_name=data.player_name, spawned_at=data.from_spawned_at
    )
    old = await _card(db, key)
    if old is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail={"reason": "unknown_card"})
    new = await _card(db, key, data.to_spawned_at)
    if new is None:
        new = _new_card(key, author, data.to_spawned_at)
        if data.keep:
            for field in SHARED_FIELDS:
                setattr(new, field, getattr(old, field))
        db.add(new)
        try:
            await db.flush()
        except IntegrityError:
            # Another controller answered first: their answer holds for the shared fields
            await db.rollback()
            old = await _card(db, key)
            new = await _card(db, key, data.to_spawned_at)
            if old is None or new is None:
                raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"reason": "respawn_conflict"})
    old.superseded = True
    note = await _note(db, old.id, author.id)
    kept: str | None = None
    if note is not None:
        if data.keep:
            target = await _note(db, new.id, author.id)
            if target is None:
                db.add(CampaignContactNote(card_id=new.id, user_id=author.id, text=note.text))
                kept = note.text
            else:
                kept = target.text
        await db.delete(note)
    else:
        target = await _note(db, new.id, author.id)
        kept = target.text if target else None
    await db.commit()
    await db.refresh(new)
    await db.refresh(old)
    _record_cards(data.key, data.started, False, [old, new], author.nickname)
    return _card_out(new, True, kept)

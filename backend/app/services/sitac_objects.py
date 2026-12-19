"""The SITAC's own objects as a recording keeps them (VMCT FEAT-SITAC-FLIGHT-RECORDING D11): the zones the controllers
draw, the tactical notes (the tasks), the contact cards and their callsigns.

The controllers' private notes on a card are never recorded: only their writer reads them.
The routes that change an object call `changed` after their commit; the recorder, when one runs, writes it with who
made the change and when.
"""

import logging

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.campaign_control import CampaignContactCard, CampaignMapNote, CampaignZone

logger = logging.getLogger(__name__)

CARD_FIELDS = ("callsign", "mission", "zone", "report_distance", "coord_format", "show_circle", "superseded")


def zone_data(zone: CampaignZone) -> dict:
    return {
        "id": zone.id,
        "key": zone.campaign_key,
        "side": zone.side,
        "name": zone.name,
        "shape": zone.shape,
        "geometry": zone.geometry,
        "by": zone.created_by_nickname,
    }


def note_data(note: CampaignMapNote) -> dict:
    return {
        "id": note.id,
        "key": note.campaign_key,
        "theatre": note.theatre,
        "side": note.side,
        "kind": note.kind,
        "lat": note.lat,
        "lon": note.lon,
        "text": note.text,
        "by": note.author_nickname,
    }


def card_data(card: CampaignContactCard) -> dict:
    data = {
        "id": card.id,
        "key": card.campaign_key,
        "started": card.started,
        "player_name": card.player_name,
        "spawned_at": card.spawned_at,
        "by": card.updated_by_nickname,
    }
    data.update({field: getattr(card, field) for field in CARD_FIELDS})
    return data


async def load_objects(db: AsyncSession, keys: list[str]) -> dict:
    """The objects of the SITAC keys of a server as they are now: `{"zones", "notes", "cards"}`."""
    if not keys:
        return {"zones": [], "notes": [], "cards": []}
    zones = (await db.execute(select(CampaignZone).where(CampaignZone.campaign_key.in_(keys)))).scalars()
    notes = (await db.execute(select(CampaignMapNote).where(CampaignMapNote.campaign_key.in_(keys)))).scalars()
    cards = (
        await db.execute(select(CampaignContactCard).where(CampaignContactCard.campaign_key.in_(keys)))
    ).scalars()
    return {
        "zones": [zone_data(z) for z in sorted(zones, key=lambda z: z.id)],
        "notes": [note_data(n) for n in sorted(notes, key=lambda n: n.id)],
        "cards": [card_data(c) for c in sorted(cards, key=lambda c: c.id)],
    }


def changed(key: str, obj: str, op: str, object_id: int | None, data: dict | None, by: str | None) -> None:
    """One object of the SITAC *key* changed: `obj` is `zone`, `note` or `card`; `op` `create`, `update`, `delete`, or
    `clear_before` (the cards of the mission runs before `data["started"]`). Never raises: a recording never breaks the
    SITAC."""
    from app.services.sitac_recorder import get_recorder

    recorder = get_recorder()
    if recorder is None:
        return
    try:
        recorder.object_changed(key, obj, op, object_id, data, by)
    except Exception:
        logger.exception("SITAC recording: the change of a %s of %s was not recorded", obj, key)

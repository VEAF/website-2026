"""The recorded SRS radio copied into a SITAC recording when it is saved (VMCT FEAT-SITAC-FLIGHT-RECORDING D14).

The gateway keeps its recordings 30 days; the copy in the recording's folder outlives them. One Ogg Opus track per side,
every frequency mixed, as for the Tacview download (`replay_radio.SIDES`: the neutral transmissions go in both). A
period longer than the gateway mixes at once (`srs_gateway.MAX_MIX_S`) is copied in parts. Second n of a part is the
real time `since` + n, the clock of the frames' `t`; the manifest lists the parts.

Beside the tracks, `radio/transmissions.json` lists who spoke and when (the gateway's index, without the audio): the
player lights the aircraft that speaks (ticket 03).
"""

import asyncio
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from app.models.sitac_recording import SitacRecording
from app.services import sitac_store, srs_gateway
from app.services.replay_radio import SIDES, Segment

if TYPE_CHECKING:
    from app.services.sitac_recorder import Recorder

logger = logging.getLogger(__name__)

#: who spoke and when, beside the tracks
TRANSMISSIONS = f"{sitac_store.RADIO}/transmissions.json"
#: what the player needs of a transmission of the gateway's index
TRANSMISSION_FIELDS = (
    "id",
    "started_at",
    "ended_at",
    "frequency_mhz",
    "modulation",
    "coalition",
    "sender",
    "unit",
    "kind",
)


#: a transmission lasts at most this long (the gateway's `max_transmission_s`): one that began this much before a part
#: may still be heard in it
LONGEST_TRANSMISSION_S = 300.0


def part_segment(start: datetime, end: datetime) -> tuple[float, list[Segment]]:
    """`(length, segments)` of the mix of one part: second n is the real time *start* + n. A transmission that began
    before *start* and goes on into the part is heard from 0, as the gateway's period mix did."""
    reach = timedelta(seconds=LONGEST_TRANSMISSION_S)
    return (end - start).total_seconds(), [Segment(start - reach, end, -LONGEST_TRANSMISSION_S)]


def parts(since: datetime, until: datetime) -> list[tuple[datetime, datetime]]:
    """The period cut in pieces the gateway mixes at once."""
    out = []
    start = since
    step = timedelta(seconds=srs_gateway.MAX_MIX_S)
    while start < until:
        end = min(until, start + step)
        out.append((start, end))
        start = end
    return out


async def srs_port(bot_name: str | None) -> int | str:
    servers = await srs_gateway.srs_servers()
    if servers is None:
        return "Le bot ne répond pas : serveur SRS inconnu."
    for server in servers:
        if server["name"] == bot_name:
            return server["srs_port"]
    return "Le serveur est arrêté ou n'a pas de SRS : serveur SRS inconnu."


async def copy(recorder: "Recorder", recording_id: int) -> None:
    """Copy the radio of a saved recording's period into its folder, and say in its row and manifest what was done."""
    async with recorder.session_factory() as db:
        row = await db.get(SitacRecording, recording_id)
        if row is None or row.ended_at is None:
            return
        folder = recorder.recording_folder(row.folder)
        since, until = _aware(row.started_at), _aware(row.ended_at)
        manifest = sitac_store.read_manifest(folder) or {}
        bot_name = (manifest.get("server") or {}).get("dcsbot_name")
        try:
            status, note, tracks = await _fetch(folder, bot_name, since, until)
        except Exception:
            # a stream cut, the bot down: the row says so, and a restart does not try again forever
            logger.exception("SITAC recording %s: the radio copy failed", recording_id)
            status, note, tracks = "failed", "La copie de la radio a échoué.", []
        row.radio_status, row.radio_note = status, note
        row.size_bytes = await asyncio.to_thread(sitac_store.folder_size, folder)
        await db.commit()
    if manifest:
        manifest["radio"] = tracks
        manifest.pop("format", None)
        manifest.pop("version", None)
        sitac_store.write_manifest(folder, manifest)
    logger.info("SITAC recording %s: radio %s %s", recording_id, status, note or "")


async def _fetch(folder, bot_name: str | None, since: datetime, until: datetime) -> tuple[str, str | None, list[dict]]:
    if not srs_gateway.is_enabled():
        return "none", "La passerelle SRS n'est pas configurée sur ce site.", []
    port = await srs_port(bot_name)
    if isinstance(port, str):
        return "failed", port, []
    try:
        transmissions = await srs_gateway.recorded_transmissions(port, since, until)
    except srs_gateway.RecordingError as exc:
        return "failed", exc.reason, []
    if transmissions is None:
        return "none", "La radio de ce serveur n'est pas enregistrée.", []
    tracks: list[dict] = []
    (folder / sitac_store.RADIO).mkdir(parents=True, exist_ok=True)
    for side, _label, coalitions in SIDES:
        if not any(t.get("coalition") in coalitions for t in transmissions):
            continue
        for index, (start, end) in enumerate(parts(since, until)):
            name = f"{sitac_store.RADIO}/{side}-{index:02d}.ogg"
            try:
                length, segments = part_segment(start, end)
                # Ogg Opus, the default: the browser plays these copies
                mix = await srs_gateway.open_mix(port, length, segments, coalitions)
            except srs_gateway.RecordingError as exc:
                return "failed", exc.reason, tracks
            try:
                with open(folder / name, "wb") as out:
                    async for chunk in mix.body():
                        # in a thread: a slow disk never holds the event loop, nor a viewer
                        await asyncio.to_thread(out.write, chunk)
            except BaseException:
                # no half track left in the folder
                (folder / name).unlink(missing_ok=True)
                raise
            finally:
                await mix.aclose()
            tracks.append({"side": side, "file": name, "since": sitac_store.iso(start), "until": sitac_store.iso(end)})
    if not tracks:
        return "none", "Aucune émission radio pendant cet enregistrement.", []
    index = [{k: t.get(k) for k in TRANSMISSION_FIELDS} for t in transmissions]
    await asyncio.to_thread(
        (folder / TRANSMISSIONS).write_text, json.dumps(index, ensure_ascii=False), encoding="utf-8"
    )
    return "saved", None, tracks


def _aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)

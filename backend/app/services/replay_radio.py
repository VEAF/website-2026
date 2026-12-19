"""The recorded SRS radio inside a Tacview download (VEAF/VEAF-Servers#59, « la radio dans le Tacview »).

The download becomes a zip: the `.acmi` as before (whole file or one flight), then one Ogg Opus track per side, every
frequency mixed, made by the SRS gateway over exactly the period of the file. Without radio (gateway not configured,
server not recorded, nothing said), the download stays the plain `.acmi`, and the page says why.

How the tracks line up in Tacview
---------------------------------

Tacview places a media file by a time stamp in its name, `YYYYMMDDTHHMMSSZ`: the file starts playing at that moment
*of the telemetry* (Tacview doc, « Synchronized Audio/Video Playback », « Sync by Timestamp »). The telemetry's clock is
the `.acmi`'s `ReferenceTime` plus each frame's offset: for DCS, the mission's date and time, not the real one.
The radio is recorded on the real clock. The `.acmi` header gives both: `RecordingTime` is the real time of its
offset 0 (the bot indexes it as `recording_time`), `ReferenceTime` the mission time of that same offset.

So for a file whose offset 0 shows the mission time D0 and happened at the real time R0:

* the track is named with N = D0 rounded up to the second (the name holds whole seconds only);
* it is mixed from the real time R0 + (N - D0): its 0:00 is the frame Tacview shows at N.

A flight alone is cut by the bot (`core/tacview/transfer.py`): from 10 s before the aircraft appears to 10 s after it
disappears, offsets rebased on the cut's start, and `ReferenceTime` moved by the whole seconds of that start, printed
to the second (`core/tacview/acmi.py`, `_trim_emit`). The same rule is applied here to find D0 and R0 of the cut.

Assumed, to be checked in Tacview: the mission runs at the real pace (no pause, no time acceleration) during the file.
"""

import io
import logging
import re
import zipfile
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from app.auth.permissions import can_listen_radio
from app.models.user import User
from app.services import srs_gateway

logger = logging.getLogger(__name__)

#: the bot cuts a flight from this many seconds before the aircraft appears to as many after it disappears
FLIGHT_MARGIN_S = 10.0

#: one track per side, every frequency mixed; the neutral transmissions (gateway messages, spectators) are heard by
#: everyone at VEAF (coalition security is off on the SRS servers), so they go in both
SIDES: tuple[tuple[str, str, tuple[int, ...]], ...] = (
    ("blue", "bleus", (2, 0)),
    ("red", "rouges", (1, 0)),
)

NO_GATEWAY = "La radio enregistrée n'est pas disponible sur ce site."


@dataclass
class RadioTrack:
    side: str  # "blue" or "red"
    label: str  # "bleus" or "rouges"
    coalitions: tuple[int, ...]
    transmissions: int
    filename: str


@dataclass
class RadioPlan:
    """What radio a download carries: `tracks` empty means none, and `reason` says why."""

    reason: str | None = None
    srs_port: int | None = None
    since: datetime | None = None
    until: datetime | None = None
    # the telemetry time (mission clock) the tracks start at, the stamp of their names
    starts_at: datetime | None = None
    tracks: list[RadioTrack] = field(default_factory=list)


def _parse_time(value: object) -> datetime | None:
    """A bot time (naive ISO in UTC, or with an offset) as an aware datetime; None if absent or unreadable."""
    if not isinstance(value, str) or not value:
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def _ceil_second(moment: datetime) -> datetime:
    whole = moment.replace(microsecond=0)
    return whole if whole == moment else whole + timedelta(seconds=1)


def stamp(moment: datetime) -> str:
    """Tacview's time stamp for a media file name."""
    return moment.astimezone(UTC).strftime("%Y%m%dT%H%M%SZ")


def period_of(recording: dict, flight: dict | None) -> tuple[datetime, datetime, datetime] | str:
    """`(since, until, starts_at)` of the radio of a file, or the reason there is none.

    *recording* is the bot's recording row; *flight* the aircraft row of a « Mon vol seul », None for the whole file.
    """
    reference = _parse_time(recording.get("reference_time"))
    real = _parse_time(recording.get("recording_time"))
    if reference is None or real is None:
        return "Ce fichier Tacview ne dit pas à quelle heure il a été enregistré : impossible d'y caler la radio."
    duration = float(recording.get("duration") or 0)
    if flight is None:
        start, end = 0.0, duration
        shown = reference
    else:
        start = max(float(flight.get("created_offset") or 0) - FLIGHT_MARGIN_S, 0.0)
        end = float(flight.get("deleted_offset") or 0) + FLIGHT_MARGIN_S
        if duration > 0:
            end = min(end, duration)
        # the bot's cut: ReferenceTime + whole seconds of the start, printed to the second
        shown = (reference + timedelta(seconds=int(start))).replace(microsecond=0)
    starts_at = _ceil_second(shown)
    since = real + timedelta(seconds=start) + (starts_at - shown)
    until = real + timedelta(seconds=end)
    if until <= since:
        return "Ce fichier est trop court pour y joindre la radio."
    if (until - since).total_seconds() > srs_gateway.MAX_MIX_S:
        hours = srs_gateway.MAX_MIX_S // 3600
        return f"Ce fichier dure plus de {hours} heures, la limite de la radio enregistrée : prends un vol seul."
    return since, until, starts_at


async def _srs_server(server_name: object) -> dict | str:
    """The bot server as the radio page reads it (`srs_port` from its SRS extension, `private`), or the reason it is
    unknown."""
    servers = await srs_gateway.srs_servers()
    if servers is None:
        return "Le bot ne répond pas : impossible de trouver le serveur SRS de ce serveur."
    for server in servers:
        if server["name"] == server_name:
            return server
    return "Ce serveur est arrêté, ou n'a pas de SRS : son serveur SRS est inconnu pour l'instant."


async def plan(user: User, recording: dict, flight: dict | None) -> RadioPlan:
    """The radio a download of *recording* (or of one *flight* of it) carries for *user*. Never raises.

    The recorded radio is the live radio, later: who may not hear a server live (`can_listen_radio`, a guest given
    ROLE_REPLAYS_ALL on a private server) does not get its recording either.
    """
    if not srs_gateway.is_enabled():
        return RadioPlan(reason=NO_GATEWAY)
    period = period_of(recording, flight)
    if isinstance(period, str):
        return RadioPlan(reason=period)
    since, until, starts_at = period
    server = await _srs_server(recording.get("server_name"))
    if isinstance(server, str):
        return RadioPlan(reason=server)
    if not can_listen_radio(user, private=server["private"]):
        return RadioPlan(reason="Ton compte n'a pas le droit d'écouter la radio de ce serveur.")
    port = server["srs_port"]
    try:
        transmissions = await srs_gateway.recorded_transmissions(port, since, until)
    except srs_gateway.RecordingError as exc:
        return RadioPlan(reason=exc.reason)
    if transmissions is None:
        return RadioPlan(reason="La radio de ce serveur n'est pas enregistrée.")
    found = RadioPlan(srs_port=port, since=since, until=until, starts_at=starts_at)
    for side, label, coalitions in SIDES:
        count = sum(1 for t in transmissions if t.get("coalition") in coalitions)
        if count:
            filename = f"Radio {label} {stamp(starts_at)}.ogg"
            found.tracks.append(RadioTrack(side, label, coalitions, count, filename))
    if not found.tracks:
        found.reason = "Aucune émission radio enregistrée pendant ce fichier (la radio est gardée 30 jours)."
    return found


# --------------------------------------------------------------------------- the zip, streamed


class _Sink(io.RawIOBase):
    """Where zipfile writes: bytes kept until the response takes them. Not seekable, so zipfile writes each entry's
    sizes after its data (data descriptor), and the zip never needs to be held whole."""

    def __init__(self):
        super().__init__()
        self._buffer = bytearray()

    def writable(self) -> bool:
        return True

    def write(self, data) -> int:
        self._buffer += data
        return len(data)

    def take(self) -> bytes:
        out = bytes(self._buffer)
        self._buffer.clear()
        return out


_FILENAME = re.compile(r'filename="([^"]+)"')


def acmi_name(content_disposition: str | None, fallback: str) -> str:
    """The file name the bot gives the `.acmi`, else *fallback*; never a path."""
    match = _FILENAME.search(content_disposition or "")
    name = match.group(1) if match else fallback
    return name.replace("\\", "/").rsplit("/", 1)[-1] or fallback


def zip_name(acmi: str) -> str:
    stem = acmi[: -len(".zip.acmi")] if acmi.lower().endswith(".zip.acmi") else acmi.rsplit(".", 1)[0]
    return f"{stem}.zip"


def _entry(name: str, compress: bool) -> zipfile.ZipInfo:
    info = zipfile.ZipInfo(name, date_time=datetime.now(UTC).timetuple()[:6])
    info.compress_type = zipfile.ZIP_DEFLATED if compress else zipfile.ZIP_STORED
    info.external_attr = 0o644 << 16
    return info


def readme(radio: RadioPlan, acmi: str, failures: dict[str, str]) -> str:
    """The LISEZ-MOI.txt of the zip: what it holds, how to open it in Tacview, and the tracks that failed."""
    lines = [
        "Radio enregistrée par la passerelle SRS de la VEAF, jointe à ce fichier Tacview.",
        "",
        f"Fichier Tacview : {acmi}",
        "Pistes radio (toutes fréquences mêlées, une par camp ; les messages neutres sont dans les deux) :",
    ]
    lines += [f"- {t.filename} : {t.transmissions} émission(s)" for t in radio.tracks if t.filename not in failures]
    lines += [
        "",
        "Dans Tacview (Standard ou plus) :",
        "1. Décompresser le zip, puis ouvrir le fichier .acmi.",
        "2. Menu Analysis, puis Media 1 : cliquer sur le dossier et ouvrir une piste .ogg. Media 2 pour l'autre camp.",
        "3. Tacview cale la piste tout seul, sur l'heure écrite dans son nom.",
        "   C'est l'heure de la mission (celle qu'affiche Tacview), pas l'heure réelle : la date peut sembler ancienne.",
        "Si la piste ne se cale pas, la caler à la main : 0:00 de la piste = tout début du fichier .acmi.",
        "Si Tacview ne lit pas le .ogg, il manque à Windows le décodeur Opus : installer un pack de codecs"
        " (K-Lite Basic, conseillé par la doc de Tacview).",
    ]
    if failures:
        lines += ["", "Pistes manquantes :"] + [f"- {name} : {why}" for name, why in failures.items()]
    return "\r\n".join(lines) + "\r\n"


async def zip_body(download, acmi: str, radio: RadioPlan):
    """The zip, piece by piece: the `.acmi` as the bot streams it, then each track as the gateway mixes it, then a
    LISEZ-MOI.txt. The response has started before the first track is asked for: a track that fails is left out and
    the LISEZ-MOI says why, the rest stays usable."""
    sink = _Sink()
    archive = zipfile.ZipFile(sink, "w")
    failures: dict[str, str] = {}
    try:
        # a whole recording is already an archive (.zip.acmi, sent as it is stored); a cut flight is text
        compress = not acmi.lower().endswith(".zip.acmi")
        size = int(download.content_length) if (download.content_length or "").isdigit() else None
        with archive.open(_entry(acmi, compress), "w", force_zip64=size is None or size > 2**30) as out:
            async for chunk in download.body():
                out.write(chunk)
                yield sink.take()
        yield sink.take()
        for track in radio.tracks:
            try:
                mix = await srs_gateway.open_mix(radio.srs_port, radio.since, radio.until, track.coalitions)
            except srs_gateway.RecordingError as exc:
                failures[track.filename] = exc.reason
                continue
            try:
                with archive.open(_entry(track.filename, False), "w") as out:
                    async for chunk in mix.body():
                        out.write(chunk)
                        yield sink.take()
            except Exception as exc:  # the gateway stopped half-way: the entry is cut, say so
                logger.warning("SRS gateway mix stopped half-way: %r", exc)
                failures[track.filename] = "la passerelle SRS s'est arrêtée en cours de route, piste incomplète"
            finally:
                await mix.aclose()
            yield sink.take()
        archive.writestr(_entry("LISEZ-MOI.txt", True), readme(radio, acmi, failures))
        archive.close()
        yield sink.take()
    finally:
        await download.aclose()

"""The recorded SRS radio inside a Tacview download (VEAF/VEAF-Servers#59, « la radio dans le Tacview »).

The download becomes a zip: the `.acmi` as before (whole file or one flight), then one MP3 track per side, every
frequency mixed, made by the SRS gateway to follow the file's own clock. Without radio (gateway not configured, server
not recorded, nothing said, the bot's clock of the mission no longer kept), the download stays the plain `.acmi`, and
the page says why.

How the tracks line up in Tacview
---------------------------------

Tacview places a media file by a time stamp in its name, `YYYYMMDDTHHMMSSZ`: the file starts playing at that moment
*of the telemetry* (Tacview doc, « Synchronized Audio/Video Playback », « Sync by Timestamp »). The telemetry's clock is
the `.acmi`'s `ReferenceTime` plus each frame's offset: for DCS, the mission's date and time, not the real one.
The radio is recorded on the real clock. The `.acmi` header gives both: `RecordingTime` is the real time of its
offset 0 (the bot indexes it as `recording_time`), `ReferenceTime` the mission time of that same offset.

So for a file whose offset 0 shows the mission time D0 and happened at the real time R0:

* the track is named with N = D0 rounded up to the second (the name holds whole seconds only);
* its 0:00 is the frame Tacview shows at N, offset N - D0 of the file.

A flight alone is cut by the bot (`core/tacview/transfer.py`): from 10 s before the aircraft appears to 10 s after it
disappears, offsets rebased on the cut's start, and `ReferenceTime` moved by the whole seconds of that start, printed
to the second (`core/tacview/acmi.py`, `_trim_emit`). The same rule is applied here to find D0 and the offset of
the cut.

The pauses of the server (VEAF/website-2026#347)
------------------------------------------------

An empty server pauses, and Tacview holds none of the time of a pause: the Tacview clock is the mission clock, not the
real one. So the track is not one period of the real clock: `services/replay_clock.py` finds, from the bot's clock
rows, the real-time ranges where the mission ran (runs), and each one becomes a segment of the mix: the transmissions
that start in it are placed at the Tacview second they happened at (`POST /recordings/mix` of the gateway, with
`segments`). A transmission made during a pause (nobody on the server) is left out. Around a pause the runs are known
to some seconds only, so a segment reaches TOLERANCE_S beyond its run, without reaching into the next one.

The format
----------

Tacview plays a media file through the decoders of Windows (Tacview doc, « Synchronized Audio/Video Playback »),
which have none for Opus, even with the Web Media Extensions: an Ogg Opus track gave « Unsupported media file ». So
the tracks are MP3, at a constant bitrate (the gateway's `format=mp3`): the same doc warns that a variable bitrate
MP3 syncs badly. A gateway older than `format` still sends Ogg Opus; the track is then named `.ogg`, and the
LISEZ-MOI says Tacview will not play it.

Who speaks
----------

The tracks mix every frequency. So the `.acmi` carries a bookmark per transmission of the tracks, at the telemetry
time its track plays it (`starts_at` + its second in the track), with its frequency, its sender and its side:
`services/acmi_bookmarks.py` writes them into the file as it streams.

Assumed, to be checked in Tacview: no time acceleration (the VEAF servers run at the real pace).
"""

import io
import logging
import re
import zipfile
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from app.auth.permissions import can_listen_radio
from app.models.user import User
from app.services import dcsbot as dcsbot_service
from app.services import acmi_bookmarks, replay_clock, srs_gateway
from app.services.acmi_bookmarks import Bookmark
from app.services.replay_clock import Run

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

#: a segment of the mix reaches this far beyond its run on the real clock: around a pause, a run is known to some
#: seconds only (the bot's rows are a minute apart)
TOLERANCE_S = 60.0

#: the gateway lists the transmissions of at most this long a period of the real clock
MAX_LIST_S = 24 * 3600


@dataclass
class RadioTrack:
    side: str  # "blue" or "red"
    label: str  # "bleus" or "rouges"
    coalitions: tuple[int, ...]
    transmissions: int
    filename: str  # with `.mp3`; `.ogg` instead when the gateway sends Ogg Opus (`named`)

    def named(self, extension: str) -> str:
        """The track's file name for the format the gateway sent."""
        return f"{self.filename.rsplit('.', 1)[0]}.{extension}"


@dataclass(frozen=True)
class Segment:
    """A part of the mix: the transmissions starting between `since` and `until` (real clock) play from the track's
    second `at` + their start - `since`."""

    since: datetime
    until: datetime
    at: float

    def position(self, started: datetime) -> float | None:
        """Where a transmission starting at *started* plays in the track, or None if it is not in this segment."""
        if not self.since <= started < self.until:
            return None
        return self.at + (started - self.since).total_seconds()


@dataclass
class RadioPlan:
    """What radio a download carries: `tracks` empty means none, and `reason` says why."""

    reason: str | None = None
    srs_port: int | None = None
    segments: list[Segment] = field(default_factory=list)
    length: float = 0.0  # the track's length in seconds: the cut's, in Tacview time
    # the telemetry time (mission clock) the tracks start at, the stamp of their names
    starts_at: datetime | None = None
    tracks: list[RadioTrack] = field(default_factory=list)
    # one per transmission of the tracks, written into the `.acmi` (services/acmi_bookmarks.py)
    bookmarks: list[Bookmark] = field(default_factory=list)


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


def cut_of(recording: dict, flight: dict | None) -> tuple[float, float, datetime] | str:
    """`(start, end, starts_at)` of the radio of a file: the Tacview offsets its track starts and ends at, and the
    telemetry time of its start (the stamp of its name); or the reason there is none.

    *recording* is the bot's recording row; *flight* the aircraft row of a « Mon vol seul », None for the whole file.
    """
    reference = _parse_time(recording.get("reference_time"))
    if reference is None or _parse_time(recording.get("recording_time")) is None:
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
    start += (starts_at - shown).total_seconds()
    if end <= start:
        return "Ce fichier est trop court pour y joindre la radio."
    if end - start > srs_gateway.MAX_MIX_S:
        hours = srs_gateway.MAX_MIX_S // 3600
        return f"Ce fichier dure plus de {hours} heures, la limite de la radio enregistrée : prends un vol seul."
    return start, end, starts_at


def segments_of(runs: list[Run], start: float, end: float) -> list[Segment]:
    """The segments of the mix of the track from Tacview offset *start* to *end*, one per run that reaches it.

    A segment reaches TOLERANCE_S beyond its run on the real clock, but not past the middle of the pause before or
    after (a short pause is shared between its two runs), nor before the file's start, nor beyond the cut.
    """
    segments: list[Segment] = []
    for k, run in enumerate(runs):
        if run.end + TOLERANCE_S < start or run.offset - TOLERANCE_S > end:
            continue
        reach = timedelta(seconds=TOLERANCE_S)
        if k == 0 and run.offset == 0 and run.slack == 0:
            lo = run.wall  # nothing of the file happened before it opened
        else:
            lo = run.wall - reach
            if k > 0:
                lo = max(lo, runs[k - 1].wall_end + (run.wall - runs[k - 1].wall_end) / 2)
        hi = run.wall_end + reach
        if k + 1 < len(runs):
            hi = min(hi, run.wall_end + (runs[k + 1].wall - run.wall_end) / 2)
        # not beyond the cut: the gateway decodes every transmission of a segment, heard or not
        if start > run.offset:
            lo = max(lo, run.wall + timedelta(seconds=start - run.offset))
        if end < run.end:
            hi = min(hi, run.wall + timedelta(seconds=end - run.offset))
        if hi <= lo:
            continue
        at = run.offset + (lo - run.wall).total_seconds() - start
        segments.append(Segment(lo, hi, at))
    return segments


def _samples(clock: dict) -> list[replay_clock.Sample]:
    """The bot's clock rows, the unreadable ones left out."""
    found = []
    for row in clock.get("samples") or ():
        if not isinstance(row, dict):
            continue
        moment = _parse_time(row.get("time"))
        value = row.get("mission_time")
        if moment is None or isinstance(value, bool) or not isinstance(value, int | float):
            continue
        found.append(replay_clock.Sample(moment, str(row.get("status") or ""), float(value)))
    return found


async def _runs(recording: dict) -> list[Run] | str:
    """The runs of a recording, from the bot's clock rows; or the reason they are unknown."""
    try:
        clock = await dcsbot_service.get_replay_clock(int(recording.get("id") or 0))
    except dcsbot_service.ReplayBotError as exc:
        if exc.status_code == 404:
            return replay_clock.NO_CLOCK
        return "Le bot ne donne pas l'horloge de cette mission : impossible d'y caler la radio."
    real0 = _parse_time(recording.get("recording_time"))
    reference = _parse_time(recording.get("reference_time"))
    if real0 is None or reference is None:  # cut_of already said so
        return replay_clock.NO_CLOCK
    return replay_clock.timeline(_samples(clock), real0, reference, float(recording.get("duration") or 0))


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


def _position(transmission: dict, segments: list[Segment], length: float) -> float | None:
    """Where a transmission plays in the track (seconds from its start), or None if it does not: it must start in a
    segment, inside the track."""
    started = _parse_time(transmission.get("started_at"))
    if started is None:
        return None
    for segment in segments:
        position = segment.position(started)
        if position is not None:
            return position if 0 <= position < length else None
    return None


async def plan(user: User, recording: dict, flight: dict | None) -> RadioPlan:
    """The radio a download of *recording* (or of one *flight* of it) carries for *user*. Never raises.

    The recorded radio is the live radio, later: who may not hear a server live (`can_listen_radio`, a guest given
    ROLE_REPLAYS_ALL on a private server) does not get its recording either.
    """
    if not srs_gateway.is_enabled():
        return RadioPlan(reason=NO_GATEWAY)
    cut = cut_of(recording, flight)
    if isinstance(cut, str):
        return RadioPlan(reason=cut)
    start, end, starts_at = cut
    server = await _srs_server(recording.get("server_name"))
    if isinstance(server, str):
        return RadioPlan(reason=server)
    if not can_listen_radio(user, private=server["private"]):
        return RadioPlan(reason="Ton compte n'a pas le droit d'écouter la radio de ce serveur.")
    runs = await _runs(recording)
    if isinstance(runs, str):
        return RadioPlan(reason=runs)
    segments = segments_of(runs, start, end)
    if not segments:
        return RadioPlan(reason="La mission était en pause pendant tout ce fichier : il n'a pas de radio.")
    since, until = segments[0].since, segments[-1].until
    if (until - since).total_seconds() > MAX_LIST_S:
        return RadioPlan(reason="Ce fichier s'étale sur plus de 24 heures réelles : prends un vol seul.")
    port = server["srs_port"]
    try:
        transmissions = await srs_gateway.recorded_transmissions(port, since, until)
    except srs_gateway.RecordingError as exc:
        return RadioPlan(reason=exc.reason)
    if transmissions is None:
        return RadioPlan(reason="La radio de ce serveur n'est pas enregistrée.")
    length = end - start
    heard = [(t, p) for t in transmissions if (p := _position(t, segments, length)) is not None]
    found = RadioPlan(srs_port=port, segments=segments, length=length, starts_at=starts_at)
    for side, label, coalitions in SIDES:
        count = sum(1 for t, _ in heard if t.get("coalition") in coalitions)
        if count:
            filename = f"Radio {label} {stamp(starts_at)}.mp3"
            found.tracks.append(RadioTrack(side, label, coalitions, count, filename))
    # a bookmark at the telemetry time its track plays it: the track's 0:00 plays at `starts_at`
    in_tracks = {c for t in found.tracks for c in t.coalitions}
    found.bookmarks = sorted(
        Bookmark(starts_at + timedelta(seconds=p), acmi_bookmarks.label(t))
        for t, p in heard
        if t.get("coalition") in in_tracks
    )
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


def readme(
    radio: RadioPlan, acmi: str, failures: dict[str, str], written: dict[str, str] | None = None, placed: int = 0
) -> str:
    """The LISEZ-MOI.txt of the zip: what it holds, how to open it in Tacview, and the tracks that failed.

    *written* maps a track's planned file name to the name it got in the zip (`.ogg` from an older gateway); *placed*
    is how many bookmarks went into the `.acmi`."""
    written = written or {}
    names = {t.filename: written.get(t.filename, t.filename) for t in radio.tracks if t.filename not in failures}
    lines = [
        "Radio enregistrée par la passerelle SRS de la VEAF, jointe à ce fichier Tacview.",
        "",
        f"Fichier Tacview : {acmi}",
        "Pistes radio (toutes fréquences mêlées, une par camp ; les messages neutres sont dans les deux) :",
    ]
    lines += [f"- {names[t.filename]} : {t.transmissions} émission(s)" for t in radio.tracks if t.filename in names]
    lines += [
        "",
        "Dans Tacview (Standard ou plus) :",
        "1. Décompresser le zip, puis ouvrir le fichier .acmi.",
        "2. Menu Analysis, puis Media 1 : cliquer sur le dossier et ouvrir une piste .mp3. Media 2 pour l'autre camp.",
        "3. Tacview cale la piste tout seul, sur l'heure écrite dans son nom.",
        "   C'est l'heure de la mission (celle qu'affiche Tacview), pas l'heure réelle : la date peut sembler ancienne.",
        "Si la piste ne se cale pas, la caler à la main : 0:00 de la piste = tout début du fichier .acmi.",
    ]
    if placed:
        lines += [
            "",
            f"Repères : le fichier .acmi porte un repère par émission ({placed} en tout),"
            " dans la barre de temps et le journal des événements de Tacview :",
            "fréquence et modulation, nom SRS de celui qui parle, camp. Exemple : 251.000 AM — Enfield 1-1 (bleus).",
        ]
    if any(name.endswith(".ogg") for name in names.values()):
        lines += [
            "",
            "Une piste .ogg vient d'une passerelle SRS pas encore à jour : Tacview ne la lit pas."
            " Retélécharge le fichier plus tard pour l'avoir en .mp3.",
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
    written: dict[str, str] = {}
    try:
        # a whole recording is already an archive (.zip.acmi, sent as it is stored); a cut flight is text
        compress = not acmi.lower().endswith(".zip.acmi")
        size = int(download.content_length) if (download.content_length or "").isdigit() else None
        bookmarks = acmi_bookmarks.Rewriter(radio.bookmarks)
        with archive.open(_entry(acmi, compress), "w", force_zip64=size is None or size > 2**30) as out:
            async for chunk in download.body():
                out.write(bookmarks.feed(chunk))
                yield sink.take()
            out.write(bookmarks.finish())
        yield sink.take()
        for track in radio.tracks:
            try:
                mix = await srs_gateway.open_mix(
                    radio.srs_port, radio.length, radio.segments, track.coalitions, audio_format="mp3", effects="radio"
                )
            except srs_gateway.RecordingError as exc:
                failures[track.filename] = exc.reason
                continue
            written[track.filename] = track.named(mix.extension)
            try:
                with archive.open(_entry(written[track.filename], False), "w") as out:
                    async for chunk in mix.body():
                        out.write(chunk)
                        yield sink.take()
            except Exception as exc:  # the gateway stopped half-way: the entry is cut, say so
                logger.warning("SRS gateway mix stopped half-way: %r", exc)
                failures[track.filename] = "la passerelle SRS s'est arrêtée en cours de route, piste incomplète"
            finally:
                await mix.aclose()
            yield sink.take()
        archive.writestr(_entry("LISEZ-MOI.txt", True), readme(radio, acmi, failures, written, bookmarks.placed))
        archive.close()
        yield sink.take()
    finally:
        await download.aclose()

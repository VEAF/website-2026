"""Client of the VEAF SRS gateway (VEAF/VEAF-SRS-Gateway, contract in its docs/API.md).

The site speaks on the gateway's `web` channel. The SRS server is named by its port, which the site reads from
DCSServerBot: each running server lists its SRS extension as `host:port`.
"""

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlparse

import httpx

from app.config import settings
from app.services import dcsbot as dcsbot_service

logger = logging.getLogger(__name__)

TIMEOUT = 10.0  # seconds
CHANNEL = "web"

# Voices offered on the radio page: Piper voice name on the gateway -> label. No voice = the gateway's default
# (French). A voice newly installed on the gateway is added here; any other name is refused.
VOICES: dict[str, str] = {
    "fr_FR-siwis-medium": "Française, femme",
    "en_GB-cori-medium": "Anglaise (britannique), femme",
}


def can_send_key(url: str) -> bool:
    """The key travels like the bot's (`can_send_api_key`): https, or a loopback or private address; and also to a
    one-label host name, a container name on the Docker network the site shares with the gateway."""
    if dcsbot_service.can_send_api_key(url):
        return True
    parsed = urlparse(url)
    return parsed.scheme == "http" and bool(parsed.hostname) and "." not in parsed.hostname


def is_enabled() -> bool:
    """The feature exists only when the gateway URL and its key are configured, and the key may travel to that URL."""
    url = settings.SRS_GATEWAY_URL.strip()
    if not (url and settings.SRS_GATEWAY_KEY.get_secret_value()):
        return False
    if not can_send_key(url):
        logger.warning("SRS_GATEWAY_URL is not https, private or a container name: radio messages disabled")
        return False
    return True


def srs_port_of(server: dict) -> int | None:
    """The SRS port of a DCSServerBot server entry, from its `SRS` extension (`host:port`, then password lines)."""
    for ext in server.get("extensions") or []:
        if not isinstance(ext, dict) or ext.get("name") != "SRS":
            continue
        lines = str(ext.get("value") or "").strip().splitlines()
        if not lines:
            return None
        port = lines[0].strip().rpartition(":")[2]
        return int(port) if port.isdigit() and 0 < int(port) < 65536 else None
    return None


async def srs_servers() -> list[dict] | None:
    """`[{"name": <bot server name>, "srs_port": int, "private": bool}]` for the servers whose SRS is known; None if the
    bot is down.

    A stopped DCS server lists no extension, so it cannot be chosen. `private`: the DCS server has a password (VMCT
    FEAT-CAMPAIGN-SITAC-ACCESS); a bot that does not say is taken as private.
    """
    servers = await dcsbot_service.get_servers()
    if servers is None:
        return None
    found = []
    for server in servers:
        port = srs_port_of(server) if isinstance(server, dict) else None
        if port is not None and isinstance(server.get("name"), str):
            found.append({"name": server["name"], "srs_port": port, "private": server.get("password") != ""})
    return found


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=TIMEOUT)


@dataclass
class SayResult:
    # None: the gateway could not be reached (or answered something unreadable)
    status_code: int | None
    gateway_id: str | None = None
    queued: int | None = None
    detail: str | None = None


async def say(payload: dict) -> SayResult:
    """POST /say on the `web` channel. Never raises: every outcome is a SayResult, to be logged by the caller."""
    url = f"{settings.SRS_GATEWAY_URL.rstrip('/')}/say"
    headers = {"X-API-Key": settings.SRS_GATEWAY_KEY.get_secret_value()}
    try:
        async with _client() as client:
            resp = await client.post(url, json={**payload, "channel": CHANNEL}, headers=headers)
    except httpx.HTTPError as exc:
        logger.warning("SRS gateway unreachable: %s", exc)
        return SayResult(status_code=None, detail=type(exc).__name__)
    try:
        body = resp.json()
    except ValueError:
        body = None
    if resp.status_code == 202 and isinstance(body, dict):
        queued = body.get("queued")
        return SayResult(
            status_code=202,
            gateway_id=str(body.get("id")) if body.get("id") is not None else None,
            queued=queued if isinstance(queued, int) else None,
        )
    detail = body.get("detail") if isinstance(body, dict) else None
    if resp.status_code != 202:
        logger.warning("SRS gateway refused a message: %s %s", resp.status_code, detail)
    return SayResult(status_code=resp.status_code, detail=str(detail)[:255] if detail is not None else None)


# --------------------------------------------------------------------------- live radio (gateway's web client)

# Path of the gateway's WebSocket on the site's own origin: deploy/nginx.conf proxies it to the gateway (`/web/ws`)
LIVE_WS_PATH = "/srs/ws"


@dataclass
class TicketResult:
    # None: the gateway could not be reached (or answered something unreadable)
    status_code: int | None
    ticket: str | None = None
    expires_in: int | None = None
    callsign: str | None = None
    detail: str | None = None


async def live_ticket(payload: dict) -> TicketResult:
    """POST /web/tickets: a one-time ticket the browser opens the gateway's WebSocket with. Never raises.

    The ticket is never logged: it opens a session as the user until it is used or expires (about 60 s).
    """
    url = f"{settings.SRS_GATEWAY_URL.rstrip('/')}/web/tickets"
    headers = {"X-API-Key": settings.SRS_GATEWAY_KEY.get_secret_value()}
    try:
        async with _client() as client:
            resp = await client.post(url, json=payload, headers=headers)
    except httpx.HTTPError as exc:
        logger.warning("SRS gateway unreachable: %s", exc)
        return TicketResult(status_code=None, detail=type(exc).__name__)
    try:
        body = resp.json()
    except ValueError:
        body = None
    if resp.status_code == 201 and isinstance(body, dict) and isinstance(body.get("ticket"), str):
        expires_in = body.get("expires_in")
        callsign = body.get("callsign")
        return TicketResult(
            status_code=201,
            ticket=body["ticket"],
            expires_in=expires_in if isinstance(expires_in, int) else None,
            callsign=callsign if isinstance(callsign, str) else None,
        )
    detail = body.get("detail") if isinstance(body, dict) else None
    status_code = resp.status_code if resp.status_code != 201 else None
    logger.warning("SRS gateway refused a live radio ticket: %s %s", resp.status_code, detail)
    return TicketResult(status_code=status_code, detail=str(detail)[:255] if detail is not None else None)


async def live_kick(user_id: int) -> int | None:
    """POST /web/kick: closes the user's live radio session, if any (after a radio ban, so that a new ticket
    comes listen-only). Never raises.

    Returns the number of sessions closed, None when the gateway could not be told.
    """
    url = f"{settings.SRS_GATEWAY_URL.rstrip('/')}/web/kick"
    headers = {"X-API-Key": settings.SRS_GATEWAY_KEY.get_secret_value()}
    try:
        async with _client() as client:
            resp = await client.post(url, json={"user": str(user_id)}, headers=headers)
        closed = resp.json().get("closed") if resp.status_code == 200 else None
    except (httpx.HTTPError, ValueError, AttributeError) as exc:
        logger.warning("SRS gateway could not close the live radio of user %s: %s", user_id, exc)
        return None
    if not isinstance(closed, int):
        logger.warning("SRS gateway refused to close the live radio of user %s: %s", user_id, resp.status_code)
        return None
    return closed


# --------------------------------------------------------------------------- recorded radio (Tacview replays)
#
# The gateway records every transmission of the servers marked `record = true` (docs/API.md, « enregistrement »,
# kept 30 days). Only the clients in its `[recording].clients` read them: the site is one (key `site`).

#: the gateway mixes at most this long a period (its `max_mix_s`)
MAX_MIX_S = 6 * 3600
#: the gateway lists at most this long a period, and spreads the segments of a mix over as much (its `max_list_s`);
#: longer, it answers 400
MAX_LIST_S = 24 * 3600
#: the gateway computes a mix whole before it answers: about 25 s of CPU for 3 h of a busy evening on docker2, plus
#: the MP3 encoding of a Tacview track (13 s for 6 h on David's PC, about double on docker2)
MIX_TIMEOUT = httpx.Timeout(10.0, read=180.0)
#: the gateway mixes one period at a time and answers 429 meanwhile: wait for the other one, a little
MIX_BUSY_TRIES = 6
MIX_BUSY_WAIT_S = 5.0


class RecordingError(Exception):
    """The gateway could not give the recorded radio; `reason` is said to the visitor as it is."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _recording_params(srs_port: int, since: datetime, until: datetime) -> list:
    return [("srs_port", srs_port), ("since", _iso(since)), ("until", _iso(until))]


async def recorded_transmissions(srs_port: int, since: datetime, until: datetime) -> list[dict] | None:
    """The transmissions recorded on a server over a period (`GET /recordings`); None when the server is not recorded.

    The transmissions that touch the period are listed, those that run across its ends included. The period is at most
    MAX_LIST_S long: `sitac_radio.transmissions_during` reads a longer one, or one with pauses.

    Raises RecordingError when the gateway cannot answer.
    """
    url = f"{settings.SRS_GATEWAY_URL.rstrip('/')}/recordings"
    headers = {"X-API-Key": settings.SRS_GATEWAY_KEY.get_secret_value()}
    try:
        async with _client() as client:
            resp = await client.get(url, params=_recording_params(srs_port, since, until), headers=headers)
        body = resp.json() if resp.status_code == 200 else None
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("SRS gateway recordings of %s unreadable: %r", srs_port, exc)
        raise RecordingError("La passerelle SRS ne répond pas.") from exc
    if resp.status_code == 404:
        raise RecordingError("La passerelle SRS ne connaît pas le serveur SRS de ce serveur.")
    if not isinstance(body, dict) or not isinstance(body.get("transmissions"), list):
        logger.warning("SRS gateway refused the recordings of %s: %s", srs_port, resp.status_code)
        raise RecordingError("La passerelle SRS refuse de donner la radio enregistrée.")
    if body.get("recording") is False:
        return None
    return [t for t in body["transmissions"] if isinstance(t, dict)]


class MixDownload:
    """A mixed track being read from the gateway, piece by piece."""

    def __init__(self, client: httpx.AsyncClient, resp: httpx.Response):
        self._client = client
        self._resp = resp

    @property
    def extension(self) -> str:
        """`mp3` when the gateway sent MP3 (`audio/mpeg`), else `ogg`: a gateway older than its `format` sends Ogg Opus
        whatever was asked."""
        content_type = self._resp.headers.get("content-type", "").split(";")[0].strip().lower()
        return "mp3" if content_type == "audio/mpeg" else "ogg"

    async def body(self):
        async for chunk in self._resp.aiter_bytes():
            yield chunk

    async def aclose(self) -> None:
        await self._resp.aclose()
        await self._client.aclose()


async def open_mix(
    srs_port: int,
    length: float,
    segments: list,
    coalitions: tuple[int, ...],
    audio_format: str = "ogg",
    effects: str = "none",
) -> MixDownload:
    """Start reading a mix (`POST /recordings/mix`), one track of *length* seconds made of *segments*
    (`replay_radio.Segment`: the transmissions starting between `since` and `until` play from the track's second
    `at` + their start - `since`; the others are left out).

    *audio_format* is `ogg` (Ogg Opus, for a browser) or `mp3` (constant-bitrate MP3, for Tacview, which plays only
    what Windows decodes). A gateway older than `format` ignores it and sends Ogg Opus: `MixDownload.extension` says
    what came.

    *effects* is `none` (the raw voice, as sent) or `radio` (each transmission as an SRS client plays it: filtered,
    saturated, with its background noise and clicks). A gateway older than `effects` ignores it and sends the raw
    voice.

    Waits while another mix runs (429), MIX_BUSY_TRIES times. Raises RecordingError.
    """
    url = f"{settings.SRS_GATEWAY_URL.rstrip('/')}/recordings/mix"
    headers = {"X-API-Key": settings.SRS_GATEWAY_KEY.get_secret_value()}
    body = {
        "srs_port": srs_port,
        "length_s": round(length, 3),
        "segments": [{"since": _iso(s.since), "until": _iso(s.until), "at_s": round(s.at, 3)} for s in segments],
        "coalitions": list(coalitions),
    }
    if audio_format != "ogg":
        body["format"] = audio_format
    if effects != "none":
        body["effects"] = effects
    for attempt in range(MIX_BUSY_TRIES):
        client = _client()
        try:
            resp = await client.send(
                client.build_request("POST", url, json=body, headers=headers, timeout=MIX_TIMEOUT), stream=True
            )
        except httpx.HTTPError as exc:
            await client.aclose()
            logger.warning("SRS gateway mix of %s failed: %r", srs_port, exc)
            raise RecordingError("La passerelle SRS n'a pas fini de préparer la piste à temps.") from exc
        if resp.status_code == 200:
            return MixDownload(client, resp)
        await resp.aclose()
        await client.aclose()
        if resp.status_code == 405:
            # a gateway older than the segments (VEAF/VEAF-SRS-Gateway, POST /recordings/mix)
            logger.warning("SRS gateway does not mix segments yet (405)")
            raise RecordingError("La passerelle SRS est trop ancienne pour caler la radio sur les pauses du serveur.")
        if resp.status_code != 429:
            logger.warning("SRS gateway refused the mix of %s: %s", srs_port, resp.status_code)
            raise RecordingError(f"La passerelle SRS refuse de préparer la piste (HTTP {resp.status_code}).")
        if attempt + 1 < MIX_BUSY_TRIES:
            await asyncio.sleep(MIX_BUSY_WAIT_S)
    raise RecordingError("La passerelle SRS prépare déjà une autre piste : réessaie dans quelques minutes.")


#: one transmission's audio is short (at most `max_transmission_s`, 300 s) and stored as received: no mixing to wait for
AUDIO_TIMEOUT = httpx.Timeout(10.0, read=30.0)


async def open_audio(transmission_id: int) -> MixDownload | None:
    """Start reading one recorded transmission (`GET /recordings/{id}/audio`, Ogg Opus); None when the gateway knows
    no such transmission (gone with its 30 days). Raises RecordingError."""
    url = f"{settings.SRS_GATEWAY_URL.rstrip('/')}/recordings/{transmission_id}/audio"
    headers = {"X-API-Key": settings.SRS_GATEWAY_KEY.get_secret_value()}
    client = _client()
    try:
        resp = await client.send(client.build_request("GET", url, headers=headers, timeout=AUDIO_TIMEOUT), stream=True)
    except httpx.HTTPError as exc:
        await client.aclose()
        logger.warning("SRS gateway audio of transmission %s failed: %r", transmission_id, exc)
        raise RecordingError("La passerelle SRS ne répond pas.") from exc
    if resp.status_code == 200:
        return MixDownload(client, resp)
    await resp.aclose()
    await client.aclose()
    if resp.status_code == 404:
        return None
    logger.warning("SRS gateway refused the audio of transmission %s: %s", transmission_id, resp.status_code)
    raise RecordingError(f"La passerelle SRS refuse de donner cette émission (HTTP {resp.status_code}).")

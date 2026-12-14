"""Client of the VEAF SRS gateway (VEAF/VEAF-SRS-Gateway, contract in its docs/API.md).

The site speaks on the gateway's `web` channel. The SRS server is named by its port, which the site reads from
DCSServerBot: each running server lists its SRS extension as `host:port`.
"""

import logging
from dataclasses import dataclass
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

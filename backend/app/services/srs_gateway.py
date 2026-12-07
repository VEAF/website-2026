"""Client of the VEAF SRS gateway (VEAF/VEAF-SRS-Gateway, contract in its docs/API.md).

The site speaks on the gateway's `web` channel. The SRS server is named by its port, which the site reads from
DCSServerBot: each running server lists its SRS extension as `host:port`.
"""

import logging
from dataclasses import dataclass

import httpx

from app.config import settings
from app.services import dcsbot as dcsbot_service

logger = logging.getLogger(__name__)

TIMEOUT = 10.0  # seconds
CHANNEL = "web"


def is_enabled() -> bool:
    """The feature exists only when both the gateway URL and its key are configured."""
    return bool(settings.SRS_GATEWAY_URL.strip() and settings.SRS_GATEWAY_KEY.get_secret_value())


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
    """`[{"name": <bot server name>, "srs_port": int}]` for the servers whose SRS is known; None if the bot is down.

    A stopped DCS server lists no extension, so it cannot be chosen.
    """
    servers = await dcsbot_service.get_servers()
    if servers is None:
        return None
    found = []
    for server in servers:
        port = srs_port_of(server) if isinstance(server, dict) else None
        if port is not None and isinstance(server.get("name"), str):
            found.append({"name": server["name"], "srs_port": port})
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

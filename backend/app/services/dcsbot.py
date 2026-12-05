import ipaddress
import logging
from urllib.parse import urlparse

import httpx

from app.config import settings
from app.utils.cache import cached, dcsbot_cache, dcsbot_stats_cache

logger = logging.getLogger(__name__)

TIMEOUT = 10.0  # seconds


def can_send_api_key(url: str) -> bool:
    """The API key may only travel over HTTPS, or to a loopback or private address."""
    parsed = urlparse(url)
    if parsed.scheme == "https":
        return True
    if parsed.hostname == "localhost":
        return True
    try:
        address = ipaddress.ip_address(parsed.hostname or "")
    except ValueError:
        return False
    return address.is_loopback or address.is_private


def _client() -> httpx.AsyncClient:
    """HTTP client for the bot REST API, sending the API key when one is configured."""
    api_key = settings.API_DCSSERVERBOT_KEY.get_secret_value()
    headers = {}
    if api_key:
        if can_send_api_key(settings.API_DCSSERVERBOT_URL):
            headers["X-API-Key"] = api_key
        else:
            logger.warning("API_DCSSERVERBOT_KEY is set but not sent: API_DCSSERVERBOT_URL is not https")
    return httpx.AsyncClient(timeout=TIMEOUT, headers=headers)


@cached(dcsbot_cache)
async def get_servers() -> list[dict] | None:
    """Fetch servers list from DCSServerBot API."""
    try:
        async with _client() as client:
            resp = await client.get(f"{settings.API_DCSSERVERBOT_URL}/serverapi/servers")
            resp.raise_for_status()
            return resp.json()
    except Exception:
        logger.exception("Failed to fetch DCSServerBot servers")
        return None


@cached(dcsbot_cache)
async def get_server_stats() -> dict | None:
    """Fetch global server statistics from DCSServerBot API."""
    try:
        async with _client() as client:
            resp = await client.get(f"{settings.API_DCSSERVERBOT_URL}/serverapi/serverstats")
            resp.raise_for_status()
            return resp.json()
    except Exception:
        logger.exception("Failed to fetch DCSServerBot server stats")
        return None


@cached(dcsbot_cache)
async def get_server(server_name: str) -> list[dict] | None:
    """Fetch a specific server from DCSServerBot API by server_name."""
    try:
        async with _client() as client:
            resp = await client.get(
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/servers",
                params={"server_name": server_name},
            )
            resp.raise_for_status()
            return resp.json()
    except Exception:
        logger.exception("Failed to fetch DCSServerBot server %s", server_name)
        return None


@cached(dcsbot_cache)
async def get_server_stats_by_name(server_name: str) -> dict | None:
    """Fetch server-specific statistics from DCSServerBot API."""
    try:
        async with _client() as client:
            resp = await client.get(
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/serverstats",
                params={"server_name": server_name},
            )
            resp.raise_for_status()
            return resp.json()
    except Exception:
        logger.exception("Failed to fetch DCSServerBot stats for %s", server_name)
        return None


@cached(dcsbot_cache)
async def get_server_attendance(server_name: str) -> dict | None:
    """Fetch server attendance from DCSServerBot API."""
    try:
        async with _client() as client:
            resp = await client.get(
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/server_attendance",
                params={"server_name": server_name},
            )
            resp.raise_for_status()
            return resp.json()
    except Exception:
        logger.exception("Failed to fetch DCSServerBot attendance for %s", server_name)
        return None


@cached(dcsbot_cache)
async def get_player_stats(ucid: str, discord_id: str | None, nicknames: tuple[str, ...]) -> dict | None:
    """Fetch the game statistics of one DCS account from DCSServerBot API.

    The bot's /stats only takes a (nick, date) pair, which it resolves to the account last seen under that
    name at that second. That pair is read from /getuser (by Discord id first, then by nickname), keeping
    only the row of this ucid, so a player using someone else's name never gets their statistics.
    """
    lookups = ([{"discord_id": discord_id}] if discord_id else []) + [{"nick": n} for n in nicknames if n]
    try:
        async with _client() as client:
            for form in lookups:
                resp = await client.post(f"{settings.API_DCSSERVERBOT_URL}/serverapi/getuser", data=form)
                resp.raise_for_status()
                entry = next((e for e in resp.json() if e.get("ucid") == ucid), None)
                if entry is None:
                    continue
                resp = await client.post(
                    f"{settings.API_DCSSERVERBOT_URL}/serverapi/stats",
                    data={"nick": entry["nick"], "date": entry["date"]},
                )
                resp.raise_for_status()
                return resp.json()
        return None
    except Exception:
        logger.exception("Failed to fetch DCSServerBot stats for player %s", ucid)
        return None


async def get_users_by_discord_id(discord_id: str) -> list[dict] | None:
    """DCS accounts the bot knows for one Discord id (filled by /linkme), from /getuser.

    Not cached: the caller is the hourly account-link task. None when the bot is unreachable or answers
    something else than a list, so the caller can tell "no account" from "try again later".
    """
    try:
        async with _client() as client:
            resp = await client.post(
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/getuser", data={"discord_id": discord_id}
            )
            resp.raise_for_status()
            data = resp.json()
    except Exception:
        logger.exception("Failed to fetch DCSServerBot users of Discord id %s", discord_id)
        return None
    if not isinstance(data, list):
        logger.warning("DCSServerBot /getuser answered a %s, not a list", type(data).__name__)
        return None
    return [entry for entry in data if isinstance(entry, dict)]


# --- Site statistics (/serverapi/stats/*) ---
#
# Since 3.0.5.4 the bot computes richer statistics every hour (mv_site_* views) for its own public
# site; the routes below expose them. Each answer is the dict the bot's site_reads.py function
# returns, unchanged. A route the bot does not serve yet (404), or any error, answers None: the
# caller hides the block, it never breaks the page.


@cached(dcsbot_stats_cache)
async def _get_site_stats(path: str, params: tuple[tuple[str, str], ...]) -> dict | None:
    """GET /serverapi/stats/<path>; params is a sorted tuple so the call is a stable cache key."""
    url = f"{settings.API_DCSSERVERBOT_URL}/serverapi/stats/{path}"
    try:
        async with _client() as client:
            resp = await client.get(url, params=dict(params))
            if resp.status_code == 404:
                logger.warning("DCSServerBot does not serve /stats/%s (404)", path)
                return None
            resp.raise_for_status()
            data = resp.json()
            return data if isinstance(data, dict) else None
    except Exception:
        logger.exception("Failed to fetch DCSServerBot /stats/%s", path)
        return None


def _stats_params(**params: str | int | None) -> tuple[tuple[str, str], ...]:
    """Drop the unset parameters and freeze the rest into a sorted tuple."""
    return tuple(sorted((key, str(value)) for key, value in params.items() if value is not None and value != ""))


async def get_stats_activity(server_name: str | None = None, window: str | None = None) -> dict | None:
    """Playtime, pilots and sorties per ISO week."""
    return await _get_site_stats("activity", _stats_params(server_name=server_name, window=window))


async def get_stats_hours(server_name: str | None = None) -> dict | None:
    """Flight time per UTC hour of day and per ISO weekday."""
    return await _get_site_stats("hours", _stats_params(server_name=server_name))


async def get_stats_aircraft(server_name: str | None = None, limit: int | None = None) -> dict | None:
    """The most flown airframes, by playtime."""
    return await _get_site_stats("aircraft", _stats_params(server_name=server_name, limit=limit))


async def get_stats_leaderboard(
    metric: str | None = None,
    period: str | None = None,
    offset: int = 0,
    server_name: str | None = None,
) -> dict | None:
    """One leaderboard page (the bot caps a page at 50 rows)."""
    return await _get_site_stats(
        "leaderboard", _stats_params(metric=metric, period=period, offset=offset, server_name=server_name)
    )


async def get_stats_pilot(ucid: str, period: str | None = None) -> dict | None:
    """One pilot's site record: profile (per aircraft, recent sessions), standing, progress."""
    return await _get_site_stats("pilot", _stats_params(ucid=ucid, period=period))


async def get_stats_carrier_pilot(ucid: str) -> dict | None:
    """One pilot's carrier record (totals, newest traps, achievements); None without the GreenieBoard plugin."""
    return await _get_site_stats("carrier/pilot", _stats_params(ucid=ucid))

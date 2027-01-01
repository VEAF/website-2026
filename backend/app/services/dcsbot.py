import asyncio
import ipaddress
import logging
import time
from typing import BinaryIO
from urllib.parse import urlparse

import httpx

from app.config import settings
from app.utils.cache import (
    cached,
    campaign_list_cache,
    campaign_sitac_cache,
    dcsbot_cache,
    dcsbot_stats_cache,
    radio_airbases_cache,
    radio_mission_presets_cache,
)

logger = logging.getLogger(__name__)

TIMEOUT = 10.0  # seconds


class UnknownServerError(Exception):
    """The bot answered 404: it runs no DCS server of that name. Not an outage: asking again changes nothing."""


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


async def get_airbases(server_name: str) -> list | None:
    """The airfields of the server's running mission (`GET /serverapi/airbases`), [] without a mission.

    None when the bot is unreachable or answers something else: never cached, so the next call asks again.
    Raises UnknownServerError when the bot does not know the server.
    """
    if server_name in radio_airbases_cache:
        return radio_airbases_cache[server_name]
    try:
        async with _client() as client:
            resp = await client.get(
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/airbases", params={"server_name": server_name}
            )
            if resp.status_code == 404:
                raise UnknownServerError(server_name)
            resp.raise_for_status()
            data = resp.json()
    except UnknownServerError:
        raise
    except Exception as exc:
        logger.warning("DCSServerBot /airbases for %s failed: %r", server_name, exc)
        return None
    airbases = data.get("airbases") if isinstance(data, dict) else None
    if not isinstance(airbases, list):
        logger.warning("DCSServerBot /airbases for %s: unexpected answer", server_name)
        return None
    radio_airbases_cache[server_name] = airbases
    return airbases


async def get_radio_presets(server_name: str) -> dict | None:
    """The radio channels the server's running mission published (`GET /serverapi/radio/presets`).

    `{theatre, seq, presets}`, `presets: []` when the mission published nothing. None when the bot is unreachable
    or answers something else: never cached, so the next call asks again. Raises UnknownServerError when the bot
    does not know the server.
    """
    if server_name in radio_mission_presets_cache:
        return radio_mission_presets_cache[server_name]
    try:
        async with _client() as client:
            resp = await client.get(
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/radio/presets", params={"server_name": server_name}
            )
            if resp.status_code == 404:
                raise UnknownServerError(server_name)
            resp.raise_for_status()
            data = resp.json()
    except UnknownServerError:
        raise
    except Exception as exc:
        logger.warning("DCSServerBot /radio/presets for %s failed: %r", server_name, exc)
        return None
    if not isinstance(data, dict) or not isinstance(data.get("presets"), list):
        logger.warning("DCSServerBot /radio/presets for %s: unexpected answer", server_name)
        return None
    radio_mission_presets_cache[server_name] = data
    return data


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


# --- Campaign map (/serverapi/campaign/*) ---
#
# The bot's `campaign` plugin serves the SITAC block of a dynamic campaign in three views: `public` (the
# map, blue resources only, the missions, the ranking and the ejected pilots), `advanced` (also the units and the supply, blue only) and `full` (both sides).
# The bot cannot tell who the visitor is, so the caller of get_campaign_sitac() picks the view from the
# visitor's role.

CAMPAIGN_VIEWS = ("public", "advanced", "full")


class CampaignBotError(Exception):
    """The bot refused or could not answer; `reason` is its own (or `bot_unreachable`)."""

    def __init__(self, status_code: int, reason: str):
        super().__init__(f"{status_code} {reason}")
        self.status_code = status_code
        self.reason = reason


def _bot_reason(resp: httpx.Response, default: str) -> str:
    """The `reason` of a bot error body (top level, or under FastAPI's `detail`), else *default*."""
    try:
        body = resp.json()
    except ValueError:
        return default
    if not isinstance(body, dict):
        return default
    reason = body.get("reason")
    if not isinstance(reason, str) and isinstance(body.get("detail"), dict):
        reason = body["detail"].get("reason")
    return reason if isinstance(reason, str) else default


async def _campaign_get(path: str, params: dict[str, str] | None = None) -> dict | list:
    return await _campaign_request("GET", path, params)


async def _campaign_request(
    method: str,
    path: str,
    params: dict[str, str] | None = None,
    body: dict | None = None,
    keep: tuple[int, ...] = (),
    timeout: float | None = None,
) -> dict | list:
    """One call to /serverapi/campaign/<path>; any answer but a 200 (or the 202 of an accepted restore) raises CampaignBotError.

    404 and 409 (the server is not running) keep the bot's status and reason, and so do the statuses in *keep*; any
    other refusal becomes 503. *body*, when given, goes as JSON; *timeout* replaces the client's own.
    """
    try:
        async with _client() as client:
            resp = await client.request(
                method,
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/campaign/{path}",
                params=params,
                json=body,
                timeout=timeout or TIMEOUT,
            )
    except httpx.HTTPError as exc:
        logger.warning("DCSServerBot /campaign/%s unreachable: %r", path, exc)
        raise CampaignBotError(503, "bot_unreachable") from exc
    if resp.status_code == 404:
        raise CampaignBotError(404, _bot_reason(resp, "unknown_campaign"))
    if resp.status_code == 409:
        raise CampaignBotError(409, _bot_reason(resp, "server_not_running"))
    if resp.status_code == 503:
        raise CampaignBotError(503, _bot_reason(resp, "bot_error"))
    if resp.status_code in keep:
        raise CampaignBotError(resp.status_code, _bot_reason(resp, "bot_error"))
    if resp.status_code not in (200, 202):
        logger.warning("DCSServerBot /campaign/%s answered HTTP %s", path, resp.status_code)
        raise CampaignBotError(503, "bot_error")
    try:
        return resp.json()
    except ValueError as exc:
        raise CampaignBotError(503, "bot_error") from exc


async def get_campaign_list() -> list[dict]:
    """The campaigns the bot found on its node. Raises CampaignBotError."""
    if "list" in campaign_list_cache:
        return campaign_list_cache["list"]
    data = await _campaign_get("list")
    if not isinstance(data, list):
        raise CampaignBotError(503, "bot_error")
    campaigns = [c for c in data if isinstance(c, dict)]
    campaign_list_cache["list"] = campaigns
    return campaigns


# --- A server's live map (VMCT FEAT-SITAC-LIVE-ANY-MISSION) ---
#
# Any server running a VMCT mission, a campaign or not, sends the live feed. Its map is the campaign map under the key
# `server:<bot server name>`: the routes below ask the bot by `server` rather than by `key`, its privacy is its
# password in the bot's server list, and its block holds the real time alone (no zone, no front, no economy). A campaign
# key is `<instance>@<folder>`, and an instance name never holds a colon: the two never meet.

SERVER_KEY_PREFIX = "server:"


def server_of_key(key: str) -> str | None:
    """The bot server name of a server map's key, None for a campaign's key."""
    return key[len(SERVER_KEY_PREFIX) :] or None if key.startswith(SERVER_KEY_PREFIX) else None


def _target(key: str) -> dict[str, str]:
    """How the bot's campaign routes name what a key names: `server` for a server map, `key` for a campaign."""
    server = server_of_key(key)
    return {"server": server} if server else {"key": key}


async def _server_entry(name: str) -> dict | None:
    """The bot's entry of a server (`/serverapi/servers`), None when it lists none of that name.

    Raises CampaignBotError 503 when the bot does not answer."""
    servers = await get_servers()
    if servers is None:
        raise CampaignBotError(503, "bot_unreachable")
    return next((s for s in servers if isinstance(s, dict) and s.get("name") == name), None)


async def get_server_sitac(name: str) -> dict:
    """A server map's envelope, in the shape of a campaign's: its mission's name and map, its status, and a block that
    holds the real time alone (`live_only`); the live tables fill it once the real time is on.

    Raises CampaignBotError: 404 `unknown_server`, 503 when the bot does not answer."""
    entry = await _server_entry(name)
    if entry is None:
        raise CampaignBotError(404, "unknown_server")
    mission = entry.get("mission") if isinstance(entry.get("mission"), dict) else {}
    theatre = mission.get("theatre") if isinstance(mission.get("theatre"), str) else None
    return {
        "server_name": name,
        "campaign": mission.get("name") if isinstance(mission.get("name"), str) else None,
        "theatre": theatre,
        "kind": "server",
        "updated_at": None,
        "age_seconds": None,
        "stale": False,
        "server_status": entry.get("status") if isinstance(entry.get("status"), str) else None,
        "sitac": {"theatre": theatre, "player_side": "blue", "live_only": True, "zones": []},
    }


async def campaign_is_private(key: str) -> bool:
    """Whether a campaign is private: its DCS server has a password, as the bot says in its list (VMCT
    FEAT-CAMPAIGN-SITAC-ACCESS). Private when the bot does not say `false`: a campaign the list does not hold, a bot too
    old to say, or a bot that cannot answer, never opens a campaign wider than its server.

    A server map's key (`server:<name>`) is private when the server has a password in the bot's server list, or when
    the list does not hold it or the bot does not answer."""
    server = server_of_key(key)
    if server is not None:
        try:
            entry = await _server_entry(server)
        except CampaignBotError:
            return True
        return entry is None or entry.get("password") != ""
    try:
        campaigns = await get_campaign_list()
    except CampaignBotError:
        return True
    entry = next((c for c in campaigns if c.get("key") == key), None)
    return entry is None or entry.get("private") is not False


async def get_campaign_sitac(key: str, view: str) -> dict:
    """One campaign's SITAC envelope in the given view (see CAMPAIGN_VIEWS). Raises CampaignBotError."""
    if view not in CAMPAIGN_VIEWS:
        raise ValueError(view)
    cache_key = (key, view)
    if cache_key in campaign_sitac_cache:
        return campaign_sitac_cache[cache_key]
    data = await _campaign_get("sitac", {"key": key, "view": view})
    if not isinstance(data, dict) or not isinstance(data.get("sitac"), dict):
        raise CampaignBotError(503, "bot_error")
    campaign_sitac_cache[cache_key] = data
    return data


async def restore_campaign_copy(key: str, copy: str, *, role: str, by: str, warn: bool, delay: int) -> dict:
    """Ask the bot to restore a copy of a campaign's save history (it answers 202 and runs it in the background).

    `role` is `game_master` or `admin`, as the site decided it. Raises CampaignBotError (409 `players_connected`,
    `restore_running` or `server_unknown`, 404 `unknown_copy`, 503 `history_disabled`...).
    """
    params = {
        "key": key,
        "copy": copy,
        "role": role,
        "by": by,
        "warn": "true" if warn else "false",
        "delay": str(delay),
    }
    data = await _campaign_request("POST", "history/restore", params)
    if not isinstance(data, dict):
        raise CampaignBotError(503, "bot_error")
    return data


# --- Campaign map, a website user's action (/serverapi/campaign/action) ---
#
# VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER: a VEAF marker command at a map point, or an action of the players' campaign
# menu. The site says who acts and for which campaign role; the bot bounds the rate and waits for the mission, which
# checks the role's level as in game. Nothing is cached.

#: The fields of an action the site hands to the bot; the bot keeps its own whitelist too
#: Seconds the site waits for an action's answer: longer than the bot waits for the mission (10 s), so that an action
#: the mission ran late is told as done, or as the bot's `no_answer`, never as a site timeout the user would retry
ACTION_TIMEOUT = 20.0

ACTION_FIELDS = ("kind", "lat", "lon", "text", "action", "item", "target", "upgrade", "zone", "from", "to", "side")


async def run_campaign_action(key: str, user: str, role: str, action: dict, discord_id: str | None = None) -> dict:
    """Hand one action to the campaign's mission and return its answer (`ok`, `reason`, `message`).

    *discord_id*, the Discord id of a user who logs in with Discord, lets the bot give the level the in-game table
    gives (VMCT FEAT-CAMPAIGN-SITAC-ACCESS); without it a pilot acts at the base level.

    Raises CampaignBotError: the bot's 403, 404, 409, 422, 429 (`rate_limited`) and 504 (`no_answer`) keep their status
    and reason; anything else becomes 503.
    """
    body = {k: v for k, v in action.items() if k in ACTION_FIELDS and v is not None}
    params = {**_target(key), "user": user, "role": role}
    if discord_id and discord_id.isdigit():
        params["discord_id"] = discord_id
    data = await _campaign_request(
        "POST", "action", params, body=body, keep=(403, 422, 429, 504), timeout=ACTION_TIMEOUT
    )
    if not isinstance(data, dict):
        raise CampaignBotError(503, "bot_error")
    return data


# --- A server's tactical notes (/serverapi/campaign/action, kind `notes`) ---


async def push_server_notes(key: str, user: str, role: str, theatre: str, notes: list[dict]) -> bool:
    """Hand the bot the whole set of a server's tactical notes for a theatre (VMCT FEAT-SITAC-LIVE-FEEDBACK): it draws
    them on the F10 map, and again each time a mission starts. True when a running mission says it drew them.

    Raises CampaignBotError: the bot is out of reach, or too old to know the notes."""
    body = {"kind": "notes", "theatre": theatre, "notes": notes}
    params = {**_target(key), "user": user, "role": role}
    data = await _campaign_request("POST", "action", params, body=body, timeout=POINT_TIMEOUT)
    return isinstance(data, dict) and data.get("drawn") is True


# --- Campaign map, DCS's answer for a point (/serverapi/campaign/point) ---
#
# VMCT FEAT-CAMPAIGN-SITAC-ELEVATION: a markpoint or a click on an empty point of the map asks the bot, which asks the
# hook environment of the campaign's server for the terrain elevation, DCS's MGRS and its lat/lon. The site has no
# terrain of its own. Nothing is cached: a point is asked once, and the page keeps the answer.

#: Seconds the site waits for a point: longer than the bot waits for DCS (5 s)
POINT_TIMEOUT = 10.0


async def get_campaign_point(key: str, user: str, role: str, lat: float, lon: float) -> dict:
    """DCS's `elevation` (m), `mgrs`, `latitude`, `longitude` and `theatre` for a point of a campaign's map.

    Raises CampaignBotError: the bot's 403, 404, 409 (`server_not_running`, `other_theatre`), 422 (`outside_theatre`),
    429 (`rate_limited`), 502 (`dcs_error`) and 504 (`no_answer`) keep their status and reason; anything else becomes 503.
    """
    params = {**_target(key), "user": user, "role": role, "lat": repr(float(lat)), "lon": repr(float(lon))}
    data = await _campaign_request("GET", "point", params, keep=(403, 422, 429, 502, 504), timeout=POINT_TIMEOUT)
    if not isinstance(data, dict) or not isinstance(data.get("elevation"), (int, float)):
        raise CampaignBotError(503, "bot_error")
    return data


# --- Campaign map, real time (/serverapi/campaign/live*) ---
#
# The "Temps réel" switch of the game master (view `full`) and of every base pilot (view `advanced`, cut by the bot to
# the players' side and the detected enemy aircraft): the page opens a lease on the bot (the mission then sends the
# players every second and the ground units every few seconds, for 60 s), renews it every 30 s and reads the live
# tables every second. The bot counts the captures the mission pushed (`refresh.seq`); when the count moves, the cached
# SITAC of that campaign is dropped, so the next read shows the zone's new owner.
#
# One bot read per campaign, view and side, whatever the number of viewers (VMCT FEAT-CAMPAIGN-SITAC-ACCESS 04): a live answer
# serves every browser for LIVE_SECONDS, and requests arriving while a read is in flight wait for it instead of
# starting their own. The lease is one per mission: it is forwarded to the bot at most every LEASE_FORWARD_SECONDS,
# whoever asks, and stays open while any viewer renews it. The backend runs one uvicorn worker, so this memory is shared
# by every request. A failure is never kept: the next request asks again.

#: the last `refresh.seq` seen, per campaign key
campaign_refresh_seen: dict[str, int] = {}

#: seconds a live answer serves every viewer of that campaign and view: the browsers read every second
LIVE_SECONDS = 1.0
#: the ages the bot gives its live tables, in seconds when it answered
LIVE_AGES = ("players_age_seconds", "units_age_seconds")
#: seconds between two leases forwarded to the bot for a campaign: well under its 60 s lease, and under the browsers'
#: 30 s (`LEASE_RENEW_MS`) so a lone viewer's renewal always goes through. The SITAC recorder asks at every read, so
#: while it records the bot gets a lease every 20 s; a viewer alone, every 30 s (FIX-SITE-DOC-REVIEW-6-44 05)
LEASE_FORWARD_SECONDS = 20.0


class _Shared:
    """One bot call per key at a time, its answer kept for *ttl* seconds; concurrent callers share the call in flight.

    The call runs in its own task: a caller that goes away (its browser closed) cancels only its own wait, never the
    call the others wait for. A call that raises is shared with the callers waiting for it, and never kept. `clock` is
    `time.monotonic` but in tests.
    """

    def __init__(self, ttl: float, clock=time.monotonic):
        self.ttl = ttl
        self.clock = clock
        self._answers: dict[object, tuple[float, dict]] = {}
        self._inflight: dict[object, asyncio.Task] = {}

    def clear(self) -> None:
        self._answers.clear()
        self._inflight.clear()

    def age(self, key: object) -> float:
        """Seconds since the answer kept for *key* came; 0 when there is none."""
        kept = self._answers.get(key)
        return self.clock() - kept[0] if kept is not None else 0.0

    async def get(self, key: object, fetch, max_age: float | None = None) -> dict:
        """The answer kept, when younger than *max_age* (the ttl by default), else a new one."""
        kept = self._answers.get(key)
        if kept is not None and self.clock() - kept[0] < (self.ttl if max_age is None else min(self.ttl, max_age)):
            return kept[1]
        task = self._inflight.get(key)
        if task is None:
            task = asyncio.ensure_future(self._run(key, fetch))
            # a failure every caller gave up on is not logged as never retrieved
            task.add_done_callback(lambda t: t.cancelled() or t.exception())
            self._inflight[key] = task
        return await asyncio.shield(task)

    async def _run(self, key: object, fetch) -> dict:
        try:
            data = await fetch()
            self._answers[key] = (self.clock(), data)
            return data
        finally:
            self._inflight.pop(key, None)


campaign_live_shared = _Shared(LIVE_SECONDS)
campaign_lease_shared = _Shared(LEASE_FORWARD_SECONDS)


async def open_campaign_lease(key: str, view: str) -> dict:
    """Open or renew the live feed of a campaign, for the bot's default lease; `view` (`full` or `advanced`) changes
    nothing to the lease, which is one per mission and forwarded at most every LEASE_FORWARD_SECONDS. Raises
    CampaignBotError."""

    async def fetch() -> dict:
        data = await _campaign_request("POST", "live/lease", {**_target(key), "view": view})
        if not isinstance(data, dict):
            raise CampaignBotError(503, "bot_error")
        return data

    return await campaign_lease_shared.get(key, fetch)


#: the read of a server map that also brings the sides of the slots: the pilots' own (`get_slot_side`)
SLOTS_VIEW, SLOTS_SIDE = "advanced", "blue"


async def get_campaign_live(key: str, view: str, side: str | None = None) -> dict:
    """The live tables of a campaign in `view` (`full` or `advanced`), empty lists while no lease runs; one bot read per
    campaign, view and side every LIVE_SECONDS, whatever the number of viewers. *side* (`blue` or `red`) is the side a
    server map is cut for, None for a campaign. Raises CampaignBotError.

    Never holds the bot's `slots`: they name the players by UCID, and this answer goes to the browser."""
    data = await _shared_live(key, view, side)
    return {k: v for k, v in data.items() if k != "slots"}


async def get_slot_side(key: str, ucid: str | None) -> str:
    """The side a pilot reads a server map for (VMCT FEAT-SITAC-PILOT-SIDE-BY-SLOT): `red` or `blue`, the slot his DCS
    player *ucid* holds on that server now; `blue` without a player, when he is not there or holds no slot, or when the
    bot is too old to say. A server whose mission is a campaign's: its players' side, whatever his slot.

    The bot gives the slots with the blue table the pilots share, so this costs no read of its own while a blue pilot
    watches, and one a second at most otherwise. Raises CampaignBotError."""
    data = await _shared_live(key, SLOTS_VIEW, SLOTS_SIDE)
    if data.get("side") == "red":  # blue was asked: the mission imposes its players' side
        return "red"
    slots = data.get("slots")
    held = slots.get(ucid) if ucid and isinstance(slots, dict) else None
    return "red" if held == "red" else "blue"


async def _shared_live(key: str, view: str, side: str | None) -> dict:
    return await campaign_live_shared.get((key, view, side), lambda: _read_campaign_live(key, view, side))


async def recorded_live(key: str, view: str, side: str | None, max_age: float) -> dict:
    """The live tables for the SITAC's recorder: the viewers' read when it is younger than *max_age* seconds, else a
    new one, which serves them in turn. The ages of the tables count the time the answer was kept: the replay places
    the aircraft by them."""
    shared = (key, view, side)
    data = await campaign_live_shared.get(shared, lambda: _read_campaign_live(key, view, side), max_age)
    kept = campaign_live_shared.age(shared)
    ages = {k: round(data[k] + kept, 1) for k in LIVE_AGES if isinstance(data.get(k), (int, float))}
    return {**data, **ages}


async def _read_campaign_live(key: str, view: str, side: str | None = None) -> dict:
    params = {**_target(key), "view": view}
    if side:
        params["side"] = side
        if (view, side) == (SLOTS_VIEW, SLOTS_SIDE):
            params["slots"] = "true"
    data = await _campaign_get("live", params)
    if not isinstance(data, dict):
        raise CampaignBotError(503, "bot_error")
    # A bot without VEAF/DCSServerBot#20 ignores `view` and serves `full` with no `view` in its answer: fine for the
    # game master, never for the controller
    if data.get("view", "full") != view:
        raise CampaignBotError(503, "bot_outdated")
    # below the game master, only the weapons in flight his side fired (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS 04), whatever
    # the bot answered; `side` is the one it cut the tables for, and without it no weapon goes
    if view != "full":
        own, weapons = data.get("side"), data.get("weapons")
        kept = (
            [w for w in weapons if isinstance(w, dict) and own and w.get("side") == own]
            if isinstance(weapons, list)
            else []
        )
        data = {**data, "weapons": kept}
        # and his side's bullseye alone, on a server's map (VMCT FEAT-SITAC-LIVE-GAPS)
        bullseye = data.pop("bullseye", None)
        if own and isinstance(bullseye, dict) and own in bullseye:
            data["bullseye"] = {own: bullseye[own]}
    refresh = data.get("refresh")
    seq = refresh.get("seq") if isinstance(refresh, dict) else None
    if isinstance(seq, int):
        if campaign_refresh_seen.get(key, seq) != seq:
            for cache_key in [k for k in campaign_sitac_cache if k[0] == key]:
                campaign_sitac_cache.pop(cache_key, None)
        campaign_refresh_seen[key] = seq
    return data


# --- Tacview replays (/api/v1/replays, bot 3.0.5.7) ---
#
# The bot indexes the Tacview files its servers record (kept as long as its `delete_after` says) and serves them outside the /serverapi
# prefix. Every answer is the bot's envelope `{status, message, [code], **data}`; a refusal keeps its HTTP status
# (404 for an unknown recording or flight, 400 for a malformed date, 409 when the download surface is busy).

REPLAYS_PATH = "/api/v1/replays"

#: the bot answers a clip only once its first piece is ready, and it trims the flight out of the file first
REPLAY_DOWNLOAD_TIMEOUT = httpx.Timeout(10.0, read=120.0)


class ReplayBotError(Exception):
    """The bot refused a replay read or could not be reached; `status_code` is what the site answers."""

    def __init__(self, status_code: int, message: str):
        super().__init__(f"{status_code} {message}")
        self.status_code = status_code
        self.message = message


def _replay_refusal(resp: httpx.Response, path: str) -> ReplayBotError:
    """The site's answer to a bot refusal: 404 and 400 as they are, a busy bot or a missing route as 503."""
    try:
        body = resp.json()
    except ValueError:
        body = None
    message = body.get("message") if isinstance(body, dict) and isinstance(body.get("message"), str) else ""
    if resp.status_code in (400, 404):
        # a 404 without the bot's envelope is a bot that does not serve the replays at all (older than 3.0.5.7)
        if resp.status_code == 404 and not isinstance(body, dict):
            logger.warning("DCSServerBot does not serve %s (404)", path)
            return ReplayBotError(503, "replays_unavailable")
        return ReplayBotError(resp.status_code, message or "bot_refused")
    if resp.status_code in (409, 429, 503):
        return ReplayBotError(503, "bot_busy")
    logger.warning("DCSServerBot %s answered HTTP %s", path, resp.status_code)
    return ReplayBotError(503, "bot_error")


async def _replay_get(path: str, params: dict[str, str | int] | None = None) -> dict:
    """GET /api/v1/replays<path>: the bot's envelope as a dict. Raises ReplayBotError."""
    url = f"{settings.API_DCSSERVERBOT_URL}{REPLAYS_PATH}{path}"
    try:
        async with _client() as client:
            resp = await client.get(url, params=params)
    except httpx.HTTPError as exc:
        logger.warning("DCSServerBot %s%s unreachable: %r", REPLAYS_PATH, path, exc)
        raise ReplayBotError(503, "bot_unreachable") from exc
    if resp.status_code != 200:
        raise _replay_refusal(resp, f"{REPLAYS_PATH}{path}")
    try:
        data = resp.json()
    except ValueError as exc:
        raise ReplayBotError(503, "bot_error") from exc
    if not isinstance(data, dict):
        raise ReplayBotError(503, "bot_error")
    return data


async def get_replays(
    *,
    ucid: str | None = None,
    pilot: str | None = None,
    server_name: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    offset: int = 0,
    limit: int = 25,
    hide_empty: bool = False,
) -> dict:
    """One page of the replay index, newest first: `{rows, total, offset, limit, indexed}`.

    *ucid* keeps the recordings where an aircraft resolved to that DCS player (exact, bot fork VEAF/DCSServerBot);
    *pilot* is a contains match on the pilot names of the aircraft;
    *date_from* / *date_to* are inclusive UTC days, `YYYY-MM-DD`;
    *hide_empty* leaves out the recordings nobody flew in: under 120 s, or no aircraft resolved to a player (bot fork
    VEAF/DCSServerBot#38; an older bot ignores it and lists them all). Raises ReplayBotError.
    """
    params: dict[str, str | int] = {"offset": offset, "limit": limit}
    if hide_empty:
        params["hide_empty"] = "true"
    for key, value in (
        ("ucid", ucid),
        ("pilot", pilot),
        ("server_name", server_name),
        ("date_from", date_from),
        ("date_to", date_to),
    ):
        if value:
            params[key] = value
    return await _replay_get("", params)


async def get_replay_pilots(query: str, limit: int = 25) -> dict:
    """The pilot names the recordings carry that contain *query* (two characters at least): `{query, pilots}`."""
    return await _replay_get("/pilots", {"query": query, "limit": limit})


async def get_replay(recording_id: int) -> dict:
    """One recording and its aircraft, each with its `player_ucid`: `{recording, aircraft}`. Raises ReplayBotError
    (404 when unknown)."""
    return await _replay_get(f"/{recording_id}")


async def get_replay_clock(recording_id: int) -> dict:
    """The clock rows of a recording's mission (`serverstats`, one a minute, kept 30 days), from the file's start:
    `{samples: [{time, status, mission_time}]}`. Raises ReplayBotError (404 when the bot has none, or is older than
    the route, VEAF/DCSServerBot `GET /api/v1/replays/{id}/clock`)."""
    return await _replay_get(f"/{recording_id}/clock")


class ReplayDownload:
    """An open download from the bot: its headers, and its body read piece by piece, never whole."""

    def __init__(self, client: httpx.AsyncClient, resp: httpx.Response):
        self._client = client
        self._resp = resp
        self.media_type = resp.headers.get("content-type") or "application/octet-stream"
        self.content_disposition = resp.headers.get("content-disposition")
        self.content_length = resp.headers.get("content-length")

    async def body(self):
        """The file's bytes as the bot sends them; the connection to the bot closes when the body ends or stops."""
        try:
            async for chunk in self._resp.aiter_bytes():
                yield chunk
        finally:
            await self.aclose()

    async def aclose(self) -> None:
        await self._resp.aclose()
        await self._client.aclose()


async def open_replay_download(recording_id: int, flight: int | None = None) -> ReplayDownload:
    """Start the download of a recording, or of one flight trimmed out of it (*flight*: the Tacview object id).

    The status is read before returning, so a refusal is a ReplayBotError and never a truncated file.
    """
    url = f"{settings.API_DCSSERVERBOT_URL}{REPLAYS_PATH}/{recording_id}/download"
    params = {"flight": str(flight)} if flight is not None else None
    client = _client()
    try:
        resp = await client.send(
            client.build_request("GET", url, params=params, timeout=REPLAY_DOWNLOAD_TIMEOUT), stream=True
        )
    except httpx.HTTPError as exc:
        await client.aclose()
        logger.warning("DCSServerBot replay download %s unreachable: %r", recording_id, exc)
        raise ReplayBotError(503, "bot_unreachable") from exc
    if resp.status_code != 200:
        try:
            await resp.aread()
            error = _replay_refusal(resp, f"{REPLAYS_PATH}/{{id}}/download")
        finally:
            await resp.aclose()
            await client.aclose()
        raise error
    return ReplayDownload(client, resp)


# --- Missions sent from the site (/serverapi/instance/missions, /serverapi/mission/upload) ---

# The bot stages the file in its database, then writes it on the server's node
MISSION_UPLOAD_TIMEOUT = 180.0


class MissionBotError(Exception):
    """The bot refused or could not answer; `message` is its own sentence when it gave one."""

    def __init__(self, status_code: int, reason: str, message: str | None = None):
        super().__init__(f"{status_code} {reason}")
        self.status_code = status_code
        self.reason = reason
        self.message = message


def _mission_error(resp: httpx.Response) -> MissionBotError:
    try:
        detail = resp.json().get("detail")
    except (ValueError, AttributeError):
        detail = None
    if isinstance(detail, dict):
        message = detail.get("message")
        return MissionBotError(resp.status_code, str(detail.get("reason") or "bot_refused"), message)
    return MissionBotError(resp.status_code, "bot_refused", detail if isinstance(detail, str) else None)


async def get_missions(server_name: str) -> tuple[list[str], list[str]]:
    """The folders of a server's missions directory and its .miz files, `/`-separated. Raises MissionBotError.

    Never cached: the page must see what was just sent. A bot older than the folders' field is refused, as it would
    also ignore the folder and the overwrite of an upload.
    """
    try:
        async with _client() as client:
            resp = await client.get(
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/instance/missions", params={"server_name": server_name}
            )
    except httpx.HTTPError as exc:
        logger.warning("DCSServerBot /instance/missions for %s unreachable: %r", server_name, exc)
        raise MissionBotError(503, "bot_unreachable") from exc
    if resp.status_code != 200:
        logger.warning("DCSServerBot /instance/missions for %s answered HTTP %s", server_name, resp.status_code)
        raise _mission_error(resp)
    try:
        data = resp.json()
        folders = data["folders"]
        # the bot runs on Windows: its relative paths have backslashes
        missions = [m["path"].replace("\\", "/") for m in data["missions"]]
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise MissionBotError(503, "bot_too_old") from exc
    return folders, [m for m in missions if m.lower().endswith(".miz")]


async def upload_mission(server_name: str, folder: str, filename: str, file: BinaryIO, *, overwrite: bool) -> None:
    """Hand the bot a mission for one server, without loading it. Raises MissionBotError."""
    try:
        async with _client() as client:
            resp = await client.post(
                f"{settings.API_DCSSERVERBOT_URL}/serverapi/mission/upload",
                params={"server_name": server_name},
                data={
                    "filename": filename,
                    "folder": folder,
                    "overwrite": "true" if overwrite else "false",
                    "load_after": "false",
                },
                files={"file": ("mission.miz", file, "application/octet-stream")},
                timeout=MISSION_UPLOAD_TIMEOUT,
            )
    except httpx.HTTPError as exc:
        logger.warning("DCSServerBot /mission/upload for %s failed: %r", server_name, exc)
        raise MissionBotError(503, "bot_unreachable") from exc
    if resp.status_code != 200:
        logger.warning("DCSServerBot /mission/upload for %s answered HTTP %s", server_name, resp.status_code)
        raise _mission_error(resp)

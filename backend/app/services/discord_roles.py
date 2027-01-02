"""Discord role lookup for page access, through the site's Discord bot (REST API).

Reads one guild member (GET /guilds/{guild}/members/{user}) and the guild roles
(GET /guilds/{guild}/roles). Neither call needs the privileged GUILD_MEMBERS intent,
which only gates member lists and member events on the Gateway.
"""

import asyncio
import logging
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from urllib.parse import quote, urlencode

import httpx
from cachetools import TTLCache

from app.auth.permissions import is_granted_to_level
from app.config import settings
from app.models.content import Page
from app.models.user import User

logger = logging.getLogger(__name__)

DISCORD_API = "https://discord.com/api/v10"
_TIMEOUT = 5.0
# Until when (time.monotonic) a call may wait for Discord's rate limit to pass; 0: never, a 429 is an outage
_wait_until: ContextVar[float] = ContextVar("discord_wait_until", default=0.0)

# Short caches: a role change on Discord shows on the site within a few minutes
_member_roles_cache: TTLCache = TTLCache(maxsize=2000, ttl=180)  # discord_id -> frozenset of role ids
_guild_roles_cache: TTLCache = TTLCache(maxsize=1, ttl=300)  # "roles" -> the guild's raw role objects


class DiscordUnavailableError(Exception):
    """Discord could not be asked (not configured, network error, error status)."""


class DiscordRefusedError(Exception):
    """Discord answered no to a write: the bot may not change this role, or the role or the member is gone."""


def clear_caches() -> None:
    _member_roles_cache.clear()
    _guild_roles_cache.clear()


@contextmanager
def waiting_for_discord(seconds: float) -> Iterator[None]:
    """Inside, a call past Discord's rate limit (HTTP 429) waits its turn, for `seconds` in all.

    For the work that reads many members. Everywhere else a 429 fails at once: a login or a page must not hang, with
    its database connection, because another reader used up the limit.
    """
    token = _wait_until.set(time.monotonic() + seconds)
    try:
        yield
    finally:
        _wait_until.reset(token)


def _normalize(name: str) -> str:
    # Exact match on purpose: Discord role names are not unique, a looser match widens access
    return name.strip()


def _retry_after(resp: httpx.Response) -> float:
    """Seconds Discord asks to wait after a 429; a second when it does not say."""
    try:
        return max(float(resp.headers.get("Retry-After", 1)), 0.1)
    except ValueError:
        return 1.0


async def _get(client: httpx.AsyncClient, path: str) -> httpx.Response:
    """GET on Discord's API. A 429 is asked again only inside waiting_for_discord."""
    while True:
        try:
            resp = await client.get(
                f"{DISCORD_API}{path}", headers={"Authorization": f"Bot {settings.DISCORD_BOT_TOKEN}"}
            )
        except httpx.HTTPError as exc:
            raise DiscordUnavailableError(f"GET {path}: {exc!r}") from exc
        if resp.status_code != 429:
            return resp
        delay = _retry_after(resp)
        if time.monotonic() + delay > _wait_until.get():
            return resp
        await asyncio.sleep(delay)


async def _guild_role_objects(client: httpx.AsyncClient) -> list[dict]:
    if "roles" in _guild_roles_cache:
        return _guild_roles_cache["roles"]
    resp = await _get(client, f"/guilds/{settings.DISCORD_GUILD_ID}/roles")
    if resp.status_code != 200:
        raise DiscordUnavailableError(f"GET guild roles: HTTP {resp.status_code}")
    roles = resp.json()
    _guild_roles_cache["roles"] = roles
    return roles


async def _guild_roles(client: httpx.AsyncClient) -> dict[str, str]:
    return {str(r["id"]): r["name"] for r in await _guild_role_objects(client)}


async def get_guild_roles() -> list[dict]:
    """The roles of the VEAF Discord server, in Discord's order (top of the list first), without ＠everyone (its id
    is the guild's).

    Each role: id, name, color (0xRRGGBB, 0 = no colour), position, managed. A managed role is one Discord hands out by
    itself (a bot's own role, « Server Booster »): the admin dropdown leaves it out, but the table of mappings still
    names it, as a mapping may already point at it.
    Raises DiscordUnavailableError when Discord cannot answer.
    """
    if not settings.DISCORD_BOT_TOKEN or not settings.DISCORD_GUILD_ID:
        raise DiscordUnavailableError("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set")
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        raw = await _guild_role_objects(client)
    roles = [
        {
            "id": str(r["id"]),
            "name": r["name"],
            "color": int(r.get("color") or 0),
            "position": int(r.get("position") or 0),
            "managed": bool(r.get("managed")),
        }
        for r in raw
        if str(r["id"]) != str(settings.DISCORD_GUILD_ID)
    ]
    # Discord lists the highest position first; equal positions fall back to the id, as Discord does
    roles.sort(key=lambda r: (-r["position"], int(r["id"]) if r["id"].isdigit() else 0))
    return roles


async def _member_role_ids(client: httpx.AsyncClient, discord_id: str) -> frozenset[str]:
    if discord_id in _member_roles_cache:
        return _member_roles_cache[discord_id]
    resp = await _get(client, f"/guilds/{settings.DISCORD_GUILD_ID}/members/{discord_id}")
    if resp.status_code == 404:
        # Not (or no longer) on the VEAF Discord server: no role
        role_ids: frozenset[str] = frozenset()
    elif resp.status_code == 200:
        role_ids = frozenset(str(r) for r in resp.json().get("roles", []))
    else:
        raise DiscordUnavailableError(f"GET guild member: HTTP {resp.status_code}")
    _member_roles_cache[discord_id] = role_ids
    return role_ids


def forget_member(discord_id: str) -> None:
    """The next lookup of this member asks Discord, for a right too strong for a role 3 minutes old."""
    _member_roles_cache.pop(discord_id, None)


def forget_guild_roles() -> None:
    """The next lookup of the server's roles asks Discord, to tell a role nobody holds from a deleted one."""
    _guild_roles_cache.clear()


async def get_member_role_ids(discord_id: str) -> frozenset[str]:
    """Ids of the member's roles on the VEAF Discord server (empty when not on it).

    Raises DiscordUnavailableError when Discord cannot answer.
    """
    if not settings.DISCORD_BOT_TOKEN or not settings.DISCORD_GUILD_ID:
        raise DiscordUnavailableError("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set")
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        return await _member_role_ids(client, discord_id)


def _check_configured() -> None:
    if not settings.DISCORD_BOT_TOKEN or not settings.DISCORD_GUILD_ID:
        raise DiscordUnavailableError("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set")


async def search_members(query: str, limit: int) -> list[dict]:
    """Raw members of the VEAF Discord server whose username or server nickname starts with `query`.

    Raises DiscordUnavailableError when Discord cannot answer.
    """
    _check_configured()
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        params = urlencode({"query": query, "limit": limit})
        resp = await _get(client, f"/guilds/{settings.DISCORD_GUILD_ID}/members/search?{params}")
    if resp.status_code != 200:
        raise DiscordUnavailableError(f"GET guild members search: HTTP {resp.status_code}")
    return resp.json()


async def get_member(discord_id: str) -> dict | None:
    """The raw member, read now past the cache; None when not on the VEAF Discord server.

    Raises DiscordUnavailableError when Discord cannot answer.
    """
    _check_configured()
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        resp = await _get(client, f"/guilds/{settings.DISCORD_GUILD_ID}/members/{discord_id}")
    if resp.status_code == 404:
        return None
    if resp.status_code != 200:
        raise DiscordUnavailableError(f"GET guild member: HTTP {resp.status_code}")
    return resp.json()


async def set_member_role(discord_id: str, role_id: str, *, given: bool, reason: str) -> None:
    """Give a role to a member, or take it back. `reason` goes in Discord's audit log.

    The bot needs « Gérer les rôles », and a role of its own above this one. Raises DiscordRefusedError when Discord
    says no, DiscordUnavailableError when it cannot answer.
    """
    _check_configured()
    path = f"/guilds/{settings.DISCORD_GUILD_ID}/members/{discord_id}/roles/{role_id}"
    headers = {
        "Authorization": f"Bot {settings.DISCORD_BOT_TOKEN}",
        "X-Audit-Log-Reason": quote(reason[:120]),  # 512 characters at most once encoded
    }
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            resp = await client.request("PUT" if given else "DELETE", f"{DISCORD_API}{path}", headers=headers)
    except httpx.HTTPError as exc:
        raise DiscordUnavailableError(f"change of a member's role: {exc!r}") from exc
    finally:
        forget_member(discord_id)  # even without an answer, the change may be done
    if resp.status_code in (403, 404):
        raise DiscordRefusedError(f"change of a member's role: HTTP {resp.status_code} {resp.text[:200]}")
    if resp.status_code != 204:
        raise DiscordUnavailableError(f"change of a member's role: HTTP {resp.status_code}")


async def get_member_role_names(discord_id: str) -> set[str]:
    """Names (stripped) of the member's roles on the VEAF Discord server.

    A name carried by more than one role of the server is left out: it cannot tell which
    role a page meant, so it never grants access. Raises DiscordUnavailableError when
    Discord cannot answer.
    """
    if not settings.DISCORD_BOT_TOKEN or not settings.DISCORD_GUILD_ID:
        raise DiscordUnavailableError("DISCORD_BOT_TOKEN or DISCORD_GUILD_ID is not set")
    async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
        role_ids = await _member_role_ids(client, discord_id)
        if not role_ids:
            return set()
        roles = await _guild_roles(client)
    names = [_normalize(name) for name in roles.values()]
    ambiguous = {name for name in names if names.count(name) > 1}
    member_names = {_normalize(roles[r]) for r in role_ids if r in roles}
    if member_names & ambiguous:
        logger.warning("Discord role names carried by several roles, ignored: %s", sorted(member_names & ambiguous))
    return member_names - ambiguous


class PageAccessChecker:
    """Decides whether one user may open pages; asks Discord at most once per checker."""

    def __init__(self, user: User | None):
        self._user = user
        self._role_names: set[str] | None = None
        self._discord_failed = False

    async def _user_role_names(self) -> set[str]:
        if self._role_names is None and not self._discord_failed:
            try:
                self._role_names = await get_member_role_names(self._user.discord_id)
            except DiscordUnavailableError as exc:
                logger.warning("Discord role lookup failed for user %s, access refused: %s", self._user.id, exc)
                self._discord_failed = True
        return self._role_names or set()

    async def can_open(self, page: Page) -> bool:
        if not is_granted_to_level(self._user, page.restriction):
            return False
        required = {_normalize(r) for r in (page.discord_roles or []) if r.strip()}
        if not required:
            return True
        if self._user is None:
            return False
        if self._user.is_admin:
            return True
        if not self._user.discord_id:
            return False
        return bool(required & await self._user_role_names())

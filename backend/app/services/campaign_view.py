"""Which campaign view a user gets, and what a view may carry.

The bot builds each view, but the site does not rely on it alone: a block is trimmed here to what the
view allows before it leaves the server, so a visitor never receives `units`, `losses`, `supply` or the enemy's resources
even if the bot (or its cache) answered with more. The players' side is the block's `player_side` (`blue` or
`red`), blue when absent or unknown.
"""

from app.models.user import User
from app.services.discord_role_sync import ROLE_CAMPAIGN_ADVANCED, ROLE_CAMPAIGN_CONTROLLER, ROLE_CAMPAIGN_GAMEMASTER

# Per-side keys of the block; below the game master, only the players' side is kept
SIDE_KEYED = ("sides", "supply")
# What a side's entry of `sides` keeps for the game master alone: the base it concentrates its defence on when short of
# aircraft (VMCT FEAT-CAMPAIGN-AIR-ECONOMY); its air stock, `air`, goes with its side like `resources`
GAMEMASTER_SIDE_KEYS = ("priority_base",)
PLAYER_SIDES = ("blue", "red")
DEFAULT_PLAYER_SIDE = "blue"


def player_side(sitac: dict) -> str:
    """The side the players fly: the block's `player_side` when it is `blue` or `red`, else `blue`."""
    side = sitac.get("player_side")
    return side if side in PLAYER_SIDES else DEFAULT_PLAYER_SIDE


def view_for(user: User | None) -> str:
    """The only place that picks the view: the highest campaign role the user holds.

    Game master -> `full`, advanced pilot or controller -> `advanced`; the visitor role (`ROLE_CAMPAIGN_MAP`), any
    other user and an anonymous visitor -> `public`. Nothing the visitor sends (query string, header) takes part.
    """
    if user is None:
        return "public"
    if user.has_role(ROLE_CAMPAIGN_GAMEMASTER):
        return "full"
    if user.has_role(ROLE_CAMPAIGN_ADVANCED) or user.has_role(ROLE_CAMPAIGN_CONTROLLER):
        return "advanced"
    return "public"


def live_view_for(user: User | None) -> str | None:
    """The view of the live feed the user may read, or None when real time is not theirs.

    Game master -> `full`, controller -> `advanced` (the bot keeps the players' side and the detected enemy aircraft);
    anyone else, the advanced pilot included -> None.
    """
    if user is None:
        return None
    if user.has_role(ROLE_CAMPAIGN_GAMEMASTER):
        return "full"
    if user.has_role(ROLE_CAMPAIGN_CONTROLLER):
        return "advanced"
    return None


def action_role(user: User | None) -> str | None:
    """The role the bot acts for in a running mission (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): its highest campaign role.

    Game master -> `game_master`, controller -> `controller`, advanced pilot -> `advanced`; anyone else acts on
    nothing (None). The bot maps the role to a VEAF security level and the mission checks that level as in game.
    """
    if user is None:
        return None
    if user.has_role(ROLE_CAMPAIGN_GAMEMASTER):
        return "game_master"
    if user.has_role(ROLE_CAMPAIGN_CONTROLLER):
        return "controller"
    if user.has_role(ROLE_CAMPAIGN_ADVANCED):
        return "advanced"
    return None


def restrict_sitac(sitac: dict, view: str) -> dict:
    """A copy of the block holding only what *view* allows (the input, which may be cached, is not changed).

    `full` keeps everything; `advanced` keeps `units`, `losses`, the players' `supply` and the campaign menu `shop`;
    anything else (the public view, or an unknown name) drops `units`, `losses`, `supply` and `shop` altogether;
    below `full`, `sides` keeps only the players' side, without its `priority_base`, and a zone loses `wake_reason` (why the dormancy keeps it awake: the game master's information), its `bans`,
    and the `assaults` of the other side.
    """
    if view == "full":
        return sitac
    # the players' campaign menu (`shop`) is offered from the advanced pilot up, like what it acts on
    advanced_only = ("units", "losses", "supply", "shop")
    own = player_side(sitac)
    out = {k: v for k, v in sitac.items() if k not in advanced_only or view == "advanced"}
    for key in SIDE_KEYED:
        value = out.get(key)
        if isinstance(value, dict):
            out[key] = {side: v for side, v in value.items() if side == own}
    sides = out.get("sides")
    if isinstance(sides, dict):
        out["sides"] = {
            side: {k: v for k, v in entry.items() if k not in GAMEMASTER_SIDE_KEYS}
            if isinstance(entry, dict)
            else entry
            for side, entry in sides.items()
        }
    zones = out.get("zones")
    if isinstance(zones, list):
        out["zones"] = [_restrict_zone(z, own) if isinstance(z, dict) else z for z in zones]
    return out


def _restrict_zone(zone: dict, own: str) -> dict:
    """A zone below the game master: no `wake_reason` nor `bans` (sorties the AI gave up), and only the assault
    convoys of the players' side announced on it (FEAT-CAMPAIGN-REX-FEEDBACK-2026-12-12 08)."""
    out = {k: v for k, v in zone.items() if k not in ("wake_reason", "bans")}
    assaults = out.get("assaults")
    if isinstance(assaults, list):
        out["assaults"] = [a for a in assaults if isinstance(a, dict) and a.get("side") == own]
    return out

"""Which campaign view a user gets, and what a view may carry.

The bot builds each view, but the site does not rely on it alone: a block is trimmed here to what the
view allows before it leaves the server, so a visitor never receives `units`, `losses`, `supply` or the enemy's resources
even if the bot (or its cache) answered with more. The players' side is the block's `player_side` (`blue` or
`red`), blue when absent or unknown.
"""

from app.models.user import User
from app.services.discord_role_sync import ROLE_CAMPAIGN_CONTROLLER, ROLE_CAMPAIGN_GAMEMASTER

# Per-side keys of the block; below the game master, only the players' side is kept
SIDE_KEYED = ("sides", "supply")
# What a side's entry of `sides` keeps for the game master alone: the base it concentrates its defence on when short of
# aircraft (VMCT FEAT-CAMPAIGN-AIR-ECONOMY); its air stock, `air`, goes with its side like `resources`
GAMEMASTER_SIDE_KEYS = ("priority_base",)
# What the block keeps for the game master alone: where the weapons of the running mission ended
# (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS); an impact says what it hit, maybe an enemy nobody detected
GAMEMASTER_KEYS = ("impacts",)
PLAYER_SIDES = ("blue", "red")
DEFAULT_PLAYER_SIDE = "blue"


def player_side(sitac: dict) -> str:
    """The side the players fly: the block's `player_side` when it is `blue` or `red`, else `blue`."""
    side = sitac.get("player_side")
    return side if side in PLAYER_SIDES else DEFAULT_PLAYER_SIDE


def is_base_pilot(user: User | None, *, private: bool) -> bool:
    """Whether the user has the campaign's base level, « pilote » (VMCT FEAT-CAMPAIGN-SITAC-ACCESS): what he may do in
    the mission in DCS, he may do on the map.

    A private campaign (its DCS server has a password) lets in its cadets and members only, so they are its base
    pilots; a public campaign, every logged-in account. The controller and the game master always are.
    An anonymous visitor never is.
    """
    if user is None:
        return False
    if user.has_role(ROLE_CAMPAIGN_GAMEMASTER) or user.has_role(ROLE_CAMPAIGN_CONTROLLER):
        return True
    return not private or user.is_cadet or user.is_member


def view_for(user: User | None, *, private: bool) -> str:
    """The only place that picks the view: the game master's role, else the base level on that campaign.

    Game master -> `full`; a base pilot, the controller included -> `advanced`; anyone else -> `public`.
    `ROLE_CAMPAIGN_ADVANCED` no longer decides anything (the Discord roles give the level above the base, through the
    bot). Nothing the visitor sends (query string, header) takes part.
    """
    if user is not None and user.has_role(ROLE_CAMPAIGN_GAMEMASTER):
        return "full"
    if is_base_pilot(user, private=private):
        return "advanced"
    return "public"


def live_view_for(user: User | None, *, private: bool) -> str | None:
    """The view of the live feed the user may read, or None when real time is not theirs.

    The F10 map is real time in game, so real time goes with the view: game master -> `full`, a base pilot ->
    `advanced` (the bot keeps the players' side and the detected enemy aircraft); anyone else -> None.
    """
    view = view_for(user, private=private)
    return None if view == "public" else view


def action_role(user: User | None, *, private: bool) -> str | None:
    """The role the bot acts for in a running mission (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER), or None.

    Game master -> `game_master` (the bot acts at 90); controller -> `controller` and any other base pilot -> `pilot`
    (the bot acts at the level the in-game table gives the user's Discord id, 0 without any); anyone else acts on
    nothing. The mission checks the level as in game.
    """
    if user is not None and user.has_role(ROLE_CAMPAIGN_GAMEMASTER):
        return "game_master"
    if not is_base_pilot(user, private=private):
        return None
    return "controller" if user is not None and user.has_role(ROLE_CAMPAIGN_CONTROLLER) else "pilot"


def join_hint(user: User | None, *, private: bool) -> str | None:
    """What the map tells a visitor who acts on nothing, to take part in the campaign: None for a base pilot.

    On a private campaign, `join` for anyone who is neither cadet nor member, anonymous or logged in (join the VEAF:
    signing up alone gives nothing there); on a public one, `register` for an anonymous visitor only (sign up on the
    site), a logged-in account being a pilot already.
    """
    if is_base_pilot(user, private=private):
        return None
    return "join" if private else "register"


def may_choose_side(user: User | None) -> bool:
    """Whether the user chooses the side he reads a server map for (VMCT FEAT-SITAC-LIVE-FEEDBACK): the controller and
    the game master, who work for the side they are asked to; anyone else has the side of his slot
    (`api/campaign.py` `server_side`)."""
    return user is not None and (user.has_role(ROLE_CAMPAIGN_GAMEMASTER) or user.has_role(ROLE_CAMPAIGN_CONTROLLER))


def restrict_sitac(sitac: dict, view: str) -> dict:
    """A copy of the block holding only what *view* allows (the input, which may be cached, is not changed).

    `full` keeps everything; `advanced` keeps `units`, `losses`, the players' `supply` and the campaign menu `shop`;
    anything else (the public view, or an unknown name) drops `units`, `losses`, `supply` and `shop` altogether, and
    the order of a game master's task (`_without_order`);
    below `full`, the `impacts` go too (`GAMEMASTER_KEYS`);
    below `full`, `sides` keeps only the players' side, without its `priority_base`, and a zone loses `wake_reason` (why the dormancy keeps it awake: the game master's information), its `bans`,
    and the `assaults` of the other side.
    """
    if view == "full":
        return sitac
    # the players' campaign menu (`shop`) is offered from the advanced pilot up, like what it acts on
    advanced_only = ("units", "losses", "supply", "shop")
    own = player_side(sitac)
    out = {
        k: v for k, v in sitac.items() if (k not in advanced_only or view == "advanced") and k not in GAMEMASTER_KEYS
    }
    for key in SIDE_KEYED:
        value = out.get(key)
        if isinstance(value, dict):
            out[key] = {side: v for side, v in value.items() if side == own}
    missions = out.get("missions")
    if view != "advanced" and isinstance(missions, list):
        out["missions"] = [_without_order(m) if isinstance(m, dict) else m for m in missions]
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


def _without_order(mission: dict) -> dict:
    """A task for a visitor: a `free` one, or any with a `text`, without its order, its target, nor its title, which is
    made of the order. The players' side reads them in game."""
    if mission.get("kind") != "free" and "text" not in mission:
        return mission
    return {k: v for k, v in mission.items() if k not in ("title", "text", "target")}


def _restrict_zone(zone: dict, own: str) -> dict:
    """A zone below the game master: no `wake_reason` nor `bans` (sorties the AI gave up), and only the assault
    convoys of the players' side announced on it (FEAT-CAMPAIGN-REX-FEEDBACK-2026-12-12 08)."""
    out = {k: v for k, v in zone.items() if k not in ("wake_reason", "bans")}
    assaults = out.get("assaults")
    if isinstance(assaults, list):
        out["assaults"] = [a for a in assaults if isinstance(a, dict) and a.get("side") == own]
    return out

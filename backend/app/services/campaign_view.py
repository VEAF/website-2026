"""Which campaign view a user gets, and what a view may carry.

The bot builds each view, but the site does not rely on it alone: a block is trimmed here to what the
view allows before it leaves the server, so a visitor never receives `units` or red resources even if the
bot (or its cache) answered with more.
"""

from app.models.user import User
from app.services.discord_role_sync import ROLE_CAMPAIGN_ADVANCED, ROLE_CAMPAIGN_GAMEMASTER

# Per-side keys of the block; below the game master, only the blue entry is kept
SIDE_KEYED = ("sides", "supply")
BLUE = "blue"


def view_for(user: User | None) -> str:
    """The only place that picks the view: the highest campaign role the user holds.

    Game master -> `full`, advanced pilot -> `advanced`; the visitor role (`ROLE_CAMPAIGN_MAP`), any other
    user and an anonymous visitor -> `public`. Nothing the visitor sends (query string, header) takes part.
    """
    if user is None:
        return "public"
    if user.has_role(ROLE_CAMPAIGN_GAMEMASTER):
        return "full"
    if user.has_role(ROLE_CAMPAIGN_ADVANCED):
        return "advanced"
    return "public"


def restrict_sitac(sitac: dict, view: str) -> dict:
    """A copy of the block holding only what *view* allows (the input, which may be cached, is not changed)."""
    if view == "full":
        return sitac
    out = {k: v for k, v in sitac.items() if k != "units" or view == "advanced"}
    for key in SIDE_KEYED:
        value = out.get(key)
        if isinstance(value, dict):
            out[key] = {side: v for side, v in value.items() if side == BLUE}
    return out

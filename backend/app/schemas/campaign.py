from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class CampaignOut(BaseModel):
    """One campaign the bot found, with the website server it belongs to when the admin linked one."""

    key: str
    server_name: str
    campaign: str
    theatre: str | None = None
    kind: str | None = None
    updated_at: str | None = None
    server_status: str | None = None
    server_label: str | None = None
    # its DCS server has a password: only its cadets and members are its base pilots (VMCT FEAT-CAMPAIGN-SITAC-ACCESS)
    private: bool = True


class CampaignListOut(BaseModel):
    campaigns: list[CampaignOut] = Field(default_factory=list)


class CampaignSitacOut(BaseModel):
    """The bot's envelope; `sitac` is the block as the bot sends it, whose keys depend on `view`."""

    key: str
    server_name: str | None = None
    campaign: str | None = None
    theatre: str | None = None
    kind: str | None = None
    view: str  # what the site chose for this visitor: `public`, `advanced` or `full`
    realtime: bool = False  # the visitor may switch real time on: the game master and every base pilot
    private: bool = True  # the campaign's DCS server has a password: its base pilots are its cadets and members
    # the role the user acts for in the mission (`game_master`, `controller`, `pilot`), None when he acts on nothing
    action_role: str | None = None
    # why a visitor acts on nothing, for the map's one line: `register` (anonymous) or `join` (a private campaign)
    join: str | None = None
    # the live radio of the campaign's server: the server's rule or a hand-set role (see /radio)
    radio: bool = False
    updated_at: str | None = None
    age_seconds: float | None = None
    stale: bool = False
    server_status: str | None = None
    sitac: dict


class CampaignActionIn(BaseModel):
    """A website user's action in a running campaign (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER).

    `marker`: a VEAF marker command (`text`, such as `-smoke, color red`) at the point `lat`/`lon`. `campaign`: an
    action of the players' campaign menu (`action` `buy`, `upgrade` or `assault`, with its `item` and `target`, its
    `upgrade` and `zone`, or its `from` and `to`). Anything else in the body is dropped; the mission checks the rest.
    """

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    kind: Literal["marker", "campaign"]
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    text: str | None = Field(default=None, max_length=200)
    action: Literal["buy", "upgrade", "assault"] | None = None
    item: str | None = Field(default=None, max_length=200)
    target: str | None = Field(default=None, max_length=200)
    upgrade: str | None = Field(default=None, max_length=200)
    zone: str | None = Field(default=None, max_length=200)
    from_: str | None = Field(default=None, alias="from", max_length=200)
    to: str | None = Field(default=None, max_length=200)
    # the side a marker command runs for on a server map, the user's own when he names none (`server_side`); a campaign
    # runs it for its players' side
    side: Literal["blue", "red"] | None = None


class DiscordRoleMappingIn(BaseModel):
    # A Discord role id, or "guest" for « Invité », which every user holds (discord_role_sync.GUEST_ROLE_ID)
    discord_role_id: str = Field(pattern=r"^(\d{15,25}|guest)$")
    label: str = Field(default="", max_length=100)
    role: str


class DiscordRoleMappingOut(BaseModel):
    id: int
    discord_role_id: str
    label: str
    role: str

    model_config = {"from_attributes": True}


class DiscordRoleMappingListOut(BaseModel):
    items: list[DiscordRoleMappingOut]
    total: int


class DiscordStatusRoles(BaseModel):
    """The two Discord roles the site status follows (services.discord_status_sync)."""

    cadet_role_id: str = Field(pattern=r"^\d{15,25}$")
    member_role_id: str = Field(pattern=r"^\d{15,25}$")


class DiscordStatusChangeOut(BaseModel):
    user_id: int
    nickname: str
    from_status: str
    to_status: str


class DiscordStatusUserOut(BaseModel):
    user_id: int
    nickname: str
    status: str


class DiscordStatusPreviewOut(BaseModel):
    """What following the two roles would change."""

    changes: list[DiscordStatusChangeOut]
    # cadets and members without a linked Discord: they keep their status
    unlinked: list[DiscordStatusUserOut]
    # accounts Discord did not answer for
    unread: int


class DiscordGuildRoleOut(BaseModel):
    """A role of the VEAF Discord server, as the admin dropdown lists it."""

    id: str
    name: str
    color: int  # 0xRRGGBB, 0 = no colour
    position: int
    managed: bool  # handed out by Discord itself (a bot's role, « Server Booster »): not offered in the dropdown

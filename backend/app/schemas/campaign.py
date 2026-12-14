from pydantic import BaseModel, Field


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
    realtime: bool = False  # the visitor may switch real time on: the game master and the controller
    updated_at: str | None = None
    age_seconds: float | None = None
    stale: bool = False
    server_status: str | None = None
    sitac: dict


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

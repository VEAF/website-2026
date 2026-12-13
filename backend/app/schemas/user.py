from datetime import datetime

from pydantic import BaseModel, EmailStr, Field


class UserModuleOut(BaseModel):
    id: int
    module_id: int
    module_name: str | None = None
    module_code: str | None = None
    module_long_name: str | None = None
    module_type: int | None = None
    module_type_as_string: str | None = None
    module_period: int | None = None
    module_period_as_string: str | None = None
    active: bool
    level: int
    level_as_string: str | None = None

    model_config = {"from_attributes": True}


class UserPublic(BaseModel):
    id: int
    nickname: str
    status: int
    status_as_string: str | None = None
    sim_dcs: bool
    sim_bms: bool
    discord: str | None = None
    forum: str | None = None
    created_at: datetime | None = None

    model_config = {"from_attributes": True}


class UserProfileOut(UserPublic):
    modules: list[UserModuleOut] = Field(default_factory=list)
    need_presentation: bool | None = None
    cadet_flights: int | None = None


class UserMe(UserPublic):
    email: EmailStr
    discord_linked: bool = False
    roles: list[str] = Field(default_factory=list)
    need_presentation: bool
    cadet_flights: int
    modules: list[UserModuleOut] = Field(default_factory=list)
    # ROLE_RADIO (or admin) and no active radio ban: the site shows the radio page and its link
    can_send_radio: bool = False
    # ROLE_RADIO_LISTEN, ROLE_RADIO or admin, ban or not: the campaign map opens the live radio
    can_listen_radio: bool = False


class UserUpdate(BaseModel):
    discord: str | None = None
    forum: str | None = None
    sim_dcs: bool | None = None
    sim_bms: bool | None = None


# --- Profile module update schemas ---


class UserModuleLevelUpdate(BaseModel):
    level: int = Field(ge=0, le=3)


class UserModuleActiveUpdate(BaseModel):
    active: bool


class UserModuleUpdateResponse(BaseModel):
    module_id: int
    active: bool
    level: int
    level_as_string: str | None = None
    deleted: bool = False


# --- Admin schemas ---


class AdminUserOut(BaseModel):
    id: int
    email: EmailStr
    nickname: str
    roles: list[str] = Field(default_factory=list)
    status: int
    status_as_string: str | None = None
    sim_dcs: bool
    sim_bms: bool
    discord: str | None = None
    forum: str | None = None
    need_presentation: bool
    cadet_flights: int
    is_ready_to_promote: bool = False
    admin_comment: str | None = None
    disabled: bool = False
    created_at: datetime | None = None
    updated_at: datetime | None = None

    model_config = {"from_attributes": True}


class AdminUserUpdate(BaseModel):
    email: EmailStr
    nickname: str
    roles: list[str] = Field(default_factory=list)
    status: int
    discord: str | None = None
    forum: str | None = None
    sim_dcs: bool = False
    sim_bms: bool = False
    need_presentation: bool = False
    admin_comment: str | None = None


class AdminUserListOut(BaseModel):
    items: list[AdminUserOut]
    total: int

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

# Same bounds as the gateway (docs/API.md, "Valeurs acceptées"): the site refuses early with a clear message
MAX_TEXT_CHARS = 1000
MAX_FREQUENCIES = 10


class RadioFrequency(BaseModel):
    mhz: float = Field(gt=0, le=10000)
    modulation: Literal["AM", "FM"] = "AM"


class RadioMessageIn(BaseModel):
    server_name: str = Field(min_length=1, max_length=255)
    frequencies: list[RadioFrequency] = Field(min_length=1, max_length=MAX_FREQUENCIES)
    coalition: Literal[0, 1, 2] = 0
    text: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    voice: str | None = Field(default=None, max_length=64)

    @field_validator("text")
    @classmethod
    def _text_not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("text is empty")
        return v

    @field_validator("voice")
    @classmethod
    def _voice_or_none(cls, v: str | None) -> str | None:
        return (v or "").strip() or None


class RadioServerOut(BaseModel):
    name: str
    label: str
    srs_port: int


class RadioServerListOut(BaseModel):
    servers: list[RadioServerOut] = Field(default_factory=list)


class RadioSentOut(BaseModel):
    id: int
    gateway_id: str | None = None
    queued: int | None = None


class RadioMessageOut(BaseModel):
    id: int
    created_at: datetime
    user_id: int | None
    author_nickname: str
    server_name: str
    srs_port: int
    frequencies: str
    coalition: int
    text: str
    voice: str | None
    status_code: int | None
    gateway_id: str | None
    error: str | None

    model_config = {"from_attributes": True}


class RadioMessageListOut(BaseModel):
    items: list[RadioMessageOut] = Field(default_factory=list)
    total: int

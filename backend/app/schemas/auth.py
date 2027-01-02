from typing import Literal

from pydantic import BaseModel, EmailStr


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str
    nickname: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class RefreshRequest(BaseModel):
    pass  # Refresh token is in HttpOnly cookie


class ResetPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordConfirm(BaseModel):
    token: str
    password: str


class DiscordAuthUrlResponse(BaseModel):
    authorization_url: str


class DiscordCallbackRequest(BaseModel):
    code: str
    state: str


class DiscordCallbackResponse(BaseModel):
    """Outcome of the Discord OAuth callback.

    intent "login": access_token is set, or signup_token when no account has this Discord nor its email: the
    frontend asks whether the person already has an account before one is created (/auth/discord/signup); created tells the frontend a new account was just made,
    password_removed that the login was linked to an existing account whose password no longer works.
    intent "link": the Discord account was linked to the logged-in user; no new token is issued.
    """

    intent: Literal["login", "link"]
    access_token: str | None = None
    signup_token: str | None = None
    token_type: str = "bearer"
    created: bool = False
    password_removed: bool = False
    discord: str | None = None


class DiscordSignupRequest(BaseModel):
    signup_token: str


class DiscordSignupLinkRequest(DiscordSignupRequest):
    """The existing site account to link, and the proof that it is theirs."""

    email: EmailStr
    password: str

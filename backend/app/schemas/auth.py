from typing import Annotated, Literal

from pydantic import BaseModel, EmailStr, Field, StringConstraints

# The lengths the pages ask for (RegisterView, ResetPasswordConfirmView)
PASSWORD_MIN_REGISTER = 6
PASSWORD_MIN_RESET = 8
PASSWORD_MAX = 256
NICKNAME_MIN = 3
NICKNAME_MAX = 50


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class RegisterRequest(BaseModel):
    email: EmailStr = Field(max_length=180)
    password: str = Field(min_length=PASSWORD_MIN_REGISTER, max_length=PASSWORD_MAX)
    # One line of printable text: the nickname is shown everywhere, and goes in the welcome email
    nickname: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=NICKNAME_MIN, max_length=NICKNAME_MAX, pattern=r"^[^\x00-\x1f\x7f]+$"
        ),
    ]


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class RefreshRequest(BaseModel):
    pass  # Refresh token is in HttpOnly cookie


class ResetPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordConfirm(BaseModel):
    token: str
    password: str = Field(min_length=PASSWORD_MIN_RESET, max_length=PASSWORD_MAX)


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

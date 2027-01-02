"""The settings the site refuses to start with."""

import pytest
from pydantic import SecretStr, ValidationError

from app.config import PLACEHOLDER_JWT_SECRETS, Settings


@pytest.mark.parametrize("secret", sorted(PLACEHOLDER_JWT_SECRETS))
def test_a_public_site_refuses_an_example_jwt_secret(secret: str):
    # GIVEN a site served over https, its JWT secret left as an example file gives it
    # WHEN / THEN
    with pytest.raises(ValidationError, match="JWT_SECRET") as refused:
        Settings(
            _env_file=None,
            APP_URL="https://veaf.org",
            JWT_SECRET=SecretStr(secret),
            DISCORD_BOT_TOKEN="a-real-token",
        )
    # the startup log quotes no other setting
    assert "a-real-token" not in str(refused.value)


def test_a_development_site_starts_with_the_example_secret():
    # WHEN
    settings = Settings(
        _env_file=None, APP_URL="http://veaf.localhost", JWT_SECRET=SecretStr("change-me-in-production")
    )

    # THEN
    assert settings.JWT_SECRET.get_secret_value() == "change-me-in-production"


def test_a_public_site_starts_with_its_own_secret():
    # WHEN
    settings = Settings(_env_file=None, APP_URL="https://veaf.org", JWT_SECRET=SecretStr("x" * 64))

    # THEN
    assert settings.APP_URL == "https://veaf.org"

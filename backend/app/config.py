from pydantic import SecretStr
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    # Database
    DATABASE_URL: SecretStr = "postgresql+asyncpg://veaf:password@localhost:5432/veaf"

    # JWT
    JWT_SECRET: SecretStr = "change-me-in-production"
    JWT_ALGORITHM: str = "HS256"
    JWT_ACCESS_TOKEN_EXPIRE_MINUTES: int = 15
    JWT_REFRESH_TOKEN_EXPIRE_DAYS: int = 7

    # Email
    MAIL_FROM: str = "noreply@veaf.org"
    MAIL_SERVER: str = "maildev"
    MAIL_PORT: int = 1025
    MAIL_USERNAME: str = ""
    MAIL_PASSWORD: SecretStr = ""
    MAIL_STARTTLS: bool = False
    MAIL_SSL_TLS: bool = False

    # External APIs
    API_DCSSERVERBOT_URL: str = "http://dcs.veaf.org:9876"
    API_DCSSERVERBOT_KEY: SecretStr = ""

    # The campaign save history the bot writes (Storage Box share, mounted read-only). Empty = no history page.
    CAMPAIGN_SAVES_DIR: str = ""

    # API key accepted (X-API-Key header) on the pages admin endpoints only. Empty = disabled.
    API_PAGES_KEY: SecretStr = ""

    # VEAF SRS gateway (radio messages typed on the site, spoken on SRS). Both empty = feature disabled.
    SRS_GATEWAY_URL: str = ""
    SRS_GATEWAY_KEY: SecretStr = ""
    # Radio messages a non-admin may send per minute (counted on the radio_message log); 0 = no limit
    RADIO_RATE_LIMIT_PER_MINUTE: int = 5

    # Discord OAuth2
    DISCORD_CLIENT_ID: str = ""
    DISCORD_CLIENT_SECRET: SecretStr = ""
    DISCORD_REDIRECT_URI: str = "http://localhost/auth/discord/callback"
    DISCORD_SUPPORT_URL: str = ""

    # Discord Bot (voice channels)
    DISCORD_BOT_TOKEN: str = ""
    DISCORD_GUILD_ID: str = ""

    # ArcGIS Location Platform API key of the « Satellite » base map (Esri World Imagery), sent to the browser by
    # GET /api: public by nature, restricted to the site's domain in the ArcGIS account. Empty = the keyless tiles.
    ESRI_API_KEY: SecretStr = ""

    # App
    APP_URL: str = "http://localhost"
    UPLOAD_DIR: str = "./uploads"
    RUN_MIGRATIONS: bool = False

    # Ignore unknown keys so an existing .env keeping a removed variable still starts.
    model_config = {"env_file": ".env", "env_file_encoding": "utf-8", "extra": "ignore"}


settings = Settings()

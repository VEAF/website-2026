from pydantic import SecretStr, model_validator
from pydantic_settings import BaseSettings

# The values of the example files: public, so a token signed with one proves nothing
PLACEHOLDER_JWT_SECRETS = {"", "change-me-in-production", "CHANGE_ME_TO_A_RANDOM_SECRET"}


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

    # SITAC recordings (VMCT FEAT-SITAC-FLIGHT-RECORDING): the folder of the recordings and of the rolling buffers, on a
    # persistent volume. Empty = nothing is recorded.
    SITAC_RECORDINGS_DIR: str = ""
    # Key of the bot's SITAC plugin (X-API-Key on /api/sitac-bot/*: Discord and DCS chat commands, ticket 05).
    # Empty = those routes are closed.
    SITAC_BOT_KEY: SecretStr = ""
    # D12, tuned by ticket 01: seconds between two frames (aircraft, weapons), and between two whole frames (ground
    # units, airfields, weather). The mission sends the aircraft every second: under 1 s, the same places come twice
    SITAC_RECORDING_FAST_SECONDS: float = 1.0
    SITAC_RECORDING_SLOW_SECONDS: float = 10.0
    # D2: minutes the rolling buffer keeps
    SITAC_RECORDING_BUFFER_MINUTES: int = 120
    # D5: minutes after the starter left (or after the start, if he never held a slot) the recorder stops by itself
    SITAC_RECORDING_AUTO_STOP_MINUTES: int = 30
    # D15: days a saved recording is kept, unless the recordings admin keeps it
    SITAC_RECORDING_RETENTION_DAYS: int = 30
    # D17: free megabytes under which nothing more is written
    SITAC_RECORDING_MIN_FREE_MB: int = 2048
    # The files: seconds of a chunk (each starts with a keyframe), seconds between two writes to disk (what a crash
    # can lose at most)
    SITAC_RECORDING_CHUNK_SECONDS: int = 300
    SITAC_RECORDING_FLUSH_SECONDS: float = 10.0
    # D18: megabytes an imported recording's zip may weigh (nginx lets this much through on the import's route only);
    # a 3 h evening of the three views with its radio is about 100 MB
    SITAC_RECORDING_IMPORT_MAX_MB: int = 512

    # Megabytes a mission sent from the site may weigh: the bot refuses more, and nginx lets this much through
    MISSION_UPLOAD_MAX_MB: int = 100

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
    # A refused setting is named in the startup error, never quoted with the others: they hold keys.
    model_config = {
        "env_file": ".env",
        "env_file_encoding": "utf-8",
        "extra": "ignore",
        "hide_input_in_errors": True,
    }

    @model_validator(mode="after")
    def refuse_placeholder_jwt_secret(self):
        """A site served over https does not start with the secret of an example file."""
        if self.APP_URL.startswith("https://") and self.JWT_SECRET.get_secret_value() in PLACEHOLDER_JWT_SECRETS:
            raise ValueError("JWT_SECRET is still the example value: set a long random one")
        return self


settings = Settings()

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.router import api_router
from app.config import settings
from app.utils.startup import log_startup_banner
from app.version import APP_VERSION


@asynccontextmanager
async def lifespan(app: FastAPI):
    log_startup_banner()

    # Run Alembic migrations if enabled (useful in production)
    if settings.RUN_MIGRATIONS:
        import logging
        import subprocess

        logger = logging.getLogger("app.startup")
        logger.info("RUN_MIGRATIONS is enabled, running alembic upgrade head...")
        result = subprocess.run(["alembic", "upgrade", "head"], capture_output=True, text=True)
        if result.returncode != 0:
            logger.error("Migration failed: %s", result.stderr)
            raise RuntimeError(f"Alembic migration failed: {result.stderr}")
        logger.info("Migrations completed successfully")

    # Startup: initialize APScheduler
    from app.tasks.scheduler import start_scheduler

    start_scheduler()

    # The SITAC's recorder (VMCT FEAT-SITAC-FLIGHT-RECORDING): only with SITAC_RECORDINGS_DIR
    from app.services import sitac_recorder

    sitac_recorder.start()

    # Start Discord voice Gateway bot (populates cache in real time)
    if settings.DISCORD_BOT_TOKEN and settings.DISCORD_GUILD_ID:
        from app.services.discord_voice import start_monitor

        start_monitor()
        print("🤖 Discord voice bot starting...")
    else:
        print("🤖 Discord voice bot disabled (DISCORD_BOT_TOKEN or DISCORD_GUILD_ID not set)")

    yield

    # Shutdown: cleanup
    await sitac_recorder.stop()
    if settings.DISCORD_BOT_TOKEN and settings.DISCORD_GUILD_ID:
        from app.services.discord_voice import stop_monitor

        await stop_monitor()


app = FastAPI(
    title="VEAF Website API",
    description="API du site communautaire de la Virtual European Air Force",
    version=APP_VERSION,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.APP_URL, "http://localhost:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(api_router)


@app.get("/api/health")
async def health():
    return {"status": "ok", "version": APP_VERSION}


@app.get("/api")
async def api_info():
    return {
        "title": app.title,
        "version": app.version,
        "description": app.description,
        "discord_support_url": settings.DISCORD_SUPPORT_URL or None,
        # the Esri key of the « Satellite » base map: the browser sends it with each tile, so it is public anyway
        "esri_api_key": settings.ESRI_API_KEY.get_secret_value() or None,
    }

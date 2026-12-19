from datetime import UTC, datetime, timedelta

from apscheduler.schedulers.asyncio import AsyncIOScheduler

scheduler = AsyncIOScheduler()


def start_scheduler():
    """Start APScheduler with periodic tasks."""
    from app.tasks.calendar_auto import process_recurring_events
    from app.tasks.discord_role_sync import sync_discord_roles_job
    from app.tasks.player_link import link_players_job
    from app.tasks.sitac_recording import purge_sitac_recordings_job

    # from app.tasks.dcsbot_import import import_dcsbot_stats

    scheduler.add_job(process_recurring_events, "interval", hours=1, id="calendar_auto")
    # first pass shortly after startup, then every hour
    scheduler.add_job(
        link_players_job,
        "interval",
        hours=1,
        id="player_link",
        next_run_time=datetime.now(UTC) + timedelta(seconds=30),
    )
    scheduler.add_job(
        sync_discord_roles_job,
        "interval",
        hours=1,
        id="discord_role_sync",
        next_run_time=datetime.now(UTC) + timedelta(seconds=60),
    )
    # the SITAC's saved recordings past their retention (D15)
    scheduler.add_job(
        purge_sitac_recordings_job,
        "interval",
        hours=6,
        id="sitac_recording_purge",
        next_run_time=datetime.now(UTC) + timedelta(minutes=5),
    )
    # scheduler.add_job(import_dcsbot_stats, "interval", minutes=2, id="dcsbot_import")

    scheduler.start()

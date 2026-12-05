from datetime import UTC, datetime, timedelta

from apscheduler.schedulers.asyncio import AsyncIOScheduler

scheduler = AsyncIOScheduler()


def start_scheduler():
    """Start APScheduler with periodic tasks."""
    from app.tasks.calendar_auto import process_recurring_events
    from app.tasks.player_link import link_players_job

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
    # scheduler.add_job(import_dcsbot_stats, "interval", minutes=2, id="dcsbot_import")

    scheduler.start()

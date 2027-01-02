"""The background tasks: which ones run, and that a failure of one never stops its next pass."""

import pytest

from app.tasks import calendar_auto, discord_role_sync, player_link, scheduler


def test_every_task_is_scheduled(monkeypatch):
    # GIVEN
    jobs = {}
    monkeypatch.setattr(
        scheduler.scheduler, "add_job", lambda job, trigger, **options: jobs.update({options["id"]: options})
    )
    monkeypatch.setattr(scheduler.scheduler, "start", lambda: None)

    # WHEN
    scheduler.start_scheduler()

    # THEN
    assert {job_id: options["hours"] for job_id, options in jobs.items()} == {
        "calendar_auto": 1,
        "player_link": 1,
        "discord_role_sync": 1,
        "sitac_recording_purge": 6,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("module", "service", "job"),
    [
        (calendar_auto, "check_recurring_events", "process_recurring_events"),
        (player_link, "link_players_by_discord", "link_players_job"),
        (discord_role_sync, "sync_all_users", "sync_discord_roles_job"),
    ],
)
async def test_a_task_that_fails_says_so_in_the_log_only(monkeypatch, caplog, module, service, job):
    # GIVEN
    async def fail(db):
        raise RuntimeError("down")

    monkeypatch.setattr(module, service, fail)
    monkeypatch.setattr(player_link.settings, "API_DCSSERVERBOT_URL", "https://bot.test")

    # WHEN
    await getattr(module, job)()

    # THEN
    assert "Failed to" in caplog.text

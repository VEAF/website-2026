"""Where a Tacview file's time lies on the real clock, from the bot's `serverstats` rows (VEAF/website-2026#347)."""

from datetime import UTC, datetime, timedelta

import pytest

from app.services import replay_clock
from app.services.replay_clock import PAUSED, RUNNING, Sample

# Replay 149, Public 1, 2026-12-20: open 3 h 27 on the real clock, 816.83 s in Tacview. The rows are the bot's, as
# measured on its database (long pauses cut to their first and last row: the rows between say nothing more).
REAL0 = datetime(2026, 12, 20, 19, 33, 55, 230000, tzinfo=UTC)
REFERENCE = datetime(2026, 12, 20, 5, 30, tzinfo=UTC)  # 09:30 on the Caucasus clock, UTC+4
DURATION = 816.83


def _at(hms: str) -> datetime:
    h, m, s = hms.split(":")
    whole, _, frac = s.partition(".")
    return datetime(2026, 12, 20, int(h), int(m), int(whole), int((frac or "0").ljust(6, "0")), tzinfo=UTC)


ROWS_149 = [
    Sample(_at(t), status, value)
    for t, status, value in [
        ("19:35:58.191", PAUSED, 34204),
        ("21:25:58.299", PAUSED, 34204),
        ("21:26:58.254", RUNNING, 34204),
        ("21:27:58.245", RUNNING, 34229),
        ("21:28:58.264", RUNNING, 34289),
        ("21:29:58.278", RUNNING, 34349),
        ("21:30:58.127", PAUSED, 34454),
        ("21:33:58.145", PAUSED, 34454),
        ("21:34:58.236", RUNNING, 34454),
        ("21:35:58.284", RUNNING, 34459),
        ("21:36:58.252", RUNNING, 34519),
        ("21:37:58.282", RUNNING, 34579),
        ("21:38:58.284", RUNNING, 34639),
        ("21:39:58.264", RUNNING, 34699),
        ("21:40:58.255", RUNNING, 34759),
        ("21:41:58.261", RUNNING, 34819),
        ("21:42:58.213", PAUSED, 34878),
        ("22:02:58.091", PAUSED, 34878),
        ("22:03:58.254", RUNNING, 34878),
        ("22:04:58.242", RUNNING, 34898),
        ("22:05:58.247", RUNNING, 34958),
        ("22:06:58.092", PAUSED, 35017),
        ("23:00:58.300", PAUSED, 35017),
    ]
]


def test_replay_149_finds_its_816_seconds_of_flight_in_its_3_hours_27():
    # WHEN
    runs = replay_clock.timeline(ROWS_149, REAL0, REFERENCE, DURATION)

    # THEN: four runs, end to end in Tacview, whose lengths are the mission time between the pauses
    assert not isinstance(runs, str)
    assert [(r.offset, round(r.length, 2)) for r in runs] == [(0, 4), (4, 250), (254, 424), (678, 138.83)]
    assert sum(r.length for r in runs) == pytest.approx(DURATION)
    # the file opens with the mission: its first run starts exactly at RecordingTime
    assert runs[0].wall == REAL0 and runs[0].slack == 0
    # the other runs are known to a few seconds, from the rows around them
    expected = [_at("21:26:38.2"), _at("21:34:56.2"), _at("22:03:48.7")]
    for run, wall in zip(runs[1:], expected, strict=True):
        assert abs((run.wall - wall).total_seconds()) < 1
        assert run.slack < 10


def test_a_server_that_never_pauses_runs_with_the_real_clock():
    # GIVEN: a full server, rows every minute, the mission time a minute late
    rows = [Sample(REAL0 + timedelta(seconds=60 * k + 30), RUNNING, 34200 + max(0, 60 * k - 30)) for k in range(1, 30)]

    # WHEN
    runs = replay_clock.timeline(rows, REAL0, REFERENCE, 1700.0)

    # THEN
    assert not isinstance(runs, str)
    assert [(r.offset, r.length, r.wall) for r in runs] == [(0, 1700.0, REAL0)]


def test_a_pause_whose_first_row_lags_takes_the_value_of_the_next():
    # GIVEN: a server without SRS gateway: nothing asks DCS for its time at the pause, the first PAUSED row still
    # shows the poll before it
    rows = [
        Sample(REAL0 + timedelta(seconds=50), RUNNING, 34200 + 0),
        Sample(REAL0 + timedelta(seconds=110), RUNNING, 34200 + 50),
        Sample(REAL0 + timedelta(seconds=170), PAUSED, 34200 + 110),
        Sample(REAL0 + timedelta(seconds=230), PAUSED, 34200 + 150),
        Sample(REAL0 + timedelta(seconds=290), PAUSED, 34200 + 150),
        Sample(REAL0 + timedelta(seconds=350), RUNNING, 34200 + 150),
        Sample(REAL0 + timedelta(seconds=410), RUNNING, 34200 + 200),
    ]

    # WHEN
    runs = replay_clock.timeline(rows, REAL0, REFERENCE, 300.0)

    # THEN: paused at 150 s of mission, resumed between the last PAUSED row and the next one
    assert not isinstance(runs, str)
    assert [(r.offset, r.length) for r in runs] == [(0, 150), (150, 150)]
    assert runs[0].wall == REAL0
    assert REAL0 + timedelta(seconds=290) <= runs[1].wall <= REAL0 + timedelta(seconds=350)


@pytest.mark.parametrize(
    ("rows", "reason"),
    [
        ([], "n'a pas gardé l'horloge"),
        ([Sample(REAL0 - timedelta(minutes=5), PAUSED, 34204)], "n'a pas gardé l'horloge"),
        # 20 min of mission time in the 2 min since the file opened: not this file's mission
        ([Sample(REAL0 + timedelta(minutes=2), PAUSED, 34200 + 1200)], "ne correspond pas"),
    ],
)
def test_without_rows_that_fit_the_file_there_is_no_timeline(rows, reason):
    # WHEN
    result = replay_clock.timeline(rows, REAL0, REFERENCE, DURATION)

    # THEN
    assert isinstance(result, str) and reason in result


def test_a_map_half_an_hour_off_utc_still_finds_the_start():
    # GIVEN: Afghanistan, UTC+4:30: mission 09:30 local is 05:00Z
    reference = datetime(2026, 12, 20, 5, 0, tzinfo=UTC)
    rows = [Sample(REAL0 + timedelta(minutes=2), PAUSED, 34204)]

    # WHEN
    runs = replay_clock.timeline(rows, REAL0, reference, 4.0)

    # THEN
    assert not isinstance(runs, str)
    assert [(r.offset, r.length) for r in runs] == [(0, 4)]


def test_rows_that_start_half_an_hour_after_the_file_cannot_place_it():
    # GIVEN: the first rows of the file are gone (the bot's 30 days purge the oldest first): the mission time of the
    # first row left is half an hour, or a whole number of them, away from any start
    rows = [Sample(REAL0 + timedelta(minutes=45), PAUSED, 34200 + 1800 + 4)]

    # WHEN
    result = replay_clock.timeline(rows, REAL0, REFERENCE, DURATION)

    # THEN: no timeline, rather than one 30 minutes off
    assert isinstance(result, str) and "n'a pas gardé l'horloge" in result


def test_a_pause_seen_by_one_row_only_widens_the_resume_by_the_lag():
    # GIVEN: a 90 s pause seen by one PAUSED row, whose value is the poll before the pause (40 s low)
    rows = [
        Sample(REAL0 + timedelta(seconds=30), RUNNING, 34200 + 0),
        Sample(REAL0 + timedelta(seconds=90), RUNNING, 34200 + 30),
        Sample(REAL0 + timedelta(seconds=150), PAUSED, 34200 + 90),  # paused at 130 s of mission, 40 s before
        Sample(REAL0 + timedelta(seconds=210), RUNNING, 34200 + 130),  # resumed at REAL0 + 200
        Sample(REAL0 + timedelta(seconds=270), RUNNING, 34200 + 190),
        Sample(REAL0 + timedelta(seconds=330), RUNNING, 34200 + 250),
    ]

    # WHEN
    runs = replay_clock.timeline(rows, REAL0, REFERENCE, 400.0)

    # THEN: the run after the pause starts at offset 90 (the stale value), so at REAL0 + 160 on the real clock, and
    # the row of the pause does not hold it after REAL0 + 150
    assert not isinstance(runs, str)
    assert runs[1].offset == 90
    assert abs((runs[1].wall - (REAL0 + timedelta(seconds=160))).total_seconds()) <= runs[1].slack + 1

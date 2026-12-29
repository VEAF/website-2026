"""The `cached` decorator: an answer is kept for the cache's time, a failure (None) a few seconds only."""

import pytest
from cachetools import TTLCache

from app.utils import cache as cache_module
from app.utils.cache import FAILURE_SECONDS, cached


class FakeTime:
    def __init__(self):
        self.now = 1000.0

    def monotonic(self) -> float:
        return self.now


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> FakeTime:
    fake = FakeTime()
    monkeypatch.setattr(cache_module, "time", fake)
    return fake


def _source(cache: TTLCache, answers: list):
    """A cached function giving *answers* in turn, and the calls it got."""
    calls: list[int] = []

    @cached(cache)
    async def read():
        calls.append(1)
        return answers[len(calls) - 1]

    return read, calls


async def test_a_failure_is_forgotten_after_a_few_seconds(clock: FakeTime):
    # GIVEN a source that fails once, then answers
    read, calls = _source(TTLCache(maxsize=10, ttl=120, timer=clock.monotonic), [None, ["srv"]])
    assert await read() is None

    # WHEN asked again at once, THEN the failure is served, the source is left alone
    clock.now += FAILURE_SECONDS - 0.1
    assert await read() is None
    assert len(calls) == 1

    # WHEN asked a few seconds later, THEN the answer comes, and is kept for the cache's time
    clock.now += 0.1
    assert await read() == ["srv"]
    clock.now += 119
    assert await read() == ["srv"]
    assert len(calls) == 2


async def test_a_failure_that_lasts_is_asked_once_every_few_seconds(clock: FakeTime):
    # GIVEN a source that does not come back
    read, calls = _source(TTLCache(maxsize=10, ttl=120, timer=clock.monotonic), [None] * 10)

    # WHEN it is read every second for three times the life of a failure
    for _ in range(int(FAILURE_SECONDS * 3)):
        assert await read() is None
        clock.now += 1

    # THEN
    assert len(calls) == 3


async def test_an_empty_answer_is_not_a_failure(clock: FakeTime):
    # GIVEN a bot that runs no server
    read, calls = _source(TTLCache(maxsize=10, ttl=120, timer=clock.monotonic), [[], ["srv"]])

    # WHEN
    assert await read() == []
    clock.now += 60

    # THEN
    assert await read() == []
    assert len(calls) == 1


async def test_invalidate_if_older_and_clear_drop_failures_too(clock: FakeTime):
    # GIVEN a failure just kept
    read, calls = _source(TTLCache(maxsize=10, ttl=120, timer=clock.monotonic), [None, None, "ok"])
    assert await read() is None

    # WHEN it is younger than the age asked, THEN it stays
    clock.now += 2
    read.invalidate_if_older(3)
    assert await read() is None
    assert len(calls) == 1

    # WHEN it is older, THEN it goes
    read.invalidate_if_older(2)
    assert await read() is None
    assert len(calls) == 2

    # WHEN all is cleared
    read.clear()
    assert await read() == "ok"

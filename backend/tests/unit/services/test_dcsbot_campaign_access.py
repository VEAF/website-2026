"""Campaign access (VMCT FEAT-CAMPAIGN-SITAC-ACCESS): a campaign's privacy from the bot's list, the Discord id handed to
the bot with an action, and the bot reads the viewers of one campaign share."""

import asyncio

import httpx
import pytest

from app.services import dcsbot
from app.utils.cache import campaign_list_cache

KEY = "foothold2_server@Bouclier de l_Oronte"


class Bot:
    """A bot that records the requests and answers every one with `status` and `body`."""

    def __init__(self, status: int = 200, body: object = None):
        self.status = status
        self.body = body
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return httpx.Response(self.status, json=self.body)


@pytest.fixture
def bot(monkeypatch: pytest.MonkeyPatch, campaign_privacy):
    """The real privacy lookup (the autouse fixture patches it away), and a fake bot behind the client."""
    monkeypatch.undo()
    fake = Bot()
    monkeypatch.setattr(dcsbot, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler)))
    campaign_list_cache.clear()
    yield fake
    campaign_list_cache.clear()


@pytest.mark.parametrize(
    ("entries", "private"),
    [
        ([{"key": KEY, "private": False}], False),
        ([{"key": KEY, "private": True}], True),
        ([{"key": KEY}], True),
        ([{"key": KEY, "private": None}], True),
        ([{"key": "other", "private": False}], True),
        ([], True),
    ],
    ids=["public", "private", "old bot", "null", "unknown key", "empty list"],
)
async def test_a_campaign_is_public_only_when_the_bot_says_so(bot: Bot, entries, private):
    # GIVEN
    bot.body = entries

    # WHEN
    result = await dcsbot.campaign_is_private(KEY)

    # THEN
    assert result is private


async def test_a_bot_that_cannot_answer_keeps_the_campaign_private(bot: Bot):
    # GIVEN
    bot.status, bot.body = 500, {"detail": "boom"}

    # WHEN
    result = await dcsbot.campaign_is_private(KEY)

    # THEN
    assert result is True


@pytest.mark.parametrize(
    ("discord_id", "sent"),
    [("123456789012345678", "123456789012345678"), (None, None), ("", None), ("12a", None), ("-1", None)],
)
async def test_the_discord_id_goes_to_the_bot_only_when_it_is_digits(bot: Bot, discord_id, sent):
    # GIVEN
    bot.body = {"ok": True}

    # WHEN
    await dcsbot.run_campaign_action(KEY, "Zip", "pilot", {"command": "_info"}, discord_id=discord_id)

    # THEN
    assert bot.requests[0].url.params.get("discord_id") == sent
    assert bot.requests[0].url.params["role"] == "pilot"


class Clock:
    def __init__(self):
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


async def test_shared_answers_are_kept_for_their_ttl():
    # GIVEN
    clock = Clock()
    shared = dcsbot._Shared(1.0, clock=clock)
    calls = []

    async def fetch():
        calls.append(clock.now)
        return {"n": len(calls)}

    # WHEN: two reads within the second, a third after it
    first = await shared.get("k", fetch)
    clock.now += 0.9
    second = await shared.get("k", fetch)
    clock.now += 0.2
    third = await shared.get("k", fetch)

    # THEN
    assert (first, second, third) == ({"n": 1}, {"n": 1}, {"n": 2})


async def test_concurrent_callers_share_the_call_in_flight():
    # GIVEN a fetch that waits until it is released
    shared = dcsbot._Shared(1.0)
    release = asyncio.Event()
    calls = 0

    async def fetch():
        nonlocal calls
        calls += 1
        await release.wait()
        return {"ok": True}

    # WHEN ten callers ask at once
    tasks = [asyncio.create_task(shared.get("k", fetch)) for _ in range(10)]
    await asyncio.sleep(0)
    release.set()
    answers = await asyncio.gather(*tasks)

    # THEN: one call, ten answers; another key is its own call
    assert calls == 1
    assert answers == [{"ok": True}] * 10
    await shared.get("other", fetch)
    assert calls == 2


async def test_a_failure_is_shared_with_the_waiters_and_never_kept():
    # GIVEN a fetch that fails once
    shared = dcsbot._Shared(1.0)
    release = asyncio.Event()
    calls = 0

    async def fetch():
        nonlocal calls
        calls += 1
        if calls == 1:
            await release.wait()
            raise dcsbot.CampaignBotError(409, "server_not_running")
        return {"ok": True}

    # WHEN three callers wait on the failing call, then one more asks
    tasks = [asyncio.create_task(shared.get("k", fetch)) for _ in range(3)]
    await asyncio.sleep(0)
    release.set()
    results = await asyncio.gather(*tasks, return_exceptions=True)
    after = await shared.get("k", fetch)

    # THEN
    assert all(isinstance(r, dcsbot.CampaignBotError) for r in results)
    assert after == {"ok": True}
    assert calls == 2


async def test_a_cancelled_waiter_does_not_cancel_the_shared_call():
    # GIVEN a call in flight and two callers on it
    shared = dcsbot._Shared(1.0)
    release = asyncio.Event()

    async def fetch():
        await release.wait()
        return {"ok": True}

    owner = asyncio.create_task(shared.get("k", fetch))
    await asyncio.sleep(0)
    waiter = asyncio.create_task(shared.get("k", fetch))
    await asyncio.sleep(0)

    # WHEN the waiter gives up (its browser closed)
    waiter.cancel()
    release.set()

    # THEN the owner still gets the answer
    assert await owner == {"ok": True}
    with pytest.raises(asyncio.CancelledError):
        await waiter


async def test_the_first_caller_going_away_does_not_cancel_the_shared_call():
    # GIVEN the caller that started the call, and one waiting on it
    shared = dcsbot._Shared(1.0)
    release = asyncio.Event()

    async def fetch():
        await release.wait()
        return {"ok": True}

    owner = asyncio.create_task(shared.get("k", fetch))
    await asyncio.sleep(0)
    waiter = asyncio.create_task(shared.get("k", fetch))
    await asyncio.sleep(0)

    # WHEN the first caller gives up
    owner.cancel()
    release.set()

    # THEN the other one still gets the answer
    assert await waiter == {"ok": True}
    with pytest.raises(asyncio.CancelledError):
        await owner

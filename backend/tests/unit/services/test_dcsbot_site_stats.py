import httpx
import pytest

from app.config import settings
from app.services import dcsbot
from app.utils.cache import dcsbot_stats_cache


@pytest.fixture
def bot_site_stats(monkeypatch: pytest.MonkeyPatch) -> list[httpx.Request]:
    """Fake bot: serves /stats/hours, 404 on /stats/activity, null on /stats/carrier, 500 otherwise."""
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/stats/hours"):
            return httpx.Response(200, json={"hours": [], "weekdays": []})
        if request.url.path.endswith("/stats/activity"):
            return httpx.Response(404)
        if request.url.path.endswith("/stats/carrier/pilot"):
            return httpx.Response(200, json=None)
        return httpx.Response(500)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        dcsbot.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw)
    )
    monkeypatch.setattr(settings, "API_DCSSERVERBOT_URL", "https://dcs.example.org")
    dcsbot_stats_cache.clear()
    yield requests
    dcsbot_stats_cache.clear()


@pytest.mark.asyncio
async def test_site_stats_calls_the_stats_route_with_set_parameters_only(bot_site_stats: list[httpx.Request]):
    # WHEN
    hours = await dcsbot.get_stats_hours("VEAF - Public 1")
    await dcsbot.get_stats_leaderboard(metric="kd_ratio", period=None, offset=50)

    # THEN
    assert hours == {"hours": [], "weekdays": []}
    assert bot_site_stats[0].url.path == "/serverapi/stats/hours"
    assert dict(bot_site_stats[0].url.params) == {"server_name": "VEAF - Public 1"}
    assert bot_site_stats[1].url.path == "/serverapi/stats/leaderboard"
    assert dict(bot_site_stats[1].url.params) == {"metric": "kd_ratio", "offset": "50"}


@pytest.mark.asyncio
async def test_site_stats_missing_route_error_or_null_answer_none(bot_site_stats: list[httpx.Request]):
    # WHEN
    activity = await dcsbot.get_stats_activity("srv", "90d")
    aircraft = await dcsbot.get_stats_aircraft("srv")
    carrier = await dcsbot.get_stats_carrier_pilot("u-1")

    # THEN
    assert activity is None
    assert aircraft is None
    assert carrier is None
    assert bot_site_stats[2].url.path == "/serverapi/stats/carrier/pilot"
    assert dict(bot_site_stats[2].url.params) == {"ucid": "u-1"}


@pytest.mark.asyncio
async def test_site_stats_are_cached(bot_site_stats: list[httpx.Request]):
    # WHEN
    await dcsbot.get_stats_hours("srv")
    await dcsbot.get_stats_hours("srv")

    # THEN
    assert len(bot_site_stats) == 1

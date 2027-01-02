import time
from functools import wraps

from cachetools import TTLCache

# Shared in-memory caches (single worker uvicorn)
dcsbot_cache = TTLCache(maxsize=100, ttl=120)  # 2 min
# Bot site statistics: the bot refreshes its views hourly; kept apart so leaderboard pages and profiles
# never evict the live server data of dcsbot_cache
dcsbot_stats_cache = TTLCache(maxsize=500, ttl=300)  # 5 min
# Campaign map: the bot's plugin refreshes its read once a minute; failures are never cached
campaign_sitac_cache = TTLCache(maxsize=50, ttl=30)  # 30 s, one entry per (campaign, view)
campaign_list_cache = TTLCache(maxsize=1, ttl=60)  # 1 min
# Airfield frequencies of the running mission, for the live radio's presets: they change with the mission only;
# failures are never cached
radio_airbases_cache = TTLCache(maxsize=20, ttl=15)  # 15 s, one entry per server
# Radio channels the running mission published (VEAF scripts, through the bot's srsgateway plugin): they change with
# the mission, and a JTAC or a beacon now and then; failures are never cached
radio_mission_presets_cache = TTLCache(maxsize=20, ttl=15)  # 15 s, one entry per server
discord_oauth_states = TTLCache(maxsize=1000, ttl=300)  # 5 min
# Discord logins with no site account yet: signup token -> who Discord says they are, until they say whether they
# already have an account
discord_signups = TTLCache(maxsize=1000, ttl=900)  # 15 min
discord_voice_cache: dict = {}  # Real-time updates from Gateway bot, no TTL needed

# How long `cached` serves a None, which is how the bot's reads say they failed: long enough for the visitors not to
# wait for the timeout one after the other during an outage, short enough for one missed answer to pass unnoticed
FAILURE_SECONDS = 5.0


def cached(cache: TTLCache):
    """Decorator for async functions with TTL caching; a None is kept FAILURE_SECONDS only."""

    def decorator(func):
        timestamps: dict[str, float] = {}

        @wraps(func)
        async def wrapper(*args, **kwargs):
            key = f"{func.__name__}:{args}:{kwargs}"
            if key in cache:
                result = cache[key]
                if result is not None or time.monotonic() - timestamps.get(key, 0.0) < FAILURE_SECONDS:
                    return result
            # Prune timestamps for entries evicted by TTLCache
            stale = [k for k in timestamps if k not in cache]
            for k in stale:
                del timestamps[k]
            result = await func(*args, **kwargs)
            cache[key] = result
            timestamps[key] = time.monotonic()
            return result

        def invalidate_if_older(min_age: float):
            """Remove all cached entries older than min_age seconds."""
            now = time.monotonic()
            keys_to_remove = [k for k, ts in timestamps.items() if now - ts >= min_age]
            for k in keys_to_remove:
                cache.pop(k, None)
                timestamps.pop(k, None)

        def clear():
            """Remove all entries for this function from cache and timestamps."""
            for k in list(timestamps):
                cache.pop(k, None)
            timestamps.clear()

        wrapper.cache = cache
        wrapper.invalidate_if_older = invalidate_if_older
        wrapper.clear = clear
        return wrapper

    return decorator

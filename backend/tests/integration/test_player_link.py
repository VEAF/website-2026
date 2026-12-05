"""Linking site accounts to their DCS player through Discord, against a simulated bot."""

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.dcs import Player
from app.models.user import User
from app.services import dcsbot
from app.services.player_link import link_players_by_discord, pick_latest_account
from tests.factories import PlayerFactory, UserFactory


@pytest.fixture
def bot(monkeypatch: pytest.MonkeyPatch):
    """Simulated bot: /getuser answers the rows of `accounts` for the Discord id it is asked."""
    state = {"accounts": [], "status": 200, "calls": []}

    def handler(request: httpx.Request) -> httpx.Response:
        form = dict(httpx.QueryParams(request.content.decode()))
        state["calls"].append(form)
        if state["status"] != 200:
            return httpx.Response(state["status"])
        if request.url.path.endswith("/getuser") and "discord_id" in form:
            return httpx.Response(
                200, json=[a for a in state["accounts"] if str(a["discord_id"]) == form["discord_id"]]
            )
        return httpx.Response(404)

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        dcsbot.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw)
    )
    return state


async def _user(db: AsyncSession, **kwargs) -> User:
    user = UserFactory.build(**kwargs)
    db.add(user)
    await db.commit()
    return user


async def _player(db: AsyncSession, **kwargs) -> Player:
    player = PlayerFactory.build(**kwargs)
    db.add(player)
    await db.commit()
    return player


async def _player_of(db: AsyncSession, user: User) -> Player | None:
    await db.refresh(user)
    return await db.get(Player, user.player_id) if user.player_id else None


@pytest.mark.asyncio
async def test_creates_and_links_unknown_player(db_session: AsyncSession, bot):
    # GIVEN a member with Discord, whose UCID the site does not know
    user = await _user(db_session, discord_id="111")
    bot["accounts"] = [{"ucid": "u-angry", "discord_id": 111, "nick": "Angrydad54", "date": "2026-12-01T20:00:00"}]

    # WHEN
    report = await link_players_by_discord(db_session)

    # THEN the player is created and linked
    player = await _player_of(db_session, user)
    assert player is not None
    assert player.ucid == "u-angry"
    assert player.nickname == "Angrydad54"
    assert player.last_join_at is not None
    assert (report.linked, report.created) == (1, 1)


@pytest.mark.asyncio
async def test_links_existing_player(db_session: AsyncSession, bot):
    # GIVEN a player imported from the old site, linked to nobody
    player = await _player(db_session, ucid="u-martinho", nickname="Martinho")
    user = await _user(db_session, discord_id="222")
    bot["accounts"] = [{"ucid": "u-martinho", "discord_id": 222, "nick": "Martinho", "date": "2026-12-02T20:00:00"}]

    # WHEN
    report = await link_players_by_discord(db_session)

    # THEN the existing player is linked, not duplicated
    assert (await _player_of(db_session, user)).id == player.id
    assert (report.linked, report.created) == (1, 0)
    count = (await db_session.execute(select(Player).where(Player.ucid == "u-martinho"))).scalars().all()
    assert len(count) == 1


@pytest.mark.asyncio
async def test_existing_link_left_untouched(db_session: AsyncSession, bot):
    # GIVEN a member already linked by an admin to another player than the bot's
    manual = await _player(db_session, ucid="u-manual")
    user = await _user(db_session, discord_id="333", player_id=manual.id)
    bot["accounts"] = [{"ucid": "u-bot", "discord_id": 333, "nick": "X", "date": "2026-12-02T20:00:00"}]

    # WHEN
    report = await link_players_by_discord(db_session)

    # THEN the account is not even asked about, and keeps its player
    assert bot["calls"] == []
    assert (await _player_of(db_session, user)).id == manual.id
    assert report.checked == 0


@pytest.mark.asyncio
async def test_player_of_another_account_left_alone(db_session: AsyncSession, bot):
    # GIVEN the bot's UCID is already linked to another site account
    player = await _player(db_session, ucid="u-shared")
    owner = await _user(db_session, player_id=player.id)
    user = await _user(db_session, discord_id="444")
    bot["accounts"] = [{"ucid": "u-shared", "discord_id": 444, "nick": "Twin", "date": "2026-12-02T20:00:00"}]

    # WHEN
    report = await link_players_by_discord(db_session)

    # THEN nothing changes, and the case is counted
    assert await _player_of(db_session, user) is None
    assert (await _player_of(db_session, owner)).id == player.id
    assert (report.linked, report.taken) == (0, 1)


@pytest.mark.asyncio
async def test_several_ucids_takes_the_most_recent(db_session: AsyncSession, bot):
    # GIVEN the bot knows two DCS accounts for one Discord id
    user = await _user(db_session, discord_id="555")
    bot["accounts"] = [
        {"ucid": "u-old", "discord_id": 555, "nick": "Old", "date": "2025-01-01T10:00:00"},
        {"ucid": "u-new", "discord_id": 555, "nick": "New", "date": "2026-11-30T10:00:00"},
        {"ucid": "u-mid", "discord_id": 555, "nick": "Mid", "date": "2026-06-01T10:00:00"},
    ]

    # WHEN
    await link_players_by_discord(db_session)

    # THEN
    assert (await _player_of(db_session, user)).ucid == "u-new"


@pytest.mark.asyncio
async def test_account_unknown_to_bot_is_skipped(db_session: AsyncSession, bot):
    # GIVEN a member who never ran /linkme
    user = await _user(db_session, discord_id="666")

    # WHEN
    report = await link_players_by_discord(db_session)

    # THEN
    assert await _player_of(db_session, user) is None
    assert (report.checked, report.unknown) == (1, 1)


@pytest.mark.asyncio
async def test_bot_error_stops_the_pass_without_raising(db_session: AsyncSession, bot):
    # GIVEN two members to link, and a bot answering 503
    first = await _user(db_session, discord_id="777")
    second = await _user(db_session, discord_id="888")
    bot["status"] = 503

    # WHEN
    report = await link_players_by_discord(db_session)

    # THEN one call only, nothing linked, the next pass will retry
    assert report.bot_error is True
    assert len(bot["calls"]) == 1
    assert await _player_of(db_session, first) is None
    assert await _player_of(db_session, second) is None

    # WHEN the bot is back
    bot["status"] = 200
    bot["accounts"] = [{"ucid": "u-back", "discord_id": 888, "nick": "Back", "date": "2026-12-02T20:00:00"}]
    report = await link_players_by_discord(db_session)

    # THEN
    assert report.bot_error is False
    assert (await _player_of(db_session, second)).ucid == "u-back"


@pytest.mark.asyncio
async def test_user_without_discord_is_not_asked(db_session: AsyncSession, bot):
    # GIVEN a member without Discord
    await _user(db_session, discord_id=None)

    # WHEN
    report = await link_players_by_discord(db_session)

    # THEN
    assert bot["calls"] == []
    assert report.checked == 0


def test_pick_latest_ignores_rows_of_another_discord_id():
    # GIVEN
    entries = [
        {"ucid": "u-other", "discord_id": 2, "date": "2026-12-01T00:00:00"},
        {"ucid": "u-mine", "discord_id": 1, "date": "2026-01-01T00:00:00"},
        {"ucid": "", "discord_id": 1, "date": "2026-12-03T00:00:00"},
    ]

    # WHEN
    account = pick_latest_account(entries, "1")

    # THEN
    assert account["ucid"] == "u-mine"

"""The side of a server map, its tactical notes and its zones (VMCT FEAT-SITAC-LIVE-FEEDBACK)."""

import json

import httpx
import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.user import User
from tests.integration.api.test_server_live_map import KEY, LIVE, Bot, _auth, _user, bot, clean  # noqa: F401

CONTROLLER = "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER"
GAMEMASTER = "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER"
ADVANCED = "ROLE_USER,ROLE_CAMPAIGN_ADVANCED"
NOTES = "/api/campaign-control/map-notes"
ZONES = "/api/campaign-control/zones"
NOTE = {"key": KEY, "theatre": "Syria", "kind": "attack", "lat": 35.5, "lon": 36.5, "text": " SA-6  à détruire "}


@pytest.fixture
def pushed(bot: Bot):  # noqa: F811
    """The bodies the bot received on its action route."""
    bodies: list[dict] = []
    answer = bot.handler

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/action"):
            bodies.append(json.loads(request.content))
        return answer(request)

    bot.handler = handler  # type: ignore[method-assign]
    bot.answers[("POST", "/serverapi/campaign/action")] = (200, {"key": None, "ok": True, "drawn": True})
    return bodies


def _params(**more) -> dict:
    return {"key": KEY, "theatre": "Syria", **more}


# ---------------------------------------------------------------------------------------------------------------------
# The side
# ---------------------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("roles", [CONTROLLER, GAMEMASTER])
async def test_the_controller_and_the_game_master_choose_the_side(
    client: AsyncClient,
    db_session: AsyncSession,
    bot,  # noqa: F811
    roles,
):
    view = "advanced" if roles == CONTROLLER else "full"
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": view})
    user = await _user(db_session, roles)
    for side in ("blue", "red"):
        resp = await client.get(f"/api/dcsbot/campaigns/{KEY}/live", params={"side": side}, headers=_auth(user))
        assert resp.status_code == 200
    # one read per side: the cache does not hand one side's table to the other
    assert [r[2]["side"] for r in bot.campaign_requests()] == ["blue", "red"]


async def test_a_pilot_with_no_red_slot_never_reads_nor_acts_for_red(
    client: AsyncClient,
    db_session: AsyncSession,
    bot,  # noqa: F811
):
    bot.answers[("GET", "/serverapi/campaign/live")] = (200, {**LIVE, "view": "advanced"})
    user = await _user(db_session, ADVANCED, status=User.STATUS_MEMBER)
    marker = {"kind": "marker", "lat": 35, "lon": 36, "text": "-smoke", "side": "red"}
    answers = [
        await client.get(f"/api/dcsbot/campaigns/{KEY}/live", params={"side": "red"}, headers=_auth(user)),
        await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=marker, headers=_auth(user)),
        await client.get(NOTES, params=_params(side="red"), headers=_auth(user)),
        await client.get(ZONES, params={"key": KEY, "side": "red"}, headers=_auth(user)),
    ]
    assert [(a.status_code, a.json()["detail"]["reason"]) for a in answers] == [(403, "side_forbidden")] * 4
    # the bot was asked where he sits, never for red nor to act
    assert {(r[1], r[2].get("side")) for r in bot.campaign_requests()} == {("/serverapi/campaign/live", "blue")}


async def test_an_action_runs_for_the_side_chosen_and_a_campaign_s_for_its_own(
    client: AsyncClient, db_session: AsyncSession, pushed, campaign_privacy
):
    user = await _user(db_session, GAMEMASTER)
    marker = {"kind": "marker", "lat": 35, "lon": 36, "text": "-sa6", "side": "red"}
    await client.post(f"/api/dcsbot/campaigns/{KEY}/action", json=marker, headers=_auth(user))
    await client.post("/api/dcsbot/campaigns/inst1@Oronte/action", json=marker, headers=_auth(user))
    assert pushed[0]["side"] == "red" and "side" not in pushed[1]


# ---------------------------------------------------------------------------------------------------------------------
# The tactical notes
# ---------------------------------------------------------------------------------------------------------------------


async def test_a_controller_s_note_is_kept_and_drawn(client: AsyncClient, db_session: AsyncSession, pushed):
    # GIVEN
    author = await _user(db_session, CONTROLLER)

    # WHEN
    resp = await client.post(NOTES, json=NOTE, headers=_auth(author))

    # THEN
    assert resp.status_code == 201
    body = resp.json()
    note = body["notes"][0]
    assert body["drawn"] is True
    assert (note["text"], note["kind"], note["side"], note["author_nickname"]) == (
        "SA-6 à détruire",
        "attack",
        "blue",
        author.nickname,
    )
    assert pushed == [
        {
            "kind": "notes",
            "theatre": "Syria",
            "notes": [
                {
                    "id": str(note["id"]),
                    "side": "blue",
                    "kind": "attack",
                    "text": "SA-6 à détruire",
                    "author": author.nickname,
                    "lat": 35.5,
                    "lon": 36.5,
                }
            ],
        }
    ]


async def test_each_side_reads_its_notes_and_each_theatre_has_its_own(
    client: AsyncClient, db_session: AsyncSession, pushed
):
    author = await _user(db_session, CONTROLLER)
    for change in ({"text": "bleue"}, {"text": "rouge", "side": "red"}, {"text": "Caucase", "theatre": "Caucasus"}):
        assert (await client.post(NOTES, json={**NOTE, **change}, headers=_auth(author))).status_code == 201
    # the bot gets both sides' notes of the theatre written, and no other theatre's
    assert [[n["text"] for n in p["notes"]] for p in pushed] == [["bleue"], ["bleue", "rouge"], ["Caucase"]]

    pilot = await _user(db_session, ADVANCED, status=User.STATUS_MEMBER)
    blue = await client.get(NOTES, params=_params(), headers=_auth(pilot))
    red = await client.get(NOTES, params=_params(side="red"), headers=_auth(author))
    other = await client.get(NOTES, params={"key": KEY, "theatre": "Caucasus"}, headers=_auth(pilot))
    assert [[n["text"] for n in r.json()["notes"]] for r in (blue, red, other)] == [["bleue"], ["rouge"], ["Caucase"]]


async def test_any_controller_changes_and_deletes_a_note(client: AsyncClient, db_session: AsyncSession, pushed):
    author, other = await _user(db_session, CONTROLLER), await _user(db_session, GAMEMASTER)
    created = (await client.post(NOTES, json=NOTE, headers=_auth(author))).json()["notes"][0]

    changed = await client.put(
        f"{NOTES}/{created['id']}", json={**NOTE, "kind": "defend", "text": "Tenir", "lat": 36}, headers=_auth(other)
    )
    note = changed.json()["notes"][0]
    assert (note["kind"], note["text"], note["lat"]) == ("defend", "Tenir", 36)

    deleted = await client.delete(f"{NOTES}/{created['id']}", params={"key": KEY}, headers=_auth(other))
    assert deleted.status_code == 200 and deleted.json()["notes"] == []
    assert pushed[-1]["notes"] == []
    gone = await client.delete(f"{NOTES}/{created['id']}", params={"key": KEY}, headers=_auth(other))
    assert (gone.status_code, gone.json()["detail"]["reason"]) == (404, "unknown_note")


async def test_a_note_is_kept_when_the_bot_does_not_take_it(
    client: AsyncClient,
    db_session: AsyncSession,
    bot,  # noqa: F811
):
    bot.answers[("POST", "/serverapi/campaign/action")] = (422, {"reason": "bad_request"})
    author = await _user(db_session, CONTROLLER)
    resp = await client.post(NOTES, json=NOTE, headers=_auth(author))
    assert resp.status_code == 201 and resp.json()["drawn"] is False and len(resp.json()["notes"]) == 1


async def test_a_set_the_bot_missed_is_sent_again_by_the_next_read(
    client: AsyncClient,
    db_session: AsyncSession,
    bot,  # noqa: F811
    pushed,
    monkeypatch,
):
    author = await _user(db_session, CONTROLLER)
    note = (await client.post(NOTES, json=NOTE, headers=_auth(author))).json()["notes"][0]
    taken = bot.answers[("POST", "/serverapi/campaign/action")]
    bot.answers[("POST", "/serverapi/campaign/action")] = (503, {})
    await client.delete(f"{NOTES}/{note['id']}", params={"key": KEY}, headers=_auth(author))
    bot.answers[("POST", "/serverapi/campaign/action")] = taken
    pushed.clear()

    await client.get(NOTES, params=_params(), headers=_auth(author))
    assert pushed == []  # tried a moment ago
    monkeypatch.setattr("app.api.campaign_control.RETRY_SECONDS", 0)
    await client.get(NOTES, params=_params(), headers=_auth(author))
    await client.get(NOTES, params=_params(), headers=_auth(author))
    assert [p["notes"] for p in pushed] == [[]]


async def test_a_pilot_reads_and_never_writes_and_a_visitor_reads_nothing(
    client: AsyncClient, db_session: AsyncSession, pushed
):
    pilot = await _user(db_session, ADVANCED)
    assert (await client.post(NOTES, json=NOTE, headers=_auth(pilot))).status_code == 403
    assert (await client.delete(f"{NOTES}/1", params={"key": KEY}, headers=_auth(pilot))).status_code == 403
    assert (await client.get(NOTES, params=_params())).status_code == 403
    assert pushed == []


async def test_a_campaign_takes_no_note(client: AsyncClient, db_session: AsyncSession, pushed):
    author = await _user(db_session, CONTROLLER)
    resp = await client.post(NOTES, json={**NOTE, "key": "inst1@Oronte"}, headers=_auth(author))
    assert (resp.status_code, resp.json()["detail"]["reason"]) == (422, "server_only")


@pytest.mark.parametrize("change", [{"text": "  "}, {"text": "x" * 201}, {"kind": "raid"}, {"side": "x"}, {"lat": 91}])
async def test_a_bad_note_is_422(client: AsyncClient, db_session: AsyncSession, pushed, change):
    author = await _user(db_session, CONTROLLER)
    assert (await client.post(NOTES, json={**NOTE, **change}, headers=_auth(author))).status_code == 422


async def test_a_side_holds_fifty_notes(client: AsyncClient, db_session: AsyncSession, pushed, monkeypatch):
    monkeypatch.setattr("app.api.campaign_control.MAX_NOTES_PER_SIDE", 1)
    author = await _user(db_session, CONTROLLER)
    assert (await client.post(NOTES, json=NOTE, headers=_auth(author))).status_code == 201
    full = await client.post(NOTES, json=NOTE, headers=_auth(author))
    assert (full.status_code, full.json()["detail"]["reason"]) == (409, "too_many_notes")
    assert (await client.post(NOTES, json={**NOTE, "side": "red"}, headers=_auth(author))).status_code == 201


# ---------------------------------------------------------------------------------------------------------------------
# The zones
# ---------------------------------------------------------------------------------------------------------------------


async def test_a_zone_of_a_server_map_belongs_to_a_side(
    client: AsyncClient,
    db_session: AsyncSession,
    bot,  # noqa: F811
):
    author = await _user(db_session, CONTROLLER)
    zone = {"shape": "circle", "geometry": {"center": [36.5, 37.1], "radius_m": 20000}}
    for key, side in ((KEY, "blue"), (KEY, "red"), ("inst1@Oronte", "red")):
        body = {"key": key, "side": side, "name": f"CAP {side}", **zone}
        assert (await client.post(ZONES, json=body, headers=_auth(author))).status_code == 201

    async def names(**params) -> list[str]:
        resp = await client.get(ZONES, params=params, headers=_auth(author))
        return [z["name"] for z in resp.json()["zones"]]

    assert await names(key=KEY) == ["CAP blue"]
    assert await names(key=KEY, side="red") == ["CAP red"]
    # a campaign's zones have no side: everyone there plays the same one
    assert await names(key="inst1@Oronte") == ["CAP red"]

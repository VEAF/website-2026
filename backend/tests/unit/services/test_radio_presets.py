"""Airfield presets of the live radio: VHF AM frequencies read from the bot's /airbases."""

from unittest.mock import patch

import httpx
import pytest

from app.services import dcsbot, radio_presets
from app.utils.cache import radio_airbases_cache, radio_mission_presets_cache

BATUMI = {
    "name": "Batumi",
    "code": "UGSB",
    "coalition": 2,
    # HF, VHF AM, FM, UHF: only the VHF AM one is kept
    "frequencyList": [[4250000, 0], [131000000, 0], [40400000, 1], [260000000, 0]],
}


def test_keeps_the_vhf_am_frequencies_of_each_airfield_by_name():
    # GIVEN
    airbases = [
        {**BATUMI, "frequencyList": [[131000000, 0], [131000000, 0], [124500000, 0], [260000000, 0]]},
        {"name": "Anapa-Vityazevo", "code": "URKA", "coalition": "red", "frequencyList": [[121000000, 0]]},
    ]

    # WHEN
    found = radio_presets.vhf_airbases(airbases)

    # THEN
    assert found == [
        {"name": "Anapa-Vityazevo", "code": "URKA", "coalition": 1, "vhf_mhz": [121.0]},
        {"name": "Batumi", "code": "UGSB", "coalition": 2, "vhf_mhz": [124.5, 131.0]},
    ]


@pytest.mark.parametrize(
    "frequencies,expected",
    [
        # a Lua table with holes arrives as a dict
        ({"1": [131000000, 0], "3": [251000000, 0]}, [131.0]),
        # bare numbers (the terrain's `frequency` field): AM
        ([131000000, 251000000], [131.0]),
        # VHF in FM is not an airfield frequency
        ([[131000000, 1]], []),
        (None, []),
        ("131", []),
        ([[None, 0], [], "x", True], []),
    ],
)
def test_reads_every_shape_of_frequency_list(frequencies, expected):
    # GIVEN an airfield whose frequency list has one of the shapes the bot may send
    airbases = [{"name": "Batumi", "frequencyList": frequencies}]

    # WHEN
    found = radio_presets.vhf_airbases(airbases)

    # THEN
    assert [a["vhf_mhz"] for a in found] == ([expected] if expected else [])


def test_skips_airfields_without_a_name_or_without_vhf():
    # GIVEN
    airbases = [None, {"name": ""}, {"name": "  "}, {"code": "UGSB", "frequencyList": [[131000000, 0]]}, "x"]

    # WHEN
    found = radio_presets.vhf_airbases(airbases)

    # THEN
    assert found == []


@pytest.mark.parametrize("value,expected", [(0, 0), (2, 2), (7, None), ("Blue", 2), ("neutral", 0), (True, None)])
def test_coalition(value, expected):
    # GIVEN
    airbases = [{**BATUMI, "coalition": value}]

    # WHEN
    found = radio_presets.vhf_airbases(airbases)

    # THEN
    assert found[0]["coalition"] == expected


@pytest.fixture
def bot_answers():
    """A fake bot REST API: answers `answer` (status, json body; status None = network error)."""
    radio_airbases_cache.clear()
    state = {"answer": (200, {"airbases": [BATUMI]}), "requests": []}

    def handler(request: httpx.Request) -> httpx.Response:
        state["requests"].append(request)
        status_code, body = state["answer"]
        if status_code is None:
            raise httpx.ConnectError("refused", request=request)
        return httpx.Response(status_code, json=body)

    with patch.object(dcsbot, "_client", new=lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler))):
        yield state
    radio_airbases_cache.clear()


async def test_asks_the_bot_once_for_15_seconds(bot_answers):
    # GIVEN a bot that knows Batumi (fixture)

    # WHEN
    first = await radio_presets.airbase_presets("VEAF - Privé 1")
    second = await radio_presets.airbase_presets("VEAF - Privé 1")

    # THEN
    assert first == second == [{"name": "Batumi", "code": "UGSB", "coalition": 2, "vhf_mhz": [131.0]}]
    assert len(bot_answers["requests"]) == 1
    assert bot_answers["requests"][0].url.path.endswith("/serverapi/airbases")
    assert bot_answers["requests"][0].url.params["server_name"] == "VEAF - Privé 1"


@pytest.mark.parametrize("answer", [(None, None), (500, {}), (200, {"nope": 1}), (200, [])])
async def test_a_bot_that_cannot_answer_gives_none_and_is_asked_again(bot_answers, answer):
    # GIVEN
    bot_answers["answer"] = answer

    # WHEN
    first = await radio_presets.airbase_presets("VEAF - Privé 1")
    second = await radio_presets.airbase_presets("VEAF - Privé 1")

    # THEN
    assert first is None and second is None
    assert len(bot_answers["requests"]) == 2


async def test_a_server_the_bot_does_not_know_is_not_an_outage(bot_answers):
    # GIVEN a bot that answers 404
    bot_answers["answer"] = (404, {"detail": "Server not found."})

    # WHEN / THEN
    with pytest.raises(dcsbot.UnknownServerError):
        await radio_presets.airbase_presets("VEAF - Privé 1")
    assert "VEAF - Privé 1" not in radio_airbases_cache


async def test_no_mission_gives_an_empty_list(bot_answers):
    # GIVEN
    bot_answers["answer"] = (200, {"airbases": []})

    # WHEN
    found = await radio_presets.airbase_presets("VEAF - Privé 1")

    # THEN
    assert found == []


# --- the named channels of the mission's radio plan

MAGIC = {"side": "blue", "kind": "support", "name": "Magic", "title": "Magic AWACS", "freq": 282.2, "mod": "AM"}


def test_a_mission_channel_is_kept_with_the_page_names():
    # GIVEN a channel as the bot serves it (MAGIC)

    # WHEN
    channel = radio_presets.mission_channel(MAGIC)

    # THEN
    assert channel == {
        "side": "blue",
        "kind": "support",
        "name": "Magic",
        "title": "Magic AWACS",
        "freq_mhz": 282.2,
        "modulation": "AM",
    }


@pytest.mark.parametrize(
    "change,expected",
    [
        ({"side": "green"}, ("all", "support", "Magic AWACS")),
        ({"kind": "tanker"}, ("blue", "other", "Magic AWACS")),
        ({"title": None}, ("blue", "support", "Magic")),
    ],
)
def test_an_unknown_side_or_kind_and_a_missing_title_are_read_loosely(change, expected):
    # GIVEN
    entry = {**MAGIC, **change}

    # WHEN
    channel = radio_presets.mission_channel(entry)

    # THEN
    assert (channel["side"], channel["kind"], channel["title"]) == expected


@pytest.mark.parametrize(
    "change",
    [{"name": ""}, {"name": None}, {"freq": "282.2"}, {"freq": True}, {"freq": 0.1}, {"freq": 2000}, {"mod": "USB"}],
)
def test_a_channel_that_cannot_tune_a_radio_is_dropped(change):
    # GIVEN
    entry = {**MAGIC, **change}

    # WHEN
    channel = radio_presets.mission_channel(entry)

    # THEN
    assert channel is None


@pytest.fixture
def bot_presets():
    """A fake bot REST API for /radio/presets: answers `answer` (status, json body; status None = network error)."""
    radio_mission_presets_cache.clear()
    state = {"answer": (200, {"theatre": "Caucasus", "seq": 7, "presets": [MAGIC, {"name": "x"}]}), "requests": []}

    def handler(request: httpx.Request) -> httpx.Response:
        state["requests"].append(request)
        status_code, body = state["answer"]
        if status_code is None:
            raise httpx.ConnectError("refused", request=request)
        return httpx.Response(status_code, json=body)

    with patch.object(dcsbot, "_client", new=lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler))):
        yield state
    radio_mission_presets_cache.clear()


async def test_mission_presets_asks_the_bot_once_for_15_seconds(bot_presets):
    # GIVEN a bot that knows Magic and an unusable channel (fixture)

    # WHEN
    first = await radio_presets.mission_presets("VEAF - Privé 1")
    second = await radio_presets.mission_presets("VEAF - Privé 1")

    # THEN
    assert first == second
    assert first["theatre"] == "Caucasus" and first["seq"] == 7
    assert [c["name"] for c in first["channels"]] == ["Magic"]
    assert len(bot_presets["requests"]) == 1
    assert bot_presets["requests"][0].url.path.endswith("/serverapi/radio/presets")
    assert bot_presets["requests"][0].url.params["server_name"] == "VEAF - Privé 1"


async def test_a_mission_that_published_nothing_gives_no_channel(bot_presets):
    # GIVEN
    bot_presets["answer"] = (200, {"server_name": "x", "theatre": None, "seq": None, "presets": []})

    # WHEN
    found = await radio_presets.mission_presets("VEAF - Privé 1")

    # THEN
    assert found == {"theatre": None, "seq": None, "channels": []}


@pytest.mark.parametrize(
    "answer",
    [(None, None), (500, {}), (200, {"nope": 1}), (200, []), (200, {"presets": "x"})],
)
async def test_mission_presets_from_a_bot_that_cannot_answer_is_none_and_asked_again(bot_presets, answer):
    # GIVEN
    bot_presets["answer"] = answer

    # WHEN
    first = await radio_presets.mission_presets("VEAF - Privé 1")
    second = await radio_presets.mission_presets("VEAF - Privé 1")

    # THEN
    assert first is None and second is None
    assert len(bot_presets["requests"]) == 2


async def test_mission_presets_of_a_server_the_bot_does_not_know_is_not_an_outage(bot_presets):
    # GIVEN a bot that answers 404
    bot_presets["answer"] = (404, {"reason": "unknown_server"})

    # WHEN / THEN
    with pytest.raises(dcsbot.UnknownServerError):
        await radio_presets.mission_presets("VEAF - Privé 1")
    assert "VEAF - Privé 1" not in radio_mission_presets_cache

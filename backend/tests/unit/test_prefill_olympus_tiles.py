"""The tile pre-fill script of the deploy folder (deploy/prefill-olympus-tiles.py)."""

import http.client
import importlib.util
import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
SCRIPT = REPO / "deploy" / "prefill-olympus-tiles.py"

# the backend container only mounts backend/; the CI has the whole repository
pytestmark = pytest.mark.skipif(not SCRIPT.exists(), reason="deploy/ is not available here")

PNG = b"\x89PNG..."
INDEX = {
    "alt-syria/": '<a href="../">../</a>\n<a href="1/">1/</a>  -\n<a href="12/">12/</a>  -\n',
    "alt-syria/1/": '<a href="../">../</a>\n<a href="1/">1/</a>  -\n',
    "alt-syria/1/1/": (
        '<a href="0.png">0.png</a>      17-Mar-2024 15:29        100\r\n'
        '<a href="1.png">1.png</a>      17-Mar-2024 15:29        250\r\n'
    ),
}


class FakeWeb:
    """The index of the source and the site's cache; `fail` holds tiles that answer an error."""

    def __init__(self):
        self.asked: list[str] = []
        self.index_reads = 0
        self.fail: dict[str, int] = {}
        self.cache = "MISS"

    def fetch(self, url: str):
        if url.startswith("https://source/"):
            self.index_reads += 1
            return 200, {}, INDEX[url.removeprefix("https://source/")].encode()
        tile = url.removeprefix("https://site/tiles/olympus/alt-syria/").removesuffix(".png")
        self.asked.append(tile)
        if tile in self.fail:
            return self.fail[tile], {}, b""
        return 200, {"x-tile-cache": self.cache} if self.cache else {}, PNG


@pytest.fixture
def script(monkeypatch):
    spec = importlib.util.spec_from_file_location("prefill_olympus_tiles", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.pauses = []
    monkeypatch.setattr(module.time, "sleep", module.pauses.append)
    return module


@pytest.fixture
def web(script, monkeypatch):
    fake = FakeWeb()
    monkeypatch.setattr(script, "fetch", fake.fetch)
    return fake


@pytest.fixture
def run(script, web, tmp_path):
    base = ["--set", "alt-syria", "--base-url", "https://site", "--source", "https://source", "--state-dir"]
    return lambda *args: script.main([*base, str(tmp_path), *args])


def test_sets_are_those_of_the_map(script):
    # GIVEN the tile sets the campaign map knows
    source = (REPO / "frontend" / "src" / "utils" / "campaign.ts").read_text(encoding="utf-8")
    # WHEN / THEN the script fills the same ones
    assert set(re.findall(r"folder: '(alt-[^']+)'", source)) == set(script.SETS)


def test_dry_run_counts_without_asking_a_tile(run, web, capsys):
    # GIVEN a set of two tiles at zoom 1 and others at zoom 12
    # WHEN
    assert run("--dry-run") == 0
    # THEN zoom 12 is beyond the limit, and no tile was asked
    assert re.search(r"total\s+2\s", capsys.readouterr().out)
    assert web.asked == []


def test_goes_on_where_it_stopped(run, web):
    # GIVEN a first run limited to one tile
    assert run("--limit", "1") == 0
    reads = web.index_reads
    # WHEN it runs again, twice
    assert run() == 0
    assert run() == 0
    # THEN each tile was asked once, and the index read once
    assert web.asked == ["1/1/0", "1/1/1"]
    assert web.index_reads == reads


def test_stops_on_errors_in_a_row_and_asks_these_tiles_again(run, web, capsys):
    # GIVEN a source that is down
    web.fail = {"1/1/0": 502, "1/1/1": 0}
    # WHEN
    assert run("--max-errors", "2") == 1
    # THEN it stopped at the second error
    assert web.asked == ["1/1/0", "1/1/1"]
    assert "2 errors in a row" in capsys.readouterr().err
    # WHEN the source is back THEN the tile is asked again
    web.fail.clear()
    web.asked.clear()
    assert run() == 0
    assert web.asked == ["1/1/0", "1/1/1"]


def test_one_bad_tile_does_not_block_the_others(run, web):
    # GIVEN a tile of the index that does not exist
    web.fail["1/1/0"] = 404
    # WHEN it runs twice
    assert run() == 0
    assert run() == 0
    # THEN the other tile was asked once, and the bad one each time
    assert web.asked == ["1/1/0", "1/1/1", "1/1/0"]


def test_a_cut_answer_is_an_error_like_another(script, monkeypatch):
    # GIVEN a connection cut in the middle of a tile
    def cut(*_args, **_kwargs):
        raise http.client.IncompleteRead(b"")

    monkeypatch.setattr(script.urllib.request, "urlopen", cut)
    # WHEN / THEN
    assert script.fetch("https://site/tile.png")[0] == 0


def test_stops_when_the_answer_does_not_come_from_the_tile_cache(run, web):
    # GIVEN a site without the tile cache
    web.cache = None
    # WHEN / THEN it stops at the first tile
    assert run() == 1
    assert web.asked == ["1/1/0"]


@pytest.mark.parametrize(("cache", "paced"), [("MISS", 2), ("HIT", 0)])
def test_only_waits_after_a_tile_fetched_from_the_source(run, web, script, cache, paced):
    # GIVEN the index already read, and tiles the site has cached or not
    run("--dry-run")
    script.pauses.clear()
    web.cache = cache
    # WHEN
    assert run("--rate", "2") == 0
    # THEN half a second between two tiles of the source, none for the cached ones
    assert len(script.pauses) == paced
    assert all(0.4 < pause <= 0.5 for pause in script.pauses)

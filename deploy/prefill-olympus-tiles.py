#!/usr/bin/env python3
"""Pre-fill the site's tile cache with the DCS Olympus tiles of the campaign map.

Reads the list of existing tiles from the directory index of maps.dcsolympus.com, then asks the site for each of them
(`/tiles/olympus/<set>/<z>/<x>/<y>.png`), so nginx caches them under the key the map uses. Standard library only.

    python3 prefill-olympus-tiles.py --dry-run            # tiles, size and duration per theatre; no tile is fetched
    python3 prefill-olympus-tiles.py                      # all the sets, zooms 1 to 11
    python3 prefill-olympus-tiles.py --set alt-syria      # one set

One tile at a time, at most `--rate` a second. Run it again after a stop: it goes on where it was (`--state-dir`).
Olympus only: OpenStreetMap's tile policy forbids fetching tiles nobody is looking at.
"""

from __future__ import annotations

import argparse
import http.client
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

# the folders of OLYMPUS_MAPS in frontend/src/utils/campaign.ts (a test compares the two lists)
SETS = [
    "alt-caucasus",
    "alt-syria",
    "alt-persiangulf",
    "alt-marianasislands",
    "alt-MarianaIslandsWWII",
    "alt-nevada",
    "alt-Normandy",
    "alt-GermanyCW",
]
USER_AGENT = "VEAF-website/1.0 (+https://www.veaf.org; tile cache pre-fill)"
INDEX_PAUSE = 0.2  # seconds between two index pages: small pages, read once and kept in --state-dir
CACHED = ("HIT", "STALE", "UPDATING", "REVALIDATED")  # X-Tile-Cache values that did not wait for a new tile

Tile = tuple[int, int, int, int]  # zoom, x, y, size in bytes


class Stop(Exception):
    """The run cannot go on; the message says why."""


def fetch(url: str) -> tuple[int, dict[str, str], bytes]:
    """GET: status, headers (lower-case names) and body. A network failure is status 0."""
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read()
    except urllib.error.HTTPError as error:
        return error.code, {k.lower(): v for k, v in error.headers.items()}, b""
    except (OSError, ValueError, http.client.HTTPException) as error:
        return 0, {"error": str(error)}, b""


def parse_folders(html: str) -> list[int]:
    return sorted(int(name) for name in re.findall(r'href="(\d+)/"', html))


def parse_tiles(html: str) -> list[tuple[int, int]]:
    """(y, size in bytes) of each tile of a column's index."""
    return sorted((int(y), int(size)) for y, size in re.findall(r'href="(\d+)\.png".*?(\d+)\s*$', html, re.M))


def read_index(source: str, path: str) -> str:
    for attempt in range(3):
        time.sleep(INDEX_PAUSE if attempt == 0 else 5 * attempt)
        status, _, body = fetch(f"{source}/{path}")
        if status == 200:
            return body.decode("utf-8", "replace")
    raise Stop(
        f"the index {source}/{path} answered {status or 'nothing'} three times: without it the tiles are unknown"
    )


def list_tiles(source: str, tileset: str, max_zoom: int, state_dir: Path) -> list[Tile]:
    """The tiles a set really has, from its index; kept in the state folder, so a second run does not read it again."""
    kept = state_dir / f"{tileset}-z{max_zoom}.json"
    if kept.exists():
        return [(z, x, y, size) for z, x, y, size in json.loads(kept.read_text())]
    tiles: list[Tile] = []
    for zoom in parse_folders(read_index(source, f"{tileset}/")):
        if zoom > max_zoom:
            continue
        for x in parse_folders(read_index(source, f"{tileset}/{zoom}/")):
            tiles += [(zoom, x, y, size) for y, size in parse_tiles(read_index(source, f"{tileset}/{zoom}/{x}/"))]
    if not tiles:
        raise Stop(f"no tile found in the index of {tileset}: has its format changed?")
    write_atomically(kept, json.dumps(tiles))
    return tiles


def write_atomically(path: Path, text: str) -> None:
    partial = path.with_name(path.name + ".tmp")
    partial.write_text(text)
    partial.replace(path)


def duration(seconds: float) -> str:
    minutes = round(seconds / 60)
    return f"{minutes // 60} h {minutes % 60:02d}" if minutes >= 60 else f"{minutes} min"


def read_done(path: Path) -> set[str]:
    return set(path.read_text().split()) if path.exists() else set()


def prefill(base_url: str, tileset: str, tiles: list[Tile], args: argparse.Namespace, budget: int | None) -> int:
    """Ask the site for each tile not done yet; the number of tiles asked. Raises Stop on repeated errors."""
    done_file = args.state_dir / f"{tileset}.done"
    done = read_done(done_file)
    todo = [tile for tile in tiles if f"{tile[0]}/{tile[1]}/{tile[2]}" not in done]
    print(f"{tileset}: {len(todo)} tiles to ask, {len(tiles) - len(todo)} already done", flush=True)
    asked = fetched = errors = in_a_row = 0
    with done_file.open("a") as log:
        for zoom, x, y, _ in todo:
            if budget is not None and asked >= budget:
                break
            started = time.monotonic()
            path = f"{zoom}/{x}/{y}"
            status, headers, body = fetch(f"{base_url}/tiles/olympus/{tileset}/{path}.png")
            asked += 1
            if status != 200:
                # left out of the done file: the next run asks it again
                errors += 1
                in_a_row += 1
                print(f"  {path}: {status or headers.get('error')}", file=sys.stderr, flush=True)
                if in_a_row >= args.max_errors:
                    raise Stop(f"{in_a_row} errors in a row, the last on {tileset}/{path}; run again later to go on")
                time.sleep(args.retry_pause * 2 ** (in_a_row - 1))
                continue
            in_a_row = 0
            cache = headers.get("x-tile-cache", "")
            if not cache or not body.startswith(b"\x89PNG"):
                raise Stop(f"{base_url} did not answer {tileset}/{path} as the tile cache does (X-Tile-Cache, PNG)")
            log.write(path + "\n")
            log.flush()
            # a tile already cached costs the source nothing: no pause
            if cache not in CACHED:
                fetched += 1
                time.sleep(max(0.0, 1 / args.rate - (time.monotonic() - started)))
            if asked % 200 == 0:
                print(f"  {asked}/{len(todo)} (zoom {zoom}), {fetched} from the source, {errors} errors", flush=True)
    again = ", run again to retry them" if errors else ""
    print(f"{tileset}: {asked} asked, {fetched} from the source, {errors} errors{again}", flush=True)
    return asked


def positive(text: str) -> float:
    value = float(text)
    if value <= 0:
        raise argparse.ArgumentTypeError("must be above 0")
    return value


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="count only: reads the index, fetches no tile")
    parser.add_argument("--set", action="append", choices=SETS, dest="sets", help="one set (repeatable); default: all")
    parser.add_argument("--max-zoom", type=int, default=11, help="deepest zoom (default 11)")
    parser.add_argument("--rate", type=positive, default=2.0, help="tiles a second fetched from the source (default 2)")
    parser.add_argument("--limit", type=int, help="stop after this many tiles (to try it out)")
    parser.add_argument("--max-errors", type=int, default=5, help="errors in a row before stopping (default 5)")
    parser.add_argument("--retry-pause", type=float, default=5.0, help="first pause after an error, doubled each time")
    parser.add_argument("--base-url", default="https://www.veaf.org", help="the site whose cache is filled")
    parser.add_argument("--source", default="https://maps.dcsolympus.com/maps", help="where the index is read")
    parser.add_argument(
        "--state-dir", type=Path, default=Path("tiles-prefill"), help="index and progress, for a resume"
    )
    args = parser.parse_args(argv)
    if args.max_errors < 1:
        parser.error("--max-errors must be at least 1")
    return args


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    args.state_dir.mkdir(parents=True, exist_ok=True)
    base_url, source = args.base_url.rstrip("/"), args.source.rstrip("/")
    total_tiles = total_bytes = asked = 0
    try:
        if args.dry_run:
            print(f"{'set':<24}{'tiles':>8}{'MB':>8}{'duration':>12}   (at {args.rate:g} tiles/s)")
        for tileset in args.sets or SETS:
            tiles = list_tiles(source, tileset, args.max_zoom, args.state_dir)
            if args.dry_run:
                size = sum(tile[3] for tile in tiles)
                total_tiles += len(tiles)
                total_bytes += size
                time_needed = duration(len(tiles) / args.rate)
                print(f"{tileset:<24}{len(tiles):>8}{size / 1e6:>8.0f}{time_needed:>12}", flush=True)
                continue
            asked += prefill(base_url, tileset, tiles, args, None if args.limit is None else args.limit - asked)
            if args.limit is not None and asked >= args.limit:
                break
        if args.dry_run:
            print(f"{'total':<24}{total_tiles:>8}{total_bytes / 1e6:>8.0f}{duration(total_tiles / args.rate):>12}")
    except Stop as stop:
        print(f"stopped: {stop}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("interrupted: run again to go on from there", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())

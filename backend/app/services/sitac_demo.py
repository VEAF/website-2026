"""A made-up SITAC recording, for the tests and to try the player on a machine without a server (VMCT
FEAT-SITAC-FLIGHT-RECORDING 03): no real evening was recorded yet when the player was written.

Over Kutaisi, in the Caucasus: two blue pilots fly circles, a red pilot crosses the map, a red AI aircraft patrols, an
SA-11 battery stands, one missile is fired; a controller draws a zone, writes a task, names a pilot; two pilots drop a mark on the timeline. The three views are
cut as the bot cuts them (each side sees its own and the enemy it detected). The flight stops for a while in the
middle, as when everybody leaves: the folder gets a `gap` line. The radio is a list of transmissions on both sides, with
or without their audio (`tone` writes a beep per transmission when ffmpeg is installed).

Written through the recorder's own writer, so the files are exactly what a real recording holds.
"""

import math
import shutil
import subprocess
import tempfile
import wave
from dataclasses import dataclass, field
from pathlib import Path

from app.services import sitac_store
from app.services.sitac_store import TrackWriter

KUTAISI = (42.176, 42.482)
BLUE_UCIDS = ("demo-ucid-zip", "demo-ucid-fullgas")
RED_UCID = "demo-ucid-ivan"
MISSION = {"name": "Démo SITAC", "theatre": "Caucasus"}


@dataclass
class Demo:
    first: float
    last: float
    ucids: list[str]
    # the gateway's index of who spoke: started_at/ended_at ISO, coalition, sender, unit…
    transmissions: list[dict] = field(default_factory=list)
    stats: sitac_store.WriterStats | None = None


def _circle(center: tuple[float, float], radius_deg: float, period_s: float, t: float, phase: float = 0.0):
    angle = 2 * math.pi * t / period_s + phase
    lat = center[0] + radius_deg * math.sin(angle)
    lon = center[1] + radius_deg * 1.35 * math.cos(angle)
    heading = (math.degrees(-angle) + 360) % 360
    return lat, lon, heading


def _frames(t: float, start: float) -> dict[str, dict]:
    """The three views at *t*, as the bot cuts them."""
    s = t - start
    blue = []
    for index, (name, callsign, ucid_phase) in enumerate((("Zip", "Enfield11", 0.0), ("Fullgas", "Enfield12", 0.6))):
        lat, lon, heading = _circle(KUTAISI, 0.25, 600, s, ucid_phase)
        blue.append(
            {
                "name": f"Enfield 1-{index + 1}",
                "playerName": name,
                "coalition": "blue",
                "unitType": "F-16C_50",
                "latitude": lat,
                "longitude": lon,
                "altitude": 6000 + 300 * index,
                "heading": heading,
                "speed": 230,
                "callsign": callsign,
                "spawnedAt": 120 + index,
                "fuel": max(0.2, 0.9 - s / 7200),
                # Zip fires his two AMRAAMs ten minutes in: « Winchester » on the radar's label (VMCT FEAT-SITAC-REPLAY-LIVE-TOOLS)
                "weapons": [{"name": "AIM-120C", "count": 2 if index or s < 600 else 0, "kind": "missile"}],
            }
        )
    # a red pilot crossing from the north-east, back and forth
    leg = (s % 1200) / 1200
    leg = leg * 2 if leg < 0.5 else (1 - leg) * 2
    red = {
        "name": "Ivan 1",
        "playerName": "Ivan",
        "coalition": "red",
        "unitType": "MiG-29S",
        "latitude": 42.9 - 0.6 * leg,
        "longitude": 43.4 - 0.7 * leg,
        "altitude": 7000,
        "heading": 225 if (s % 1200) < 600 else 45,
        "speed": 250,
        "callsign": "Ivan1",
        "spawnedAt": 300,
    }
    lat, lon, heading = _circle((42.6, 43.0), 0.15, 900, s)
    red_ai = {"name": "Red CAP", "side": "red", "kind": "aircraft", "type": "Su-27", "lat": lat, "lon": lon}
    red_ai.update({"altitude": 8000, "heading": heading, "speed": 220})
    sam = [
        {"name": f"SA-11 {n}", "side": "red", "kind": "ground", "role": "sam", "type": kind, "lat": 42.45 + n * 0.002}
        | {"lon": 42.95, "group": "SA-11 Kopyl", "threat": 35000}
        for n, kind in enumerate(("SA-11 Buk LN 9A310M1", "SA-11 Buk SR 9S18M1", "SA-11 Buk CC 9S470M1"))
    ]
    own = [
        {"name": "Patriot", "side": "blue", "kind": "ground", "role": "sam", "type": "Patriot ln"}
        | {"lat": 42.17, "lon": 42.47, "threat": 100000}
    ]
    # one missile in flight for 40 s, fired by Zip at the CAP
    weapons = []
    if 200 <= s % 900 < 240:
        progress = (s % 900 - 200) / 40
        lat0, lon0 = KUTAISI
        weapons.append(
            {
                "id": 1000 + int(s // 900),
                "type": "AIM_120C",
                "name": "AIM-120C",
                "category": "missile",
                "shooter": "Zip",
                "side": "blue",
                "latitude": lat0 + (lat - lat0) * progress,
                "longitude": lon0 + (lon - lon0) * progress,
                "altitude": 7000,
                "heading": 45,
                "speed": 1200,
            }
        )
    common = {"lease_seconds_left": 50, "players_age_seconds": 1, "units_age_seconds": 3, "units_pass": 1}
    common |= {
        "started": int(start) - 600,
        "received": True,
        "refresh": {"seq": 1, "age_seconds": None, "captures": []},
    }
    # the mission's weather, as `veafWeather.sitacMissionWeather` writes it (VMCT FEAT-SITAC-LIVE-WEATHER)
    common["weather"] = {
        "qnh_hpa": 1013,
        "qnh_inhg": 29.92,
        "temperature_c": 15,
        "wind_from_true": 276,
        "wind_from_mag": 270,
        "wind_kt": 12,
        "wind_mps": 6,
        "visibility_m": 10000,
        "clouds": {"coverage": "FEW", "base_ft": 3000},
    }
    airfields = [{"id": 25, "name": "Kutaisi", "side": "blue"}, {"id": 29, "name": "Nalchik", "side": "red"}]
    detected = red_ai | {"detected": True}
    return {
        "blue": common
        | {"key": "server:demo", "side": "blue", "players": blue, "aircraft": [detected], "weapons": weapons}
        | {"units": own + [u | {"detected": True} for u in sam[:1]], "airfields": airfields[:1]}
        | {"bullseye": {"blue": {"latitude": 42.3, "longitude": 42.7}}},
        "red": common
        | {"key": "server:demo", "side": "red", "players": [red], "aircraft": [], "weapons": []}
        | {"units": sam, "airfields": airfields[1:], "bullseye": {"red": {"latitude": 42.8, "longitude": 43.2}}},
        "game_master": common
        | {"key": "server:demo", "players": [*blue, red], "aircraft": [red_ai], "weapons": weapons}
        | {"units": own + sam, "airfields": airfields}
        | {"bullseye": {"blue": {"latitude": 42.3, "longitude": 42.7}, "red": {"latitude": 42.8, "longitude": 43.2}}},
    }


def _objects() -> dict:
    return {"zones": [], "notes": [], "cards": []}


def write(
    folder: Path,
    start: float,
    *,
    minutes: float = 20,
    pause_at_minute: float | None = 8,
    pause_minutes: float = 5,
    fast: float = 2.0,
    slow: float = 10.0,
    chunk_seconds: float = 300,
) -> Demo:
    """Write a made-up recording into *folder* (its `chunks/`), from *start* (epoch seconds) for *minutes* of flight,
    with a pause in the middle. Returns what it holds: its first and last times, the players, the radio's index."""
    writer = TrackWriter(folder, chunk_seconds=chunk_seconds, slow_seconds=slow)
    ucids = [*BLUE_UCIDS, RED_UCID]
    t = start
    end_of_flight = start + minutes * 60
    pause = (
        None
        if pause_at_minute is None
        else (start + pause_at_minute * 60, start + (pause_at_minute + pause_minutes) * 60)
    )
    end = end_of_flight + (pause_minutes * 60 if pause else 0)
    while t <= end:
        if pause and pause[0] <= t < pause[1]:
            if writer.last_t is not None and writer.last_t < pause[0]:
                writer.flush()
                writer.pause()
            t += fast
            continue
        if writer.needs_keyframe(t):
            writer.open_chunk(t, _objects_at(t, start), ucids, MISSION)
        for line in _changes(t, start, fast):
            writer.add_line(line)
        for view, data in _frames(t, start).items():
            writer.add_frame(t, view, data)
        t += fast
    writer.flush()
    return Demo(
        first=start, last=writer.last_t or start, ucids=ucids, transmissions=_transmissions(start, minutes, pause)
    )


ZONE = {
    "id": 1,
    "key": "server:demo",
    "side": "blue",
    "name": "CAP Est",
    "shape": "circle",
    "geometry": {"center": [42.5, 43.0], "radius_m": 20000},
    "by": "Controleur",
}
NOTE = {
    "id": 2,
    "key": "server:demo",
    "theatre": "Caucasus",
    "side": "blue",
    "kind": "attack",
    "lat": 42.45,
    "lon": 42.95,
    "text": "Détruire le SA-11",
    "by": "Controleur",
}


def _card(started: int, callsign: str) -> dict:
    return {
        "id": 3,
        "key": "server:demo",
        "started": started,
        "player_name": "Zip",
        "spawned_at": 120,
        "by": "Controleur",
        "callsign": callsign,
        "mission": "CAP",
        "zone": "CAP Est",
        "report_distance": None,
        "coord_format": None,
        "show_circle": None,
        "superseded": False,
    }


def _objects_at(t: float, start: float) -> dict:
    """The objects as they are at *t*: what `_changes` wrote before it."""
    s = t - start
    started = int(start) - 600
    objects = _objects()
    if s >= 60:
        objects["zones"].append(ZONE)
    if s >= 120:
        objects["notes"].append(NOTE)
    if s >= 180:
        objects["cards"].append(_card(started, "Viper 1" if s < 420 else "Viper 2"))
    return objects


def _changes(t: float, start: float, fast: float) -> list[dict]:
    """The controller's changes, and the pilots' marks, made between the frame before *t* and *t*."""
    s = t - start
    started = int(start) - 600
    out = []

    def at(moment: float) -> bool:
        return s - fast < moment <= s

    if at(60):
        out.append(
            {"t": t, "type": "change", "object": "zone", "op": "create", "id": 1, "data": ZONE, "by": "Controleur"}
        )
    if at(120):
        out.append(
            {"t": t, "type": "change", "object": "note", "op": "create", "id": 2, "data": NOTE, "by": "Controleur"}
        )
    if at(180):
        card = _card(started, "Viper 1")
        out.append(
            {"t": t, "type": "change", "object": "card", "op": "create", "id": 3, "data": card, "by": "Controleur"}
        )
    if at(420):
        card = _card(started, "Viper 2")
        out.append(
            {"t": t, "type": "change", "object": "card", "op": "update", "id": 3, "data": card, "by": "Controleur"}
        )
    if at(150):
        out.append({"t": t, "type": "mark", "text": "Tir AIM-120 sur le Su-27", "by": "Zip"})
    if at(450):
        out.append({"t": t, "type": "mark", "text": "Viper 2 RTB", "by": "Rex"})
    return out


def _transmissions(start: float, minutes: float, pause: tuple[float, float] | None) -> list[dict]:
    """A transmission every 40 s or so, blue and red, none during the pause."""
    out = []
    speakers = [("Zip", 2, "F-16C_50", 251.0), ("Fullgas", 2, "F-16C_50", 251.0), ("Ivan", 1, "MiG-29S", 124.0)]
    s = 15.0
    number = 1
    span = minutes * 60 + (pause[1] - pause[0] if pause else 0)
    while s < span - 10:
        t = start + s
        if not pause or not (pause[0] - 5 <= t < pause[1]):
            sender, coalition, unit, frequency = speakers[number % len(speakers)]
            duration = 2.0 + (number % 3)
            out.append(
                {
                    "id": number,
                    "started_at": sitac_store.iso(t),
                    "ended_at": sitac_store.iso(t + duration),
                    "duration_s": duration,
                    "frequency_mhz": frequency,
                    "modulation": "AM",
                    "coalition": coalition,
                    "sender": sender,
                    "unit": unit,
                    "kind": "srs",
                }
            )
            number += 1
        s += 37
    return out


def tone(path: Path, seconds: float, pitch: float = 660.0) -> bool:
    """A beep of *seconds* as Ogg Opus at *path*, through ffmpeg; False when ffmpeg is not installed."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        return False
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "tone.wav"
        _wav(source, [(0.0, seconds, pitch)], seconds)
        return _to_opus(ffmpeg, source, path)


def mix(path: Path, since: float, until: float, transmissions: list[dict], pitch: float = 660.0) -> bool:
    """One track of the period, a beep at each transmission, as the gateway's mix: second n is *since* + n."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        return False
    from datetime import datetime

    beeps = []
    for t in transmissions:
        a = datetime.fromisoformat(t["started_at"].replace("Z", "+00:00")).timestamp() - since
        b = datetime.fromisoformat(t["ended_at"].replace("Z", "+00:00")).timestamp() - since
        if b > 0 and a < until - since:
            beeps.append((max(0.0, a), b, pitch + 110 * (t["id"] % 4)))
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "mix.wav"
        _wav(source, beeps, until - since)
        return _to_opus(ffmpeg, source, path)


def _wav(path: Path, beeps: list[tuple[float, float, float]], seconds: float, rate: int = 8000) -> None:
    samples = bytearray(int(seconds * rate) * 2)
    for a, b, pitch in beeps:
        for n in range(int(a * rate), min(int(b * rate), len(samples) // 2)):
            # a warbling beep, so two of them are told apart
            value = int(
                8000 * math.sin(2 * math.pi * pitch * n / rate) * (0.6 + 0.4 * math.sin(2 * math.pi * 3 * n / rate))
            )
            samples[2 * n : 2 * n + 2] = value.to_bytes(2, "little", signed=True)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(bytes(samples))


def _to_opus(ffmpeg: str, source: Path, target: Path) -> bool:
    target.parent.mkdir(parents=True, exist_ok=True)
    done = subprocess.run(
        [ffmpeg, "-loglevel", "error", "-y", "-i", str(source), "-c:a", "libopus", "-b:a", "16k", str(target)],
        check=False,
    )
    return done.returncode == 0

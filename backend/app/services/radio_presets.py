"""Radio presets offered by the live radio.

- The VHF frequencies of the running mission's airfields: the bot reads each airfield's default ATC frequencies
  from the DCS terrain when a mission loads, and serves them on `GET /serverapi/airbases?server_name=`
  (`frequencyList`: `[hz, modulation]` pairs, modulation 0 = AM). These are DCS's frequencies, not the VEAF plan.
- The named channels of the mission's VEAF radio plan (Magic, Texaco, the flights...): the mission sends them to the
  bot (`veafRadioPresets`), which serves them on `GET /serverapi/radio/presets?server_name=` (srsgateway plugin).
"""

import logging
import math

from app.services import dcsbot

logger = logging.getLogger(__name__)

# Airfield VHF in AM: the aviation band, 108 to 156 MHz (UHF 225-400, FM 30-88 and HF are left out)
VHF_MIN_HZ = 108_000_000
VHF_MAX_HZ = 156_000_000
AM = 0

_SIDES = {"neutral": 0, "neutrals": 0, "red": 1, "blue": 2}


def _coalition(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value in (0, 1, 2) else None
    if isinstance(value, str):
        return _SIDES.get(value.strip().lower())
    return None


def _frequencies(value: object) -> list[tuple[float, int]]:
    """(Hz, modulation) pairs of a `frequencyList`: a list (or a Lua table turned dict) of `[hz, mod]` pairs, or of
    bare numbers (AM)."""
    items = value.values() if isinstance(value, dict) else value if isinstance(value, list) else []
    out = []
    for item in items:
        if isinstance(item, int | float) and not isinstance(item, bool):
            out.append((float(item), AM))
        elif isinstance(item, list | tuple) and item and isinstance(item[0], int | float):
            modulation = item[1] if len(item) > 1 and isinstance(item[1], int) else AM
            out.append((float(item[0]), modulation))
    return out


def vhf_airbases(airbases: list) -> list[dict]:
    """Airfields with at least one VHF AM frequency, by name; each frequency once, in MHz."""
    out = []
    for airbase in airbases:
        if not isinstance(airbase, dict) or not isinstance(airbase.get("name"), str) or not airbase["name"].strip():
            continue
        vhf = sorted(
            {
                round(hz / 1e6, 3)
                for hz, modulation in _frequencies(airbase.get("frequencyList"))
                if modulation == AM and VHF_MIN_HZ <= hz <= VHF_MAX_HZ
            }
        )
        if not vhf:
            continue
        code = airbase.get("code")
        out.append(
            {
                "name": airbase["name"].strip(),
                "code": (code.strip() or None) if isinstance(code, str) else None,
                "coalition": _coalition(airbase.get("coalition")),
                "vhf_mhz": vhf,
            }
        )
    return sorted(out, key=lambda a: a["name"].casefold())


async def airbase_presets(server_name: str) -> list[dict] | None:
    """The VHF airfields of the server's mission; [] without a mission; None when the bot cannot say."""
    airbases = await dcsbot.get_airbases(server_name)
    return None if airbases is None else vhf_airbases(airbases)


# --- the named channels of the mission's radio plan

SIDES = ("blue", "red", "neutral", "all")
KINDS = ("airfield", "support", "carrier", "jtac", "flight", "beacon", "other")
MODULATIONS = ("AM", "FM")
MIN_MHZ, MAX_MHZ = 1.0, 1000.0


def _text(value: object, limit: int) -> str | None:
    if not isinstance(value, str):
        return None
    text = "".join(ch for ch in value if ch.isprintable()).strip()
    return text[:limit] or None


def mission_channel(entry: object) -> dict | None:
    """One channel as the page gets it; None when it cannot tune a radio. The bot checks them already: this is the
    same rule, so that a bot of another version cannot put anything else on the page."""
    if not isinstance(entry, dict):
        return None
    name = _text(entry.get("name"), 64)
    freq = entry.get("freq")
    if name is None or isinstance(freq, bool) or not isinstance(freq, int | float):
        return None
    if not math.isfinite(freq) or not MIN_MHZ <= freq <= MAX_MHZ:
        return None
    modulation = entry.get("mod")
    if modulation not in MODULATIONS:
        return None
    return {
        "side": entry.get("side") if entry.get("side") in SIDES else "all",
        "kind": entry.get("kind") if entry.get("kind") in KINDS else "other",
        "name": name,
        "title": _text(entry.get("title"), 128) or name,
        "freq_mhz": round(float(freq), 3),
        "modulation": modulation,
    }


async def mission_presets(server_name: str) -> dict | None:
    """The named channels of the server's mission, `{theatre, seq, channels}`; `channels: []` when the mission
    published none; None when the bot cannot say."""
    data = await dcsbot.get_radio_presets(server_name)
    if data is None:
        return None
    channels = [c for c in (mission_channel(e) for e in data["presets"]) if c is not None]
    seq = data.get("seq")
    return {
        "theatre": _text(data.get("theatre"), 64),
        "seq": seq if isinstance(seq, int) and not isinstance(seq, bool) else None,
        "channels": channels,
    }

"""Campaign save history: the copies the bot keeps of each campaign's save, read from a read-only folder.

The bot's `campaign` plugin writes, under `CAMPAIGN_SAVES_DIR` (the Storage Box share, mounted read-only here):

    <key>/copies/<stamp>.state.gz + <stamp>.sitac.json.gz + <stamp>.json
    <key>/before-restore/<stamp>.state.gz + <stamp>.sitac.json.gz + <stamp>.json
    <key>/restores.jsonl

`<stamp>` is the save time, UTC (`20261213T101500Z`); `<stamp>.json` is the copy's summary, `<stamp>.sitac.json.gz`
its whole `sitac` block (the game master's view). The site only reads; a restore is asked of the bot.
"""

import gzip
import json
import re
from datetime import UTC, datetime
from pathlib import Path

from app.config import settings
from app.models.user import User
from app.services.discord_role_sync import ROLE_CAMPAIGN_ADMIN, ROLE_CAMPAIGN_GAMEMASTER

COPIES = "copies"
BEFORE_RESTORE = "before-restore"
RESTORE_LOG = "restores.jsonl"
STAMP_FORMAT = "%Y%m%dT%H%M%SZ"
_STAMP = re.compile(r"\A\d{8}T\d{6}Z\Z")
#: the bot's tiers (plugins/campaign/history.py): slot size in seconds, and how many slots back from now
TIERS = (("hour", 360, 10), ("hourly", 3600, 12), ("daily", 86400, 30))
#: the summary's per-zone table: in the detail only, the list stays light
LIST_HIDDEN_KEYS = ("zone_owners",)


class HistoryError(Exception):
    """A history that cannot be read; `status_code` and `reason` are the HTTP answer."""

    def __init__(self, status_code: int, reason: str):
        super().__init__(f"{status_code} {reason}")
        self.status_code = status_code
        self.reason = reason


def history_role(user: User | None) -> str | None:
    """The role the bot is told for a restore: `admin` (campaign admin or site admin), `game_master`, or None."""
    if user is None:
        return None
    if user.is_admin or user.has_role(ROLE_CAMPAIGN_ADMIN):
        return "admin"
    if user.has_role(ROLE_CAMPAIGN_GAMEMASTER):
        return "game_master"
    return None


def _is_plain_name(name: str) -> bool:
    return (
        bool(name) and name not in (".", "..") and not any(c in name for c in "/\\:\0") and Path(name).parts == (name,)
    )


def is_campaign_key(key: str) -> bool:
    """`<instance>@<folder>`, two plain names: nothing that leaves the history folder."""
    parts = key.split("@")
    return len(parts) == 2 and all(_is_plain_name(p) for p in parts)


def root() -> Path:
    """The history folder. Raises HistoryError 503 `history_disabled` when none is configured."""
    if not settings.CAMPAIGN_SAVES_DIR:
        raise HistoryError(503, "history_disabled")
    return Path(settings.CAMPAIGN_SAVES_DIR)


def campaign_dir(key: str) -> Path:
    if not is_campaign_key(key):
        raise HistoryError(404, "unknown_campaign")
    return root() / key


def tier_of(timestamp: float, now: float) -> str | None:
    """The tier a copy of this time is in now, as the bot thins them; None when older than every tier."""
    for name, slot, count in TIERS:
        if int(timestamp // slot) > int(now // slot) - count:
            return name
    return None


def parse_stamp(value: str) -> float:
    return datetime.strptime(value, STAMP_FORMAT).replace(tzinfo=UTC).timestamp()


def list_campaigns() -> list[str]:
    """The campaign keys that have a history folder, sorted."""
    base = root()
    try:
        return sorted(p.name for p in base.iterdir() if p.is_dir() and is_campaign_key(p.name))
    except OSError as exc:
        raise HistoryError(503, "history_unreachable") from exc


def _summaries(folder: Path) -> list[dict]:
    if not folder.is_dir():
        return []
    out = []
    for path in folder.glob("*.json"):
        if not _STAMP.match(path.stem) or not (folder / f"{path.stem}.state.gz").exists():
            continue
        try:
            summary = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue  # a summary being written or cut short
        if isinstance(summary, dict):
            out.append({**summary, "id": path.stem})
    return out


def list_copies(key: str, now: float) -> list[dict]:
    """The copies of a campaign, newest first, each with its `copy` id and its `tier` (`before-restore` apart)."""
    folder = campaign_dir(key)
    rows = []
    try:
        for kind in (COPIES, BEFORE_RESTORE):
            for summary in _summaries(folder / kind):
                tier = BEFORE_RESTORE if kind == BEFORE_RESTORE else tier_of(parse_stamp(summary["id"]), now)
                row = {k: v for k, v in summary.items() if k not in LIST_HIDDEN_KEYS}
                rows.append({**row, "copy": f"{kind}/{summary['id']}", "tier": tier})
    except OSError as exc:
        raise HistoryError(503, "history_unreachable") from exc
    return sorted(rows, key=lambda r: r["id"], reverse=True)


def _copy_files(key: str, copy: str) -> tuple[Path, Path]:
    parts = copy.split("/")
    if len(parts) != 2 or parts[0] not in (COPIES, BEFORE_RESTORE) or not _STAMP.match(parts[1]):
        raise HistoryError(404, "unknown_copy")
    folder = campaign_dir(key) / parts[0]
    return folder / f"{parts[1]}.json", folder / f"{parts[1]}.sitac.json.gz"


def copy_exists(key: str, copy: str) -> bool:
    try:
        summary, sitac = _copy_files(key, copy)
    except HistoryError:
        return False
    return summary.is_file() and sitac.is_file()


def read_copy(key: str, copy: str) -> dict:
    """A copy's summary and its whole `sitac` block. Raises HistoryError 404 `unknown_copy`."""
    summary_path, sitac_path = _copy_files(key, copy)
    try:
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        sitac = json.loads(gzip.decompress(sitac_path.read_bytes()))
    except FileNotFoundError as exc:
        raise HistoryError(404, "unknown_copy") from exc
    except (OSError, ValueError) as exc:
        raise HistoryError(503, "history_unreachable") from exc
    if not isinstance(summary, dict) or not isinstance(sitac, dict):
        raise HistoryError(503, "history_unreachable")
    return {"copy": copy, "summary": summary, "sitac": sitac}


def read_restores(key: str) -> list[dict]:
    """The restore log of a campaign, newest first; a line cut short is skipped."""
    path = campaign_dir(key) / RESTORE_LOG
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return []
    except OSError as exc:
        raise HistoryError(503, "history_unreachable") from exc
    out = []
    for line in text.splitlines():
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if isinstance(entry, dict):
            out.append(entry)
    return list(reversed(out))

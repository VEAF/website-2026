"""A recorder on a fake bot and a fake clock, for the tests of the SITAC's recording (FEAT-SITAC-FLIGHT-RECORDING 02)."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.dcs import Server
from app.services import sitac_store
from app.services.sitac_recorder import Recorder

#: Monday 2026-12-21, 20:00 Paris (19:00 UTC)
MONDAY_20H = datetime(2026, 12, 21, 19, 0, tzinfo=UTC).timestamp()
BOT_NAME = "VEAF Privé 1"
KEY = f"server:{BOT_NAME}"


class FakeBot:
    """The bot as the recorder reads it: players on the server, their slots, the live tables of each view."""

    def __init__(self):
        self.players: list[dict] = []
        self.slots: dict[str, str] = {}
        self.leases = 0
        self.reads = 0
        self.down = False
        # campaign key -> bot server name, as /campaign/list gives it; None while the bot does not answer
        self.campaigns: dict[str, str] | None = {}
        # the mission the server flies now
        self.mission = {"name": "Training", "theatre": "Caucasus"}

    async def read_live(self, key: str, view: str, side: str | None) -> dict:
        self.reads += 1
        data = {
            "key": key,
            "side": side or "blue",
            "lease_seconds_left": 50,
            "players": [{"name": p["nick"], "lat": 42.0, "lon": 41.0} for p in self.players],
            "aircraft": [],
            "weapons": [],
            "units": [{"name": "SAM", "kind": "ground"}],
            "view": view,
        }
        if (view, side) == ("advanced", "blue"):
            data["slots"] = dict(self.slots)
        return data

    async def open_lease(self, key: str) -> None:
        self.leases += 1

    async def read_server(self, bot_name: str) -> dict | None:
        if self.down:
            return None
        return {"name": bot_name, "players": self.players, "mission": dict(self.mission)}

    async def read_campaigns(self) -> dict[str, str] | None:
        return None if self.campaigns is None else dict(self.campaigns)

    def join(self, nick: str, ucid: str, side: str = "blue") -> None:
        self.players.append({"nick": nick})
        self.slots[ucid] = side

    def leave_all(self) -> None:
        self.players.clear()
        self.slots.clear()


class Clock:
    def __init__(self, now: float = MONDAY_20H):
        self.now = now

    def __call__(self) -> float:
        return self.now


class DatabaseDown(Exception):
    """The commit a test makes fail."""


class FailingSession:
    """The tests' session, whose commit fails and leaves nothing behind, as a rollback does."""

    def __init__(self, db: AsyncSession):
        self._db = db

    def __getattr__(self, name: str):
        return getattr(self._db, name)

    async def commit(self) -> None:
        with self._db.no_autoflush:
            for row in list(self._db.new):
                self._db.expunge(row)
            for row in list(self._db.dirty):
                await self._db.refresh(row)
        raise DatabaseDown


class Harness:
    def __init__(self, db: AsyncSession, root: Path, clock: Clock | None = None, bot: FakeBot | None = None):
        self.db = db
        self.root = root
        self.clock = clock or Clock()
        self.bot = bot or FakeBot()
        self.radio: list[int] = []
        # how many of the next sessions fail at their commit
        self.failing_sessions = 0
        self.recorder = self.make_recorder()

    @asynccontextmanager
    async def session(self):
        if self.failing_sessions:
            self.failing_sessions -= 1
            yield FailingSession(self.db)
        else:
            yield self.db

    def make_recorder(self) -> Recorder:
        async def copy_radio(recording_id: int) -> None:
            self.radio.append(recording_id)

        recorder = Recorder(
            self.root,
            self.session,
            clock=self.clock,
            read_live=self.bot.read_live,
            open_lease=self.bot.open_lease,
            read_server=self.bot.read_server,
            read_campaigns=self.bot.read_campaigns,
            copy_radio=copy_radio,
        )
        recorder.guard.free_bytes = lambda: 10**12
        return recorder

    async def run(self, seconds: float, step: float | None = None) -> None:
        """Tick the recorder for *seconds* of the fake clock."""
        step = step or self.recorder.fast_seconds
        end = self.clock.now + seconds
        while self.clock.now < end:
            await self.recorder.tick()
            self.clock.now += step

    def lines(self, folder: Path) -> list[dict]:
        """The lines of a folder, what the writers keep in memory written first."""
        for state in self.recorder.servers.values():
            for writer in [state.buffer, *(run.writer for run in state.runs())]:
                if writer is not None:
                    writer.flush()
        return sitac_store.read_lines(folder)


async def recorded_server(db: AsyncSession, **fields) -> Server:
    server = Server(
        name=fields.pop("name", "Privé 1"),
        code=fields.pop("code", "prive1"),
        dcsbot_name=fields.pop("dcsbot_name", BOT_NAME),
        sitac_recording=fields.pop("sitac_recording", True),
        **fields,
    )
    db.add(server)
    await db.commit()
    return server

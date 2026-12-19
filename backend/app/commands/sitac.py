"""The SITAC's recordings from the command line: a made-up recording to try the player (VMCT
FEAT-SITAC-FLIGHT-RECORDING 03) on a machine without a server."""

import asyncio
import json
import time
from datetime import UTC, datetime
from pathlib import Path

import typer
from rich import print as rprint
from sqlalchemy import select

from app.config import settings

sitac_app = typer.Typer(help="SITAC recordings", no_args_is_help=True)


@sitac_app.command("demo")
def demo(
    server_code: str = typer.Option(..., help="The code of a server the site records (Serveurs admin page)"),
    minutes: float = typer.Option(20, help="Minutes of flight"),
    hours_ago: float = typer.Option(1.0, help="When it ends, in hours before now"),
    ucid: list[str] = typer.Option([], help="A DCS player's UCID who flew in it (D10), more than once allowed"),
    buffer: bool = typer.Option(False, "--buffer", help="Write the server's rolling buffer instead, ending now"),
) -> None:
    """Write a made-up recording (three views, a pause, the controller's objects, a radio of beeps through ffmpeg)."""
    if not settings.SITAC_RECORDINGS_DIR:
        rprint("[bold red]SITAC_RECORDINGS_DIR is not set[/bold red]")
        raise typer.Exit(1)
    asyncio.run(_demo(server_code, minutes, hours_ago, list(ucid), buffer))


async def _demo(server_code: str, minutes: float, hours_ago: float, ucids: list[str], buffer: bool) -> None:
    from app.database import AsyncSessionLocal
    from app.models.dcs import Server
    from app.models.sitac_recording import SitacRecording
    from app.services import sitac_demo, sitac_radio, sitac_store

    root = Path(settings.SITAC_RECORDINGS_DIR)
    async with AsyncSessionLocal() as db:
        server = (await db.execute(select(Server).where(Server.code == server_code))).scalar_one_or_none()
        if server is None:
            rprint(f"[bold red]No server {server_code}[/bold red]")
            raise typer.Exit(1)
        span = minutes * 60 + 5 * 60
        if buffer:
            folder = root / "buffer" / str(server.id)
            start = time.time() - span
            written = sitac_demo.write(folder, start, minutes=minutes)
            rprint(f"[green]Buffer of {server.name} written in {folder}[/green]")
            rprint(
                f"Its radio comes from the SRS gateway: {len(written.transmissions)} transmissions made up, not sent"
            )
            return
        name = sitac_store.new_recording_id()
        folder = root / "recordings" / name
        start = time.time() - hours_ago * 3600 - span
        written = sitac_demo.write(folder, start, minutes=minutes)
        tracks = []
        for side, _label, coalitions in sitac_radio.SIDES:
            heard = [t for t in written.transmissions if t["coalition"] in coalitions]
            file = f"{sitac_store.RADIO}/{side}-00.ogg"
            if heard and sitac_demo.mix(folder / file, written.first, written.last, heard):
                tracks.append(
                    {
                        "side": side,
                        "file": file,
                        "since": sitac_store.iso(written.first),
                        "until": sitac_store.iso(written.last),
                    }
                )
        if tracks:
            index = [{k: t.get(k) for k in sitac_radio.TRANSMISSION_FIELDS} for t in written.transmissions]
            (folder / sitac_radio.TRANSMISSIONS).write_text(json.dumps(index), encoding="utf-8")
        sitac_store.write_manifest(
            folder,
            {
                "id": name,
                "status": "saved",
                "server": {"name": server.name, "dcsbot_name": server.dcsbot_name},
                "mission": sitac_demo.MISSION,
                "origin": "recorder",
                "by": "demo",
                "started_at": sitac_store.iso(written.first),
                "ended_at": sitac_store.iso(written.last),
                "stop_reason": "hand",
                "views": list(sitac_store.VIEWS),
                "cadence": {"fast_s": 2.0, "slow_s": 10.0},
                "chunk_s": 300,
                "stats": None,
                "radio": tracks,
            },
        )
        row = SitacRecording(
            folder=name,
            server_id=server.id,
            server_name=server.name,
            origin="recorder",
            status="saved",
            format_version=sitac_store.FORMAT_VERSION,
            mission=sitac_demo.MISSION["name"],
            theatre=sitac_demo.MISSION["theatre"],
            started_at=datetime.fromtimestamp(written.first, UTC),
            ended_at=datetime.fromtimestamp(written.last, UTC),
            user_nickname="demo",
            stop_reason="hand",
            ucids=sorted({*written.ucids, *ucids}),
            stats={},
            size_bytes=sitac_store.folder_size(folder),
            radio_status="saved" if tracks else "none",
            radio_note=None if tracks else "ffmpeg n'est pas installé : pas de radio de démonstration.",
        )
        db.add(row)
        await db.commit()
        rprint(f"[green]Recording {row.id} written in {folder}[/green] (radio: {row.radio_status})")

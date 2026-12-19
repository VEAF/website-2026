"""The retention of the SITAC's saved recordings (VMCT FEAT-SITAC-FLIGHT-RECORDING D15): a recording saved more than
SITAC_RECORDING_RETENTION_DAYS ago goes, folder and row, unless the recordings admin keeps it. The buffer prunes
itself (`sitac_recorder`).

The days count from the later of the recording's end and the day the site got it (`created_at`): an imported
recording (ticket 04) of an evening two months old is kept 30 days from its import, not purged at the next run."""

import asyncio
import logging
import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.sitac_recording import SitacRecording

logger = logging.getLogger(__name__)


async def purge_expired(db: AsyncSession, root: Path, now: datetime | None = None) -> int:
    """Delete the saved recordings past the retention; returns how many."""
    now = now or datetime.now(UTC)
    horizon = now - timedelta(days=settings.SITAC_RECORDING_RETENTION_DAYS)
    rows = (
        (
            await db.execute(
                select(SitacRecording).where(
                    SitacRecording.status == "saved",
                    SitacRecording.keep.is_(False),
                    SitacRecording.ended_at < horizon,
                    SitacRecording.created_at < horizon,
                )
            )
        )
        .scalars()
        .all()
    )
    for row in rows:
        folder = root / "recordings" / row.folder
        await asyncio.to_thread(shutil.rmtree, folder, True)
        await db.delete(row)
        logger.info("SITAC recording %s of %s deleted: past the retention", row.id, row.server_name)
    if rows:
        await db.commit()
    return len(rows)


async def purge_sitac_recordings_job() -> None:
    if not settings.SITAC_RECORDINGS_DIR:
        return
    from app.database import AsyncSessionLocal

    from app.services.sitac_archive import purge_stale_imports

    root = Path(settings.SITAC_RECORDINGS_DIR)
    try:
        await asyncio.to_thread(purge_stale_imports, root)
        async with AsyncSessionLocal() as db:
            await purge_expired(db, root)
    except Exception:
        logger.exception("SITAC recording: the purge failed")

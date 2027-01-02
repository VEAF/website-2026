"""The SITAC's recordings managed (VMCT FEAT-SITAC-FLIGHT-RECORDING 04): export, import (D18), delete, keep (D15), and
who may do it (ROLE_SITAC_RECORDINGS_ADMIN, D8)."""

import gzip
import io
import json
import os
import time
import zipfile
from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select

from app.config import settings
from app.models.sitac_recording import SitacRecording, SitacRecordingLog
from app.services import sitac_archive, sitac_recorder, sitac_store
from app.tasks.sitac_recording import purge_expired
from tests.factories import AdminFactory
from tests.integration.api.test_sitac_replay import START, _auth, _json, _recording, _user
from tests.sitac_harness import Harness, recorded_server

ADMIN_ROLE = "ROLE_USER,ROLE_SITAC_RECORDINGS_ADMIN"


@pytest.fixture
async def server(db_session):
    return await recorded_server(db_session)


@pytest.fixture
async def harness(db_session, tmp_path, server):
    harness = Harness(db_session, tmp_path / "sitac")
    sitac_recorder.set_recorder(harness.recorder)
    yield harness
    sitac_recorder.set_recorder(None)


async def _export(client: AsyncClient, user, recording_id: int) -> bytes:
    link = await client.post(f"/api/sitac-replay/recordings/{recording_id}/export-link", headers=_auth(user))
    assert link.status_code == 200, link.text
    resp = await client.get(link.json()["url"])
    assert resp.status_code == 200, resp.text
    assert resp.headers["content-type"] == "application/zip"
    assert resp.headers["content-disposition"].startswith('attachment; filename="sitac-')
    assert resp.headers["content-disposition"].isascii()
    return resp.content


async def _import(client: AsyncClient, user, body: bytes):
    return await client.post(
        "/api/sitac-replay/recordings/import",
        content=body,
        headers={**_auth(user), "Content-Type": "application/zip"},
    )


def _rezip(original: bytes, change) -> bytes:
    """The zip *original* with its entries passed through *change(name, data) -> list of (name, data)*."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(original)) as source, zipfile.ZipFile(out, "w") as target:
        for info in source.infolist():
            for name, data in change(info.filename, source.read(info)):
                target.writestr(name, data)
    return out.getvalue()


async def _count(db) -> int:
    return (await db.execute(select(func.count()).select_from(SitacRecording))).scalar_one()


def _imports_left(harness) -> list:
    folder = harness.recorder.root / sitac_archive.IMPORTS
    return list(folder.iterdir()) if folder.is_dir() else []


# --- export then import ------------------------------------------------------------------------------------------------


async def test_an_export_then_an_import_gives_the_same_replay(client: AsyncClient, harness, server, db_session):
    # GIVEN a recording with its radio, flown by Zip, and the recordings admin
    admin = await _user(db_session, ADMIN_ROLE)
    original = await _recording(db_session, harness, server, ["demo-ucid-zip"], radio=True)

    # WHEN he exports it, then imports the file
    body = await _export(client, admin, original.id)
    resp = await _import(client, admin, body)

    # THEN it is a new recording, which plays as the first one, view by view, with the same radio
    assert resp.status_code == 201, resp.text
    imported_id = resp.json()["id"]
    assert imported_id != original.id
    for view in sitac_store.VIEWS:
        for since in (START + 30, START + 400, START + 900):
            query = f"/window?view={view}&since={since}&until={since + 120}"
            a = await client.get(f"/api/sitac-replay/recordings/{original.id}{query}", headers=_auth(admin))
            b = await client.get(f"/api/sitac-replay/recordings/{imported_id}{query}", headers=_auth(admin))
            assert _json(a) == _json(b)
    info_a = (await client.get(f"/api/sitac-replay/recordings/{original.id}", headers=_auth(admin))).json()
    info_b = (await client.get(f"/api/sitac-replay/recordings/{imported_id}", headers=_auth(admin))).json()
    for key in ("since", "until", "segments", "views", "radio", "mission", "theatre", "key"):
        assert info_a[key] == info_b[key], key
    radio_a = (await client.get(f"/api/sitac-replay/recordings/{original.id}/radio", headers=_auth(admin))).json()
    radio_b = (await client.get(f"/api/sitac-replay/recordings/{imported_id}/radio", headers=_auth(admin))).json()
    assert radio_a["transmissions"] == radio_b["transmissions"]
    assert [t["side"] for t in radio_b["tracks"]] == ["blue"]
    track = await client.get(radio_b["tracks"][0]["url"])
    assert track.status_code == 200 and track.content.startswith(b"OggS")

    # AND the reading rule still holds on it (D10): the players are read from the file, Zip sees it
    row = await db_session.get(SitacRecording, imported_id)
    await db_session.refresh(row)
    assert row.origin == "import" and row.user_nickname == admin.nickname and row.server_id == server.id
    assert row.ucids == ["demo-ucid-fullgas", "demo-ucid-ivan", "demo-ucid-zip"]
    zip_ = await _user(db_session, ucid="demo-ucid-zip")
    listed = (await client.get("/api/sitac-replay", headers=_auth(zip_))).json()
    assert imported_id in [item["id"] for item in listed["items"]]
    assert _imports_left(harness) == []


async def test_the_export_is_the_folder_as_it_is(client: AsyncClient, harness, server, db_session):
    # GIVEN a recording
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [], radio=True)
    folder = harness.recorder.recording_folder(row.folder)

    # WHEN it is exported
    body = await _export(client, admin, row.id)

    # THEN the zip holds its files byte for byte, the manifest first, the compressed ones stored as they are
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        infos = archive.infolist()
        assert infos[0].filename == "manifest.json"
        names = {info.filename for info in infos}
        on_disk = {p.relative_to(folder).as_posix() for p in folder.rglob("*") if p.is_file()}
        assert names == on_disk
        for info in infos:
            assert archive.read(info) == (folder / info.filename).read_bytes()
            if info.filename.endswith((".gz", ".ogg")):
                assert info.compress_type == zipfile.ZIP_STORED


# --- what an import refuses ------------------------------------------------------------------------------------------


async def test_a_corrupted_file_is_refused_and_nothing_is_stored(client: AsyncClient, harness, server, db_session):
    # GIVEN an exported recording
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [])
    body = await _export(client, admin, row.id)
    before = await _count(db_session)

    def damaged_chunk(name, data):
        if name.startswith("chunks/"):
            data = data[:20] + bytes(b ^ 0x5A for b in data[20:60]) + data[60:]
        return [(name, data)]

    # a byte changed inside a stored entry (its CRC fails), the file cut in half, garbage, a chunk that is not gzip,
    # a manifest that is not JSON
    flipped = bytearray(body)
    flipped[len(body) // 3] ^= 0xFF
    cases = {
        "import_corrupted": [bytes(flipped), _rezip(body, damaged_chunk)],
        "import_not_a_zip": [body[: len(body) // 2], b"not a zip at all"],
    }
    cases["import_corrupted"].append(
        _rezip(body, lambda n, d: [(n, b"{not json" if n == "manifest.json" else d)]),
    )
    for reason, files in cases.items():
        for data in files:
            # WHEN it is imported
            resp = await _import(client, admin, data)

            # THEN it is refused, with a message, and nothing is stored
            assert resp.status_code == 422, resp.text
            assert resp.json()["detail"]["reason"] == reason
            assert resp.json()["detail"]["message"]
    assert await _count(db_session) == before
    assert _imports_left(harness) == []


async def test_a_file_too_large_is_refused(client: AsyncClient, harness, server, db_session, monkeypatch):
    # GIVEN an export and an import limit of 1 MB
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [])
    body = await _export(client, admin, row.id)
    monkeypatch.setattr(settings, "SITAC_RECORDING_IMPORT_MAX_MB", 1)
    before = await _count(db_session)

    # WHEN a file over the limit is sent, said by its length or found while reading it
    padded = _rezip(
        body, lambda n, d: [(n, d)] + ([("radio/big.ogg", bytes(2 * 1024 * 1024))] if n == "manifest.json" else [])
    )
    said = await _import(client, admin, padded)

    async def body_without_length():
        yield padded

    streamed = await client.post(
        "/api/sitac-replay/recordings/import",
        content=body_without_length(),
        headers={**_auth(admin), "Content-Type": "application/zip"},
    )

    # THEN both are refused as too large, and nothing is stored
    for resp in (said, streamed):
        assert resp.status_code == 413, resp.text
        assert resp.json()["detail"]["reason"] == "import_too_large"
    assert await _count(db_session) == before
    assert _imports_left(harness) == []


async def test_a_file_that_unpacks_too_large_is_refused(client: AsyncClient, harness, server, db_session, monkeypatch):
    # GIVEN a small zip that unpacks to 3 MB, and a limit of 1 MB (2 MB unpacked)
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [])
    body = await _export(client, admin, row.id)
    monkeypatch.setattr(settings, "SITAC_RECORDING_IMPORT_MAX_MB", 1)
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(body)) as source, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for info in source.infolist():
            target.writestr(info.filename, source.read(info))
        target.writestr("radio/zeros.ogg", bytes(3 * 1024 * 1024))
    assert len(out.getvalue()) < 1024 * 1024

    # WHEN it is imported
    resp = await _import(client, admin, out.getvalue())

    # THEN it is refused
    assert resp.status_code == 413 and resp.json()["detail"]["reason"] == "import_too_large"


async def test_a_newer_version_is_refused_with_a_clear_message(client: AsyncClient, harness, server, db_session):
    # GIVEN an export whose manifest says a version this site does not know yet
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [])
    body = await _export(client, admin, row.id)

    def newer(name, data):
        if name == "manifest.json":
            data = json.dumps({**json.loads(data), "version": sitac_store.FORMAT_VERSION + 1}).encode()
        return [(name, data)]

    # WHEN it is imported
    resp = await _import(client, admin, _rezip(body, newer))

    # THEN it is refused, saying why and what to do
    assert resp.status_code == 422
    detail = resp.json()["detail"]
    assert detail["reason"] == "import_newer_version"
    assert detail["version"] == sitac_store.FORMAT_VERSION + 1 and detail["supported"] == sitac_store.FORMAT_VERSION
    assert "plus récent" in detail["message"]


@pytest.mark.parametrize(
    "intruder",
    [
        "../evil.txt",
        "chunks/../../evil.txt",
        "/etc/evil",
        "radio\\..\\evil.ogg",
        "notes.txt",
        "chunks/chunk-1.jsonl.gz",
    ],
)
async def test_a_path_out_of_the_folder_is_refused(client: AsyncClient, harness, server, db_session, intruder):
    # GIVEN an export with one more entry, whose name points out of the folder or is not a recording's
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [])
    body = await _export(client, admin, row.id)
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(body)) as source, zipfile.ZipFile(out, "w") as target:
        for info in source.infolist():
            target.writestr(info.filename, source.read(info))
        target.writestr(zipfile.ZipInfo(intruder), b"boom")

    # WHEN it is imported
    resp = await _import(client, admin, out.getvalue())

    # THEN it is refused, and nothing was written anywhere
    assert resp.status_code == 422
    assert resp.json()["detail"]["reason"] == "import_unexpected_entry"
    assert not list(harness.recorder.root.parent.rglob("evil*"))
    assert _imports_left(harness) == []


@pytest.mark.parametrize(
    "change",
    [{"server": "x"}, {"mission": ["a"]}, {"views": ["blue", 3]}, {"views": []}, {"server": {"name": 12}}],
)
async def test_a_manifest_the_player_could_not_read_is_refused(
    client: AsyncClient, harness, server, db_session, change
):
    # GIVEN an export whose manifest was edited into a shape the player does not read
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [])
    body = await _export(client, admin, row.id)
    edited = _rezip(
        body,
        lambda n, d: [(n, json.dumps({**json.loads(d), **change}).encode() if n == "manifest.json" else d)],
    )

    # WHEN it is imported
    resp = await _import(client, admin, edited)

    # THEN it is refused before anything is stored
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"]["reason"] == "import_bad_manifest"


@pytest.mark.parametrize("bad_t", ["NaN", "Infinity", "1e20", "-5"])
async def test_a_line_with_an_impossible_time_is_refused(client: AsyncClient, harness, server, db_session, bad_t):
    # GIVEN an export with one more chunk whose line has a time no recording can have
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [])
    body = await _export(client, admin, row.id)
    chunk = gzip.compress(f'{{"t":{bad_t},"type":"gap","since":1}}\n'.encode())
    edited = _rezip(
        body, lambda n, d: [(n, d)] + ([("chunks/chunk-9999999999999.jsonl.gz", chunk)] if n == "manifest.json" else [])
    )

    # WHEN it is imported
    resp = await _import(client, admin, edited)

    # THEN it is refused as corrupted, not answered 500
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"]["reason"] == "import_corrupted"


async def test_a_zip_that_is_not_a_recording_is_refused(client: AsyncClient, harness, db_session):
    # GIVEN a zip whose manifest names another format
    admin = await _user(db_session, ADMIN_ROLE)
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as target:
        target.writestr("manifest.json", json.dumps({"format": "something-else", "version": 1}))

    # WHEN it is imported
    resp = await _import(client, admin, out.getvalue())

    # THEN it is refused
    assert resp.status_code == 422 and resp.json()["detail"]["reason"] == "import_not_a_recording"


# --- delete, keep ------------------------------------------------------------------------------------------------------


async def test_the_admin_deletes_a_recording(client: AsyncClient, harness, server, db_session):
    # GIVEN a recording
    admin = await _user(db_session, ADMIN_ROLE)
    row = await _recording(db_session, harness, server, [])
    folder = harness.recorder.recording_folder(row.folder)
    recording_id, nickname = row.id, admin.nickname

    # WHEN the recordings admin deletes it
    resp = await client.delete(f"/api/sitac-replay/recordings/{recording_id}", headers=_auth(admin))

    # THEN its folder and its row are gone, and the log says who did it
    assert resp.status_code == 204
    assert not folder.exists()
    db_session.expire_all()
    assert await db_session.get(SitacRecording, recording_id) is None
    log = (await db_session.execute(select(SitacRecordingLog).where(SitacRecordingLog.action == "delete"))).scalar_one()
    assert log.user_nickname == nickname


async def test_a_recording_being_written_is_neither_deleted_nor_exported(
    client: AsyncClient, harness, server, db_session
):
    # GIVEN a recording still being written, and one whose radio is being copied into its folder
    admin = await _user(db_session, ADMIN_ROLE)
    written = await _recording(db_session, harness, server, [])
    written.status = "recording"
    copying = await _recording(db_session, harness, server, [])
    copying.radio_status = "pending"
    await db_session.commit()

    for row, reason in ((written, "recording_in_progress"), (copying, "radio_pending")):
        # WHEN the admin deletes or exports it
        answers = (
            await client.delete(f"/api/sitac-replay/recordings/{row.id}", headers=_auth(admin)),
            await client.post(f"/api/sitac-replay/recordings/{row.id}/export-link", headers=_auth(admin)),
        )

        # THEN both wait, and the folder stays
        for resp in answers:
            assert resp.status_code == 409 and resp.json()["detail"]["reason"] == reason
        assert harness.recorder.recording_folder(row.folder).exists()


async def test_an_imported_evening_is_kept_30_days_from_its_import(client: AsyncClient, harness, server, db_session):
    # GIVEN an evening flown 60 days ago, exported and imported today
    admin = await _user(db_session, ADMIN_ROLE)
    old = datetime.now(UTC) - timedelta(days=60)
    original = await _recording(db_session, harness, server, [], start=old.timestamp())
    body = await _export(client, admin, original.id)
    imported_id = (await _import(client, admin, body)).json()["id"]

    # WHEN the retention runs now
    await purge_expired(db_session, harness.recorder.root)

    # THEN the imported one stays
    db_session.expire_all()
    assert await db_session.get(SitacRecording, imported_id) is not None

    # AND it goes 31 days after its import
    later = datetime.now(UTC) + timedelta(days=31)
    await purge_expired(db_session, harness.recorder.root, now=later)
    db_session.expire_all()
    assert await db_session.get(SitacRecording, imported_id) is None


async def test_a_kept_recording_outlives_the_retention(client: AsyncClient, harness, server, db_session):
    # GIVEN two recordings older than the retention, one kept by the admin
    admin = await _user(db_session, ADMIN_ROLE)
    kept = await _recording(db_session, harness, server, [])
    gone = await _recording(db_session, harness, server, [])
    resp = await client.patch(f"/api/sitac-replay/recordings/{kept.id}", json={"keep": True}, headers=_auth(admin))
    assert resp.status_code == 204
    listed = (await client.get("/api/sitac-replay", headers=_auth(admin))).json()
    assert {item["id"]: item["keep"] for item in listed["items"]} == {kept.id: True, gone.id: False}

    # WHEN the retention runs, 31 days after they were saved here
    later = datetime.now(UTC) + timedelta(days=31)
    removed = await purge_expired(db_session, harness.recorder.root, now=later)

    # THEN only the one not kept is gone
    kept_id, gone_id = kept.id, gone.id
    assert removed == 1
    db_session.expire_all()
    assert await db_session.get(SitacRecording, kept_id) is not None
    assert await db_session.get(SitacRecording, gone_id) is None


# --- who may ---------------------------------------------------------------------------------------------------------


async def test_only_the_recordings_admin_manages_them(client: AsyncClient, harness, server, db_session):
    # GIVEN a recording Zip flew in, Zip with ROLE_REPLAYS_ALL but not the admin role
    zip_ = await _user(db_session, "ROLE_USER,ROLE_REPLAYS_ALL,ROLE_SITAC_RECORDER", ucid="ucid-zip")
    row = await _recording(db_session, harness, server, ["ucid-zip"])
    base = f"/api/sitac-replay/recordings/{row.id}"

    # WHEN he tries each action
    answers = [
        await client.post(f"{base}/export-link", headers=_auth(zip_)),
        await client.delete(base, headers=_auth(zip_)),
        await client.patch(base, json={"keep": True}, headers=_auth(zip_)),
        await _import(client, zip_, b"PK"),
    ]

    # THEN every one is refused, and the list offers him none
    for resp in answers:
        assert resp.status_code == 403, resp.text
        assert resp.json()["detail"]["reason"] == "recordings_admin_role_needed"
    assert (await client.get("/api/sitac-replay", headers=_auth(zip_))).json()["can_manage"] is False
    assert (await client.post(f"{base}/export-link")).status_code == 401


async def test_the_recordings_admin_sees_every_recording(client: AsyncClient, harness, server, db_session):
    # GIVEN recordings nobody linked to him flew in, and the recordings admin without ROLE_REPLAYS_ALL nor a player
    admin = await _user(db_session, ADMIN_ROLE)
    rows = [await _recording(db_session, harness, server, ["ucid-other"]) for _ in range(2)]

    # WHEN he lists them
    body = (await client.get("/api/sitac-replay", headers=_auth(admin))).json()

    # THEN he sees them all, with the actions
    assert sorted(item["id"] for item in body["items"]) == sorted(r.id for r in rows)
    assert body["see_all"] is True and body["can_manage"] is True
    assert (await client.get(f"/api/sitac-replay/recordings/{rows[0].id}", headers=_auth(admin))).status_code == 200


async def test_an_export_link_is_for_one_recording_and_its_admin(client: AsyncClient, harness, server, db_session):
    # GIVEN a link for one recording
    admin = await _user(db_session, ADMIN_ROLE, factory=AdminFactory)
    first = await _recording(db_session, harness, server, [])
    second = await _recording(db_session, harness, server, [])
    url = (await client.post(f"/api/sitac-replay/recordings/{first.id}/export-link", headers=_auth(admin))).json()[
        "url"
    ]
    token = url.split("token=")[1]

    # WHEN it is used for another recording, forged, then followed once the session is revoked, then once the role is gone
    other = await client.get(f"/api/sitac-replay/recordings/{second.id}/export?token={token}")
    forged = await client.get(f"/api/sitac-replay/recordings/{first.id}/export?token=garbage")
    admin.revoke_sessions()
    await db_session.commit()
    revoked = await client.get(url)
    admin.token_version -= 1
    admin.roles = "ROLE_USER"
    await db_session.commit()
    gone = await client.get(url)

    # THEN none downloads anything
    assert other.status_code == 401 and forged.status_code == 401 and gone.status_code == 403
    assert revoked.status_code == 401


async def test_stale_imports_are_cleaned(harness):
    # GIVEN an import a restart left behind, and one just started
    root = harness.recorder.root
    old = root / sitac_archive.IMPORTS / "old"
    new = root / sitac_archive.IMPORTS / "new"
    old.mkdir(parents=True)
    new.mkdir()
    past = time.time() - 2 * sitac_archive.IMPORT_STALE_SECONDS
    os.utime(old, (past, past))

    # WHEN the retention's job runs
    removed = sitac_archive.purge_stale_imports(root)

    # THEN only the old one goes
    assert removed == 1 and not old.exists() and new.exists()

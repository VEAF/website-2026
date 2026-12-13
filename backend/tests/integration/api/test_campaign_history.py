"""Campaign save history: the copies the bot keeps on the Storage Box, read here from a read-only folder, and the
restore, asked of the bot. Only a game master or a campaign admin sees them; only an admin restores with players."""

import gzip
import json
import time
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.config import settings
from app.services import dcsbot as dcsbot_service
from tests.factories import UserFactory

KEY = "foothold2_server@Bouclier de l_Oronte"
SITAC = {
    "campaign": "Bouclier",
    "theatre": "Syria",
    "zones": [{"name": "Minakh", "owner": "blue", "lat": 36.5, "lon": 37}],
}


def stamp(ts: float) -> str:
    return datetime.fromtimestamp(int(ts), tz=UTC).strftime("%Y%m%dT%H%M%SZ")


def write_copy(root: Path, kind: str, ts: float, *, mission_time: float = 3600.0) -> str:
    folder = root / KEY / kind
    folder.mkdir(parents=True, exist_ok=True)
    copy_id = stamp(ts)
    (folder / f"{copy_id}.state.gz").write_bytes(gzip.compress(b"return {}"))
    (folder / f"{copy_id}.sitac.json.gz").write_bytes(gzip.compress(json.dumps(SITAC).encode()))
    summary = {
        "id": copy_id,
        "kind": "copy" if kind == "copies" else "before-restore",
        "saved_at": datetime.fromtimestamp(int(ts), tz=UTC).isoformat().replace("+00:00", "Z"),
        "mission_time": mission_time,
        "campaign": "Bouclier",
        "zones": {"blue": 1},
        "zone_owners": {"Minakh": "blue"},
        "sides": {"blue": {"credits": 100}},
        "units": {"blue": 3},
        "since_previous": None,
    }
    (folder / f"{copy_id}.json").write_text(json.dumps(summary))
    return copy_id


@pytest.fixture
def saves(tmp_path):
    root = tmp_path / "campaign-saves"
    root.mkdir()
    original = settings.CAMPAIGN_SAVES_DIR
    settings.CAMPAIGN_SAVES_DIR = str(root)
    yield root
    settings.CAMPAIGN_SAVES_DIR = original


class Bot:
    def __init__(self):
        self.requests: list[tuple[str, str, dict]] = []
        self.answer: tuple[int, dict] = (202, {"key": KEY, "status": "scheduled", "delay": 0})

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append((request.method, request.url.path, dict(request.url.params)))
        return httpx.Response(self.answer[0], json=self.answer[1])


@pytest.fixture
def bot():
    fake = Bot()
    with patch.object(
        dcsbot_service, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(fake.handler))
    ):
        yield fake


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _user(db: AsyncSession, roles: str, nickname: str = "Zip"):
    user = UserFactory.build(roles=roles, nickname=nickname)
    db.add(user)
    await db.commit()
    return user


GM = "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER"
ADMIN = "ROLE_USER,ROLE_CAMPAIGN_ADMIN"


# --------------------------------------------------------------------------------- access


@pytest.mark.parametrize("roles", [None, "ROLE_USER", "ROLE_USER,ROLE_CAMPAIGN_ADVANCED"])
async def test_only_a_game_master_or_an_admin_sees_the_history(client, db_session, saves, roles):
    # GIVEN
    write_copy(saves, "copies", time.time())
    headers = _auth(await _user(db_session, roles)) if roles else {}

    # WHEN
    resp = await client.get(f"/api/campaign-history/{KEY}/copies", headers=headers)

    # THEN
    assert resp.status_code in (401, 403)


async def test_no_folder_configured_is_503(client, db_session):
    # GIVEN
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.get(f"/api/campaign-history/{KEY}/copies", headers=_auth(user))

    # THEN
    assert resp.status_code == 503
    assert resp.json()["detail"]["reason"] == "history_disabled"


async def test_a_key_that_is_not_one_is_404(client, db_session, saves):
    # GIVEN
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.get("/api/campaign-history/..%2F..%2Fetc/copies", headers=_auth(user))

    # THEN
    assert resp.status_code == 404


# --------------------------------------------------------------------------------- reading


async def test_the_campaigns_with_a_history(client, db_session, saves):
    # GIVEN
    write_copy(saves, "copies", time.time())
    (saves / "not a key").mkdir()
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.get("/api/campaign-history", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    assert resp.json() == {"campaigns": [KEY]}


async def test_the_copies_by_tier_newest_first_with_the_before_restore_ones(client, db_session, saves):
    # GIVEN
    now = time.time()
    recent = write_copy(saves, "copies", now - 60)
    hourly = write_copy(saves, "copies", now - 3 * 3600)
    daily = write_copy(saves, "copies", now - 3 * 86400)
    before = write_copy(saves, "before-restore", now - 120)
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.get(f"/api/campaign-history/{KEY}/copies", headers=_auth(user))

    # THEN
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 4
    rows = [(row["copy"], row["tier"]) for row in body["items"]]
    assert rows == [
        (f"copies/{recent}", "hour"),
        (f"before-restore/{before}", "before-restore"),
        (f"copies/{hourly}", "hourly"),
        (f"copies/{daily}", "daily"),
    ]
    first = body["items"][0]
    assert first["mission_time"] == 3600.0 and first["zones"] == {"blue": 1}
    # the heavy per-zone table stays in the detail
    assert "zone_owners" not in first


async def test_the_copies_are_paginated(client, db_session, saves):
    # GIVEN
    now = time.time()
    for i in range(5):
        write_copy(saves, "copies", now - i * 400)
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.get(f"/api/campaign-history/{KEY}/copies?skip=2&limit=2", headers=_auth(user))

    # THEN
    body = resp.json()
    assert body["total"] == 5 and len(body["items"]) == 2
    assert body["items"][0]["id"] == stamp(now - 2 * 400)


async def test_the_detail_of_a_copy_carries_its_sitac_block(client, db_session, saves):
    # GIVEN
    copy_id = write_copy(saves, "copies", time.time())
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.get(
        f"/api/campaign-history/{KEY}/copy", params={"copy": f"copies/{copy_id}"}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 200
    body = resp.json()
    assert body["sitac"] == SITAC
    assert body["summary"]["zone_owners"] == {"Minakh": "blue"}


@pytest.mark.parametrize("copy", ["copies/20000101T000000Z", "copies/../../x", "elsewhere/20000101T000000Z"])
async def test_an_unknown_copy_is_404(client, db_session, saves, copy):
    # GIVEN
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.get(f"/api/campaign-history/{KEY}/copy", params={"copy": copy}, headers=_auth(user))

    # THEN
    assert resp.status_code == 404


async def test_the_restore_log_newest_first(client, db_session, saves):
    # GIVEN
    (saves / KEY).mkdir(parents=True)
    lines = [
        {"at": "2026-12-13T10:00:00Z", "by": "Zip", "role": "admin", "copy": "copies/x", "status": "scheduled"},
        {"at": "2026-12-13T10:02:00Z", "by": "Zip", "role": "admin", "copy": "copies/x", "status": "done"},
    ]
    (saves / KEY / "restores.jsonl").write_text("\n".join(json.dumps(line) for line in lines) + "\n{cut")
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.get(f"/api/campaign-history/{KEY}/restores", headers=_auth(user))

    # THEN
    body = resp.json()
    assert body["total"] == 2
    assert [e["status"] for e in body["items"]] == ["done", "scheduled"]


# --------------------------------------------------------------------------------- restore


async def test_a_game_master_restores_as_game_master_without_warning(client, db_session, saves, bot):
    # GIVEN
    copy_id = write_copy(saves, "copies", time.time())
    user = await _user(db_session, GM, nickname="Gamemaster")

    # WHEN
    resp = await client.post(
        f"/api/campaign-history/{KEY}/restore",
        json={"copy": f"copies/{copy_id}", "warn": True, "delay": 60},
        headers=_auth(user),
    )

    # THEN
    assert resp.status_code == 202
    method, path, params = bot.requests[-1]
    assert (method, path) == ("POST", "/serverapi/campaign/history/restore")
    # a game master cannot warn: that is the admin's option, so the site never asks for it
    assert params == {
        "key": KEY,
        "copy": f"copies/{copy_id}",
        "role": "game_master",
        "by": "Gamemaster",
        "warn": "false",
        "delay": "0",
    }


@pytest.mark.parametrize("roles", [ADMIN, "ROLE_USER,ROLE_ADMIN"])
async def test_an_admin_restores_as_admin_with_the_warning(client, db_session, saves, bot, roles):
    # GIVEN
    copy_id = write_copy(saves, "copies", time.time())
    user = await _user(db_session, roles)

    # WHEN
    resp = await client.post(
        f"/api/campaign-history/{KEY}/restore",
        json={"copy": f"copies/{copy_id}", "warn": True, "delay": 90},
        headers=_auth(user),
    )

    # THEN
    assert resp.status_code == 202
    params = bot.requests[-1][2]
    assert params["role"] == "admin" and params["warn"] == "true" and params["delay"] == "90"


async def test_the_bot_refusal_is_passed_on(client, db_session, saves, bot):
    # GIVEN
    copy_id = write_copy(saves, "copies", time.time())
    bot.answer = (409, {"reason": "players_connected", "detail": "2 player(s) connected"})
    user = await _user(db_session, GM)

    # WHEN
    resp = await client.post(
        f"/api/campaign-history/{KEY}/restore", json={"copy": f"copies/{copy_id}"}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 409
    assert resp.json()["detail"]["reason"] == "players_connected"


async def test_a_visitor_cannot_restore(client, db_session, saves, bot):
    # GIVEN
    copy_id = write_copy(saves, "copies", time.time())
    user = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_ADVANCED")

    # WHEN
    resp = await client.post(
        f"/api/campaign-history/{KEY}/restore", json={"copy": f"copies/{copy_id}"}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 403
    assert bot.requests == []

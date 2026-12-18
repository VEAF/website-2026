"""Campaign map, part C (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER): the VEAF flights list, the campaign zones and the
contact cards with their private notes, and who may read or write each."""

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.jwt import create_access_token
from app.models.campaign_control import CampaignContactCard, VeafFlight
from app.models.user import User
from tests.factories import AdminFactory, UserFactory

KEY = "foothold2_server@Bouclier de l_Oronte"
STARTED = 1765648800
CONTROLLER = "ROLE_USER,ROLE_CAMPAIGN_CONTROLLER"
GAMEMASTER = "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER"
ADVANCED = "ROLE_USER,ROLE_CAMPAIGN_ADVANCED"
CIRCLE = {"key": KEY, "name": "CAP Nord", "shape": "circle", "geometry": {"center": [36.5, 37.1], "radius_m": 20000}}
POLYGON = {
    "key": KEY,
    "name": "Kill box",
    "shape": "polygon",
    "geometry": {"points": [[36, 37], [36.2, 37], [36.1, 37.3]]},
}


def _auth(user) -> dict:
    return {"Authorization": f"Bearer {create_access_token(user.id, user.get_roles_list())}"}


async def _user(db: AsyncSession, roles: str, factory=UserFactory, status: int = User.STATUS_GUEST):
    # a guest by default: the roles alone decide, whatever the campaign (VMCT FEAT-CAMPAIGN-SITAC-ACCESS)
    user = factory.build(roles=roles, status=status)
    db.add(user)
    await db.commit()
    return user


def _card(player: str = "Zip", spawned_at: int = 120, **fields) -> dict:
    return {"key": KEY, "started": STARTED, "player_name": player, "spawned_at": spawned_at, **fields}


# ---------------------------------------------------------------------------------------------------------------------
# The VEAF flights list
# ---------------------------------------------------------------------------------------------------------------------


async def test_the_admin_adds_flights_at_the_end_and_reorders_them(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = await _user(db_session, "ROLE_USER,ROLE_ADMIN", AdminFactory)

    # WHEN two flights are added, then the order reversed
    archer = await client.post(
        "/api/admin/veaf-flights",
        json={"name": " Archer ", "aircraft_types": ["F-16C_50", "F-16C_50", " "]},
        headers=_auth(admin),
    )
    viper = await client.post("/api/admin/veaf-flights", json={"name": "Viper"}, headers=_auth(admin))
    reordered = await client.put(
        "/api/admin/veaf-flights/order", json={"ids": [viper.json()["id"], archer.json()["id"]]}, headers=_auth(admin)
    )

    # THEN the name is trimmed, the types cleaned, and the public list follows the order
    assert archer.status_code == 201
    assert archer.json()["name"] == "Archer"
    assert archer.json()["aircraft_types"] == ["F-16C_50"]
    assert reordered.status_code == 200
    public = await client.get("/api/campaign-control/flights")
    assert [f["name"] for f in public.json()["items"]] == ["Viper", "Archer"]


async def test_the_admin_renames_and_removes_a_flight(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = await _user(db_session, "ROLE_USER,ROLE_ADMIN", AdminFactory)
    created = await client.post("/api/admin/veaf-flights", json={"name": "Archer"}, headers=_auth(admin))
    flight_id = created.json()["id"]

    # WHEN
    renamed = await client.put(
        f"/api/admin/veaf-flights/{flight_id}",
        json={"name": "Arrow", "aircraft_types": ["A-10C_2"]},
        headers=_auth(admin),
    )
    deleted = await client.delete(f"/api/admin/veaf-flights/{flight_id}", headers=_auth(admin))

    # THEN
    assert renamed.json()["name"] == "Arrow"
    assert renamed.json()["aircraft_types"] == ["A-10C_2"]
    assert deleted.status_code == 204
    assert (await db_session.execute(select(VeafFlight))).scalars().all() == []


async def test_a_flight_name_is_unique(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    admin = await _user(db_session, "ROLE_USER,ROLE_ADMIN", AdminFactory)
    await client.post("/api/admin/veaf-flights", json={"name": "Archer"}, headers=_auth(admin))

    # WHEN
    resp = await client.post("/api/admin/veaf-flights", json={"name": "Archer"}, headers=_auth(admin))

    # THEN
    assert resp.status_code == 409


async def test_an_order_must_name_every_flight_once(client: AsyncClient, db_session: AsyncSession):
    # GIVEN two flights
    admin = await _user(db_session, "ROLE_USER,ROLE_ADMIN", AdminFactory)
    first = await client.post("/api/admin/veaf-flights", json={"name": "Archer"}, headers=_auth(admin))
    await client.post("/api/admin/veaf-flights", json={"name": "Viper"}, headers=_auth(admin))

    # WHEN the order names only one
    resp = await client.put("/api/admin/veaf-flights/order", json={"ids": [first.json()["id"]]}, headers=_auth(admin))

    # THEN
    assert resp.status_code == 422


@pytest.mark.parametrize("roles", [CONTROLLER, GAMEMASTER, "ROLE_USER"])
async def test_only_an_admin_manages_the_flights(client: AsyncClient, db_session: AsyncSession, roles):
    # GIVEN a controller, a game master or a member
    user = await _user(db_session, roles)

    # WHEN
    listed = await client.get("/api/admin/veaf-flights", headers=_auth(user))
    created = await client.post("/api/admin/veaf-flights", json={"name": "Archer"}, headers=_auth(user))

    # THEN
    assert listed.status_code == 403
    assert created.status_code == 403


# ---------------------------------------------------------------------------------------------------------------------
# Zones
# ---------------------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("roles", [CONTROLLER, GAMEMASTER])
async def test_a_controller_draws_moves_renames_and_deletes_a_zone(
    client: AsyncClient, db_session: AsyncSession, roles
):
    # GIVEN
    user = await _user(db_session, roles)

    # WHEN a circle is drawn, then turned into a renamed polygon
    created = await client.post("/api/campaign-control/zones", json=CIRCLE, headers=_auth(user))
    zone_id = created.json()["id"]
    moved = await client.put(
        f"/api/campaign-control/zones/{zone_id}", json={**POLYGON, "name": "CAP Sud"}, headers=_auth(user)
    )

    # THEN
    assert created.status_code == 201
    assert created.json()["geometry"] == {"center": [36.5, 37.1], "radius_m": 20000}
    assert moved.json()["name"] == "CAP Sud"
    assert moved.json()["geometry"] == {"points": [[36, 37], [36.2, 37], [36.1, 37.3]]}

    # WHEN deleted
    deleted = await client.delete(f"/api/campaign-control/zones/{zone_id}", params={"key": KEY}, headers=_auth(user))

    # THEN
    assert deleted.status_code == 204
    listed = await client.get("/api/campaign-control/zones", params={"key": KEY}, headers=_auth(user))
    assert listed.json() == {"zones": []}


async def test_a_zone_stays_with_its_campaign(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a zone on one campaign
    user = await _user(db_session, CONTROLLER)
    created = await client.post("/api/campaign-control/zones", json=CIRCLE, headers=_auth(user))

    # WHEN another campaign's zones are read, or the zone is changed through another campaign's key
    other = await client.get("/api/campaign-control/zones", params={"key": "other"}, headers=_auth(user))
    hijack = await client.put(
        f"/api/campaign-control/zones/{created.json()['id']}", json={**CIRCLE, "key": "other"}, headers=_auth(user)
    )

    # THEN
    assert other.json() == {"zones": []}
    assert hijack.status_code == 404


@pytest.mark.parametrize(
    "geometry",
    [{"center": [36, 37]}, {"radius_m": 1000}, {"points": [[36, 37], [36.1, 37]]}],
    ids=["circle-without-radius", "circle-without-center", "polygon-of-two-points"],
)
async def test_a_zone_without_its_shape_is_refused(client: AsyncClient, db_session: AsyncSession, geometry):
    # GIVEN
    user = await _user(db_session, CONTROLLER)
    shape = "polygon" if "points" in geometry else "circle"

    # WHEN
    resp = await client.post(
        "/api/campaign-control/zones", json={**CIRCLE, "shape": shape, "geometry": geometry}, headers=_auth(user)
    )

    # THEN
    assert resp.status_code == 422


async def test_base_pilots_read_the_zones_and_visitors_do_not(
    client: AsyncClient, db_session: AsyncSession, campaign_privacy
):
    # GIVEN a zone, on a private campaign: a member is a base pilot, a guest is not
    controller = await _user(db_session, CONTROLLER)
    await client.post("/api/campaign-control/zones", json=CIRCLE, headers=_auth(controller))
    advanced = await _user(db_session, "ROLE_USER", status=User.STATUS_MEMBER)
    member = await _user(db_session, "ROLE_USER,ROLE_CAMPAIGN_MAP")

    # WHEN
    by_advanced = await client.get("/api/campaign-control/zones", params={"key": KEY}, headers=_auth(advanced))
    by_member = await client.get("/api/campaign-control/zones", params={"key": KEY}, headers=_auth(member))
    by_anonymous = await client.get("/api/campaign-control/zones", params={"key": KEY})

    # THEN
    assert [z["name"] for z in by_advanced.json()["zones"]] == ["CAP Nord"]
    assert by_member.status_code == 403
    assert by_anonymous.status_code == 403
    assert campaign_privacy.asked == [KEY, KEY, KEY]


async def test_an_advanced_pilot_does_not_draw(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    advanced = await _user(db_session, ADVANCED)

    # WHEN
    resp = await client.post("/api/campaign-control/zones", json=CIRCLE, headers=_auth(advanced))

    # THEN
    assert resp.status_code == 403


# ---------------------------------------------------------------------------------------------------------------------
# Contact cards
# ---------------------------------------------------------------------------------------------------------------------


async def test_a_card_is_kept_and_read_back(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    controller = await _user(db_session, CONTROLLER)

    # WHEN
    saved = await client.put(
        "/api/campaign-control/cards",
        json=_card(
            callsign=" Archer 1-1 ", mission="CAP", zone="", report_distance=20, coord_format="ddm", show_circle=True
        ),
        headers=_auth(controller),
    )
    listed = await client.get(
        "/api/campaign-control/cards", params={"key": KEY, "started": STARTED}, headers=_auth(controller)
    )

    # THEN the blanks are trimmed, an empty zone is no zone
    assert saved.status_code == 200
    card = listed.json()["cards"][0]
    assert card["callsign"] == "Archer 1-1"
    assert card["mission"] == "CAP"
    assert card["zone"] is None
    assert card["report_distance"] == 20
    assert card["coord_format"] == "ddm"
    assert card["show_circle"] is True


@pytest.mark.parametrize("roles", [None, "ROLE_USER", ADVANCED])
async def test_everyone_reads_the_callsign_and_nothing_else(client: AsyncClient, db_session: AsyncSession, roles):
    # GIVEN a card with its details and a note
    controller = await _user(db_session, CONTROLLER)
    await client.put(
        "/api/campaign-control/cards", json=_card(callsign="Archer 1-1", mission="CAP"), headers=_auth(controller)
    )
    await client.put("/api/campaign-control/notes", json=_card(text="Bingo tôt"), headers=_auth(controller))
    headers = _auth(await _user(db_session, roles)) if roles else {}

    # WHEN
    resp = await client.get("/api/campaign-control/cards", params={"key": KEY, "started": STARTED}, headers=headers)

    # THEN
    assert resp.json()["cards"] == [
        {
            "player_name": "Zip",
            "spawned_at": 120,
            "callsign": "Archer 1-1",
            "superseded": False,
            "mission": None,
            "zone": None,
            "report_distance": None,
            "coord_format": None,
            "show_circle": None,
            "note": None,
        }
    ]


@pytest.mark.parametrize("roles", [None, "ROLE_USER", ADVANCED])
async def test_a_pilot_cannot_edit_a_card(client: AsyncClient, db_session: AsyncSession, roles):
    # GIVEN a visitor, a member or an advanced pilot
    headers = _auth(await _user(db_session, roles)) if roles else {}

    # WHEN
    card = await client.put("/api/campaign-control/cards", json=_card(callsign="Archer 1-1"), headers=headers)
    note = await client.put("/api/campaign-control/notes", json=_card(text="x"), headers=headers)
    respawn = await client.post(
        "/api/campaign-control/respawn",
        json={
            "key": KEY,
            "started": STARTED,
            "player_name": "Zip",
            "from_spawned_at": 1,
            "to_spawned_at": 2,
            "keep": True,
        },
        headers=headers,
    )

    # THEN
    assert [card.status_code, note.status_code, respawn.status_code] == [403, 403, 403]


async def test_a_controller_cannot_read_another_controllers_notes(client: AsyncClient, db_session: AsyncSession):
    # GIVEN two controllers who each wrote notes on the same card
    first = await _user(db_session, CONTROLLER)
    second = await _user(db_session, GAMEMASTER)
    await client.put("/api/campaign-control/notes", json=_card(text="Note du premier"), headers=_auth(first))
    await client.put("/api/campaign-control/notes", json=_card(text="Note du second"), headers=_auth(second))

    # WHEN
    by_first = await client.get(
        "/api/campaign-control/cards", params={"key": KEY, "started": STARTED}, headers=_auth(first)
    )
    by_second = await client.get(
        "/api/campaign-control/cards", params={"key": KEY, "started": STARTED}, headers=_auth(second)
    )

    # THEN
    assert [c["note"] for c in by_first.json()["cards"]] == ["Note du premier"]
    assert [c["note"] for c in by_second.json()["cards"]] == ["Note du second"]


async def test_empty_notes_are_deleted(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    controller = await _user(db_session, CONTROLLER)
    await client.put("/api/campaign-control/notes", json=_card(text="Bingo tôt"), headers=_auth(controller))

    # WHEN
    resp = await client.put("/api/campaign-control/notes", json=_card(text="  "), headers=_auth(controller))

    # THEN
    assert resp.json()["note"] is None
    listed = await client.get(
        "/api/campaign-control/cards", params={"key": KEY, "started": STARTED}, headers=_auth(controller)
    )
    assert listed.json()["cards"][0]["note"] is None


async def test_a_mission_restart_clears_every_card_of_the_campaign(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a card of the first run, and one of another campaign
    controller = await _user(db_session, CONTROLLER)
    await client.put("/api/campaign-control/cards", json=_card(callsign="Archer 1-1"), headers=_auth(controller))
    await client.put(
        "/api/campaign-control/cards", json={**_card(callsign="Other"), "key": "other"}, headers=_auth(controller)
    )

    # WHEN the new run is read, then written
    read = await client.get(
        "/api/campaign-control/cards", params={"key": KEY, "started": STARTED + 3600}, headers=_auth(controller)
    )
    await client.put(
        "/api/campaign-control/cards",
        json={**_card(callsign="Viper 1-1"), "started": STARTED + 3600},
        headers=_auth(controller),
    )

    # THEN the old run is not served, and goes on the first write of the new one; the other campaign keeps its card
    assert read.json()["cards"] == []
    rows = (await db_session.execute(select(CampaignContactCard))).scalars().all()
    assert sorted((r.campaign_key, r.started, r.callsign) for r in rows) == [
        (KEY, STARTED + 3600, "Viper 1-1"),
        ("other", STARTED, "Other"),
    ]


async def test_a_page_left_on_the_old_run_does_not_clear_the_new_one(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a card of the new run
    controller = await _user(db_session, CONTROLLER)
    await client.put(
        "/api/campaign-control/cards",
        json={**_card(callsign="Viper 1-1"), "started": STARTED + 3600},
        headers=_auth(controller),
    )

    # WHEN a page still on the old run writes
    await client.put("/api/campaign-control/cards", json=_card(callsign="Archer 1-1"), headers=_auth(controller))

    # THEN
    rows = (await db_session.execute(select(CampaignContactCard))).scalars().all()
    assert sorted(r.callsign for r in rows) == ["Archer 1-1", "Viper 1-1"]


def _respawn(keep: bool, **fields) -> dict:
    return {
        "key": KEY,
        "started": STARTED,
        "player_name": "Zip",
        "from_spawned_at": 120,
        "to_spawned_at": 900,
        "keep": keep,
        **fields,
    }


async def _cards(client: AsyncClient, user) -> dict[int, dict]:
    resp = await client.get("/api/campaign-control/cards", params={"key": KEY, "started": STARTED}, headers=_auth(user))
    return {c["spawned_at"]: c for c in resp.json()["cards"]}


async def test_a_kept_card_follows_the_pilot_to_his_new_spawn(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a card and notes on the first spawn
    controller = await _user(db_session, CONTROLLER)
    await client.put(
        "/api/campaign-control/cards", json=_card(callsign="Archer 1-1", mission="CAP"), headers=_auth(controller)
    )
    await client.put("/api/campaign-control/notes", json=_card(text="Bingo tôt"), headers=_auth(controller))

    # WHEN the controller keeps the card
    resp = await client.post("/api/campaign-control/respawn", json=_respawn(True), headers=_auth(controller))

    # THEN the new spawn has the card and the notes; the old card is superseded and has no notes left
    assert resp.status_code == 200
    cards = await _cards(client, controller)
    assert (cards[900]["callsign"], cards[900]["mission"], cards[900]["note"]) == ("Archer 1-1", "CAP", "Bingo tôt")
    assert (cards[120]["superseded"], cards[120]["note"]) == (True, None)


async def test_a_callsign_saved_alone_leaves_the_settings_not_set(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    controller = await _user(db_session, CONTROLLER)

    # WHEN a card is saved with no setting, and another is created by a note
    await client.put("/api/campaign-control/cards", json=_card(callsign="Archer 1-1"), headers=_auth(controller))
    await client.put("/api/campaign-control/notes", json=_card("Maverick", text="Bingo tôt"), headers=_auth(controller))

    # THEN « not set » is null, the circle included: it is not « off »
    rows = (await db_session.execute(select(CampaignContactCard))).scalars().all()
    assert [(r.report_distance, r.coord_format, r.show_circle) for r in rows] == [(None, None, None)] * 2


async def test_a_save_leaves_the_settings_it_does_not_name(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a distance one controller just set by hand, which the other's page has not read yet
    first = await _user(db_session, CONTROLLER)
    second = await _user(db_session, CONTROLLER)
    await client.put("/api/campaign-control/cards", json=_card(report_distance=15), headers=_auth(first))

    # WHEN the other saves a callsign and a format
    await client.put(
        "/api/campaign-control/cards", json=_card(callsign="Archer 1-1", coord_format="mgrs"), headers=_auth(second)
    )

    # THEN
    card = (await _cards(client, first))[120]
    assert (card["callsign"], card["report_distance"], card["coord_format"]) == ("Archer 1-1", 15, "mgrs")


async def test_a_save_leaves_the_mission_and_zone_it_does_not_name(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a mission and a zone one controller set, the other hiding both on his sheet (FEAT-SITAC-CARD-CONTENT)
    first = await _user(db_session, CONTROLLER)
    second = await _user(db_session, CONTROLLER)
    await client.put("/api/campaign-control/cards", json=_card(mission="CAP", zone="Nord"), headers=_auth(first))

    # WHEN the other saves the callsign alone
    await client.put("/api/campaign-control/cards", json=_card(callsign="Archer 1-1"), headers=_auth(second))

    # THEN
    card = (await _cards(client, first))[120]
    assert (card["callsign"], card["mission"], card["zone"]) == ("Archer 1-1", "CAP", "Nord")


async def test_a_circle_switched_off_by_hand_is_not_a_circle_not_set(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a circle switched off by hand
    controller = await _user(db_session, CONTROLLER)
    off = await client.put("/api/campaign-control/cards", json=_card(show_circle=False), headers=_auth(controller))

    # WHEN it is given back
    back = await client.put("/api/campaign-control/cards", json=_card(show_circle=None), headers=_auth(controller))

    # THEN
    assert (off.json()["show_circle"], back.json()["show_circle"]) == (False, None)


async def test_a_respawn_carries_the_settings_set_by_hand_and_no_other(client: AsyncClient, db_session: AsyncSession):
    # GIVEN a card whose distance alone was set by hand
    controller = await _user(db_session, CONTROLLER)
    await client.put("/api/campaign-control/cards", json=_card(report_distance=15), headers=_auth(controller))

    # WHEN the pilot takes his card back
    await client.post("/api/campaign-control/respawn", json=_respawn(True), headers=_auth(controller))

    # THEN
    card = (await _cards(client, controller))[900]
    assert (card["report_distance"], card["coord_format"], card["show_circle"]) == (15, None, None)


async def test_starting_afresh_leaves_an_empty_card(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    controller = await _user(db_session, CONTROLLER)
    await client.put(
        "/api/campaign-control/cards", json=_card(callsign="Archer 1-1", mission="CAP"), headers=_auth(controller)
    )
    await client.put("/api/campaign-control/notes", json=_card(text="Bingo tôt"), headers=_auth(controller))

    # WHEN
    await client.post("/api/campaign-control/respawn", json=_respawn(False), headers=_auth(controller))

    # THEN
    cards = await _cards(client, controller)
    assert (cards[900]["callsign"], cards[900]["mission"], cards[900]["note"]) == (None, None, None)
    assert (cards[120]["superseded"], cards[120]["note"]) == (True, None)


async def test_the_first_controller_decides_the_shared_fields_each_one_his_notes(
    client: AsyncClient, db_session: AsyncSession
):
    # GIVEN two controllers with notes on the first spawn
    first = await _user(db_session, CONTROLLER)
    second = await _user(db_session, CONTROLLER)
    await client.put("/api/campaign-control/cards", json=_card(callsign="Archer 1-1"), headers=_auth(first))
    await client.put("/api/campaign-control/notes", json=_card(text="Note du premier"), headers=_auth(first))
    await client.put("/api/campaign-control/notes", json=_card(text="Note du second"), headers=_auth(second))

    # WHEN the first starts afresh, then the second keeps
    await client.post("/api/campaign-control/respawn", json=_respawn(False), headers=_auth(first))
    await client.post("/api/campaign-control/respawn", json=_respawn(True), headers=_auth(second))

    # THEN the shared fields stay empty (the first answered), the second keeps his own notes
    by_first = await _cards(client, first)
    by_second = await _cards(client, second)
    assert by_first[900]["callsign"] is None
    assert by_first[900]["note"] is None
    assert by_second[900]["callsign"] is None
    assert by_second[900]["note"] == "Note du second"
    assert by_second[120]["note"] is None


async def test_a_respawn_needs_the_old_card_and_a_later_spawn(client: AsyncClient, db_session: AsyncSession):
    # GIVEN
    controller = await _user(db_session, CONTROLLER)
    await client.put("/api/campaign-control/cards", json=_card(callsign="Archer 1-1"), headers=_auth(controller))

    # WHEN
    unknown = await client.post(
        "/api/campaign-control/respawn", json=_respawn(True, player_name="Nobody"), headers=_auth(controller)
    )
    earlier = await client.post(
        "/api/campaign-control/respawn", json=_respawn(True, to_spawned_at=60), headers=_auth(controller)
    )

    # THEN
    assert unknown.status_code == 404
    assert earlier.status_code == 422


async def test_answering_settles_the_question_even_when_the_new_card_was_touched_first(
    client: AsyncClient, db_session: AsyncSession
):
    # GIVEN a card of the first spawn, and the new spawn's card created before anyone answered (its circle shown)
    controller = await _user(db_session, CONTROLLER)
    await client.put("/api/campaign-control/cards", json=_card(callsign="Archer 1-1"), headers=_auth(controller))
    await client.put(
        "/api/campaign-control/cards", json=_card(spawned_at=900, show_circle=True), headers=_auth(controller)
    )

    # WHEN the controller keeps the card
    await client.post("/api/campaign-control/respawn", json=_respawn(True), headers=_auth(controller))

    # THEN the question is settled (the old card superseded), and what was set on the new card stays
    cards = await _cards(client, controller)
    assert cards[120]["superseded"] is True
    assert cards[900]["show_circle"] is True


async def test_the_admin_list_pages_its_flights(client: AsyncClient, db_session: AsyncSession):
    # GIVEN three flights
    admin = await _user(db_session, "ROLE_USER,ROLE_ADMIN", AdminFactory)
    for name in ("Archer", "Viper", "Hawg"):
        await client.post("/api/admin/veaf-flights", json={"name": name}, headers=_auth(admin))

    # WHEN the second page of two is read
    resp = await client.get("/api/admin/veaf-flights", params={"skip": 2, "limit": 2}, headers=_auth(admin))

    # THEN
    assert resp.json()["total"] == 3
    assert [f["name"] for f in resp.json()["items"]] == ["Hawg"]

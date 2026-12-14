"""Tests for permission checks."""

import pytest

from app.auth.permissions import (
    can_add_event,
    can_control_server,
    can_edit_event,
    can_listen_radio,
    can_send_radio,
    can_vote_event,
    is_granted_to_level,
)
from tests.factories import EventFactory, UserFactory
from app.models.user import User
from app.models.calendar import CalendarEvent
from datetime import UTC, datetime, timedelta


def test_can_add_event_member():
    user = UserFactory.build(status=User.STATUS_MEMBER)
    assert can_add_event(user) is True


def test_can_add_event_guest():
    user = UserFactory.build(status=User.STATUS_UNKNOWN)
    assert can_add_event(user) is False


def test_can_edit_event_owner():
    user = UserFactory.build(id=1)
    event = EventFactory.build(owner_id=1)
    assert can_edit_event(user, event) is True


def test_can_edit_event_non_owner():
    user = UserFactory.build(id=2, roles="ROLE_USER")
    event = EventFactory.build(owner_id=1)
    assert can_edit_event(user, event) is False


def test_can_edit_event_admin():
    user = UserFactory.build(id=2, roles="ROLE_USER,ROLE_ADMIN")
    event = EventFactory.build(owner_id=1)
    assert can_edit_event(user, event) is True


def test_can_vote_not_registered():
    user = UserFactory.build(status=User.STATUS_MEMBER, sim_dcs=True)
    event = EventFactory.build(registration=False)
    assert can_vote_event(user, event) is False


def test_can_vote_finished():
    user = UserFactory.build(status=User.STATUS_MEMBER, sim_dcs=True)
    event = EventFactory.build(
        registration=True,
        end_date=datetime.now(UTC) - timedelta(hours=1),
    )
    assert can_vote_event(user, event) is False


@pytest.mark.parametrize(
    "restrictions,status,expected",
    [
        ("1,2", User.STATUS_CADET, True),
        ("1,2", User.STATUS_MEMBER, True),
        ("1,2", User.STATUS_UNKNOWN, False),
        ("1,2", User.STATUS_GUEST, False),
        ("2", User.STATUS_CADET, False),
        ("2", User.STATUS_MEMBER, True),
        ("1", User.STATUS_CADET, True),
        ("1", User.STATUS_MEMBER, True),
        ("1", User.STATUS_UNKNOWN, False),
        (None, User.STATUS_UNKNOWN, True),
        ("", User.STATUS_GUEST, True),
    ],
)
def test_can_vote_restrictions_allow_any_listed_group(restrictions, status: int, expected: bool):
    # GIVEN
    user = UserFactory.build(status=status, sim_dcs=True, sim_bms=True)
    event = EventFactory.build(
        registration=True, restrictions=restrictions, end_date=datetime.now(UTC) + timedelta(days=1)
    )

    # WHEN
    result = can_vote_event(user, event)

    # THEN
    assert result is expected


def test_can_vote_restricted_event_admin_allowed():
    # GIVEN
    user = UserFactory.build(status=User.STATUS_UNKNOWN, roles="ROLE_USER,ROLE_ADMIN", sim_dcs=True, sim_bms=True)
    event = EventFactory.build(registration=True, restrictions="2", end_date=datetime.now(UTC) + timedelta(days=1))

    # WHEN / THEN
    assert can_vote_event(user, event) is True


def test_can_control_server_member():
    user = UserFactory.build(status=User.STATUS_MEMBER)
    assert can_control_server(user) is True


def test_can_control_server_guest():
    user = UserFactory.build(status=User.STATUS_UNKNOWN)
    assert can_control_server(user) is False


def test_is_granted_level_all():
    assert is_granted_to_level(None, 0) is True


def test_is_granted_level_member():
    user = UserFactory.build(status=User.STATUS_MEMBER)
    assert is_granted_to_level(user, 3) is True

    guest = UserFactory.build(status=User.STATUS_UNKNOWN)
    assert is_granted_to_level(guest, 3) is False


CADET, MEMBER, GUEST, UNKNOWN = User.STATUS_CADET, User.STATUS_MEMBER, User.STATUS_GUEST, User.STATUS_UNKNOWN

# (status, roles, private) -> (listen, send): the server's rule as in game, hand-set roles on top (VMCT
# FEAT-CAMPAIGN-SITAC-ACCESS)
RADIO_TABLE = [
    # a private server: cadets and members
    (CADET, "ROLE_USER", True, (True, True)),
    (MEMBER, "ROLE_USER", True, (True, True)),
    (GUEST, "ROLE_USER", True, (False, False)),
    (UNKNOWN, "ROLE_USER", True, (False, False)),
    (GUEST, "ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER", True, (False, False)),
    # a public server: every logged-in account
    (CADET, "ROLE_USER", False, (True, True)),
    (MEMBER, "ROLE_USER", False, (True, True)),
    (GUEST, "ROLE_USER", False, (True, True)),
    (UNKNOWN, "ROLE_USER", False, (True, True)),
    # hand-set roles give a guest the private server too
    (GUEST, "ROLE_USER,ROLE_RADIO_LISTEN", True, (True, False)),
    (GUEST, "ROLE_USER,ROLE_RADIO", True, (True, True)),
    (GUEST, "ROLE_USER,ROLE_ADMIN", True, (True, True)),
]


@pytest.mark.parametrize(("status", "roles", "private", "rights"), RADIO_TABLE)
def test_the_radio_follows_the_server_and_the_hand_set_roles(status, roles, private, rights):
    # GIVEN
    user = UserFactory.build(status=status, roles=roles)

    # WHEN
    listen = can_listen_radio(user, private=private)
    send = can_send_radio(user, banned=False, private=private)

    # THEN
    assert (listen, send) == rights


@pytest.mark.parametrize(
    ("status", "roles", "private", "allowed"),
    [
        # the ban wins over the rule and the role, wherever the role comes from
        (MEMBER, "ROLE_USER", True, False),
        (GUEST, "ROLE_USER", False, False),
        (GUEST, "ROLE_USER,ROLE_RADIO", True, False),
        # an admin cannot be banned
        (GUEST, "ROLE_USER,ROLE_ADMIN", True, True),
    ],
)
def test_a_radio_ban_takes_sending_away_not_listening(status, roles, private, allowed):
    # GIVEN
    user = UserFactory.build(status=status, roles=roles)

    # WHEN / THEN
    assert can_send_radio(user, banned=True, private=private) is allowed
    assert can_listen_radio(user, private=private) is True

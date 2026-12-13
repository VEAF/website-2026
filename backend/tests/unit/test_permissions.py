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


@pytest.mark.parametrize(
    "roles,allowed",
    [
        ("ROLE_USER", False),
        ("ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER", False),
        ("ROLE_USER,ROLE_RADIO", True),
        ("ROLE_USER,ROLE_ADMIN", True),
        # listening only: no sending
        ("ROLE_USER,ROLE_RADIO_LISTEN", False),
    ],
)
def test_can_send_radio(roles, allowed):
    # GIVEN
    user = UserFactory.build(roles=roles)

    # WHEN / THEN
    assert can_send_radio(user, banned=False) is allowed


@pytest.mark.parametrize(
    "roles,allowed",
    [
        # the ban wins over the role, wherever it comes from
        ("ROLE_USER,ROLE_RADIO", False),
        # an admin cannot be banned
        ("ROLE_USER,ROLE_ADMIN", True),
    ],
)
def test_can_send_radio_when_banned(roles, allowed):
    # GIVEN
    user = UserFactory.build(roles=roles)

    # WHEN / THEN
    assert can_send_radio(user, banned=True) is allowed


@pytest.mark.parametrize(
    "roles,allowed",
    [
        ("ROLE_USER", False),
        ("ROLE_USER,ROLE_CAMPAIGN_GAMEMASTER", False),
        ("ROLE_USER,ROLE_RADIO_LISTEN", True),
        # sending includes listening
        ("ROLE_USER,ROLE_RADIO", True),
        ("ROLE_USER,ROLE_ADMIN", True),
    ],
)
def test_can_listen_radio(roles, allowed):
    # GIVEN
    user = UserFactory.build(roles=roles)

    # WHEN / THEN
    assert can_listen_radio(user) is allowed

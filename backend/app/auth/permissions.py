"""Permission checks (equivalent to Symfony Voters)."""

from app.models.calendar import CalendarEvent
from app.models.user import User


def can_add_event(user: User) -> bool:
    """Only members can create events."""
    return user.is_member or user.is_admin


def can_upload_file(user: User) -> bool:
    """Those who write an event or a page: the two forms that send files."""
    return can_add_event(user)


def can_edit_event(user: User, event: CalendarEvent) -> bool:
    """Owner or admin can edit."""
    return event.owner_id == user.id or user.is_admin


def can_delete_event(user: User, event: CalendarEvent) -> bool:
    """Owner or admin can delete."""
    return event.owner_id == user.id or user.is_admin


def can_vote_event(user: User, event: CalendarEvent) -> bool:
    """Check if user can vote on an event."""
    if not event.registration:
        return False
    if event.is_finished:
        return False
    # Restrictions list the groups allowed to register: belonging to any one of them is enough
    if event.restrictions and not user.is_admin:
        allowed = (event.has_restriction(CalendarEvent.RESTRICTION_MEMBER) and user.is_member) or (
            event.has_restriction(CalendarEvent.RESTRICTION_CADET) and (user.is_cadet or user.is_member)
        )
        if not allowed:
            return False
    # Check simulators
    if event.sim_dcs and not user.sim_dcs:
        return False
    if event.sim_bms and not user.sim_bms:
        return False
    return True


def can_choose_event(user: User, event: CalendarEvent) -> bool:
    """Same rules as voting."""
    return can_vote_event(user, event)


def can_control_server(user: User) -> bool:
    """Members can control servers."""
    return user.is_member or user.is_admin


def can_access_recruitment(user: User) -> bool:
    """Members can read and write cadet recruitment records."""
    return user.is_member or user.is_admin


def can_mark_presentation(user: User) -> bool:
    """Members can mark cadet as presented."""
    return user.is_member or user.is_admin


def can_add_activity(user: User) -> bool:
    """Members can log cadet flights."""
    return user.is_member or user.is_admin


def is_granted_to_level(user: User | None, level: int) -> bool:
    """Check if user meets the access restriction level."""
    LEVEL_ALL = 0
    LEVEL_GUEST = 1
    LEVEL_CADET = 2
    LEVEL_MEMBER = 3

    if level == LEVEL_ALL:
        return True
    if user is None:
        return False
    if level == LEVEL_GUEST:
        return True  # Any logged-in user
    if level == LEVEL_CADET:
        return user.is_cadet or user.is_member or user.is_admin
    if level == LEVEL_MEMBER:
        return user.is_member or user.is_admin
    return False


# Send typed radio messages on SRS through the VEAF SRS gateway, and talk on the live radio; includes listening.
# ROLE_ADMIN includes it.
ROLE_RADIO = "ROLE_RADIO"
# Hear the live radio (campaign map, radio panel) without sending: a game master, a guest controller
ROLE_RADIO_LISTEN = "ROLE_RADIO_LISTEN"
# Every Tacview replay, every aircraft, the whole file and the pilot search; a member sees only their own flights.
# ROLE_ADMIN includes it.
ROLE_REPLAYS_ALL = "ROLE_REPLAYS_ALL"


# The SITAC's recordings (VMCT FEAT-SITAC-FLIGHT-RECORDING D8), each mappable to a Discord role; ROLE_ADMIN includes
# them. Save from the buffer, start and stop the recorder, the schedules and the master switch:
ROLE_SITAC_RECORDER = "ROLE_SITAC_RECORDER"
# Watch the rolling buffer of the last two hours:
ROLE_SITAC_BUFFER = "ROLE_SITAC_BUFFER"
# Export, import, delete, keep past the retention:
ROLE_SITAC_RECORDINGS_ADMIN = "ROLE_SITAC_RECORDINGS_ADMIN"


# Send a .miz to a DCS server from the site. A mission's scripts run code on that machine, so this is the right the
# Discord role « DCS Mission » gives there; ROLE_ADMIN includes it. Never for « Invité » (api/campaign.py).
ROLE_MISSION_UPLOAD = "ROLE_MISSION_UPLOAD"


def can_upload_missions(user: User | None) -> bool:
    return user is not None and (user.is_admin or user.has_role(ROLE_MISSION_UPLOAD))


# Give or take back the Discord role « Cadet VEAF », and no other (api/cadets.py): for the Discord role « Coordinateur
# Cadets »; ROLE_ADMIN includes it. Never for « Invité » (api/campaign.py).
ROLE_CADETS = "ROLE_CADETS"


def can_manage_cadets(user: User | None) -> bool:
    return user is not None and (user.is_admin or user.has_role(ROLE_CADETS))


def can_record_sitac(user: User | None) -> bool:
    return user is not None and (user.is_admin or user.has_role(ROLE_SITAC_RECORDER))


def can_watch_sitac_buffer(user: User | None) -> bool:
    return user is not None and (user.is_admin or user.has_role(ROLE_SITAC_BUFFER))


def can_admin_sitac_recordings(user: User | None) -> bool:
    return user is not None and (user.is_admin or user.has_role(ROLE_SITAC_RECORDINGS_ADMIN))


def can_see_all_replays(user: User) -> bool:
    """Every recording and every aircraft of the replays page, the whole file, the pilot search."""
    return user.is_admin or user.has_role(ROLE_REPLAYS_ALL)


def can_open_replays(user: User) -> bool:
    """The Tacview replays (the Tacview tab of the Replays page): a member (their own flights), or whoever sees them all."""
    return user.is_member or can_see_all_replays(user)


def can_open_replays_page(user: User) -> bool:
    """The Replays page (VMCT FEAT-REPLAYS-ONE-PAGE): whoever may see one of its tabs, the Tacview replays or the SITAC's
    recordings (their readers, the recordings admin, ROLE_SITAC_BUFFER). Each tab keeps its own rule."""
    return can_open_replays(user) or can_admin_sitac_recordings(user) or can_watch_sitac_buffer(user)


def radio_by_status(user: User, *, private: bool) -> bool:
    """The server's own rule, as in game (VMCT FEAT-CAMPAIGN-SITAC-ACCESS): on a private server (it has a password)
    cadets and members listen and speak; on a public one, every logged-in account does."""
    return not private or user.is_cadet or user.is_member


def can_listen_radio(user: User, *, private: bool) -> bool:
    """Hear the live radio of a server: the server's rule (`radio_by_status`), or ROLE_RADIO_LISTEN, ROLE_RADIO or
    ROLE_ADMIN, which a guest may get by hand.

    A radio ban does not count here: it takes sending away, not listening.
    """
    return (
        user.is_admin
        or user.has_role(ROLE_RADIO)
        or user.has_role(ROLE_RADIO_LISTEN)
        or radio_by_status(user, private=private)
    )


def can_send_radio(user: User, *, banned: bool, private: bool) -> bool:
    """Radio messages and talking on a server's SRS: the server's rule (`radio_by_status`) or ROLE_RADIO, which
    ROLE_ADMIN includes, unless the user is banned from the radio.

    `banned` is whether the user has an active radio ban (`services.radio_rules.active_ban`). The ban wins over the
    rule and the role, which Discord may give back at every login. An admin cannot be banned, so an admin always may
    send.
    """
    if user.is_admin:
        return True
    return (user.has_role(ROLE_RADIO) or radio_by_status(user, private=private)) and not banned

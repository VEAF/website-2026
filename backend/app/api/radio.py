"""Radio messages typed on the site and spoken on SRS by the VEAF SRS gateway (`web` channel).

Who may listen and speak follows the server, as in game (VMCT FEAT-CAMPAIGN-SITAC-ACCESS): cadets and members on a
private server (it has a password), every logged-in account on a public one; ROLE_RADIO_LISTEN and ROLE_RADIO, set by
hand, add a guest on top, and ROLE_ADMIN includes them. Sending needs no active radio ban. Non-admins are limited to
RADIO_RATE_LIMIT_PER_MINUTE messages a minute and may not use the guard frequencies. Every message handed to the gateway
is logged, whatever it answered.
"""

import logging
import time
from collections import defaultdict, deque
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import Select, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user, require_admin
from app.auth.permissions import can_listen_radio, radio_by_status
from app.config import settings
from app.database import get_db
from app.models.dcs import Server
from app.models.radio import RadioBan, RadioMessage
from app.models.user import User
from app.schemas.radio import (
    MAX_FREQUENCIES,
    RadioAirbaseListOut,
    RadioAirbaseOut,
    RadioChannelListOut,
    RadioChannelOut,
    RadioBanIn,
    RadioBanListOut,
    RadioBanOut,
    RadioLiveIn,
    RadioLiveTicketOut,
    RadioMessageIn,
    RadioMessageListOut,
    RadioMessageOut,
    RadioSentOut,
    RadioServerListOut,
    RadioServerOut,
    RadioVoiceOut,
)
from app.services import dcsbot, radio_presets, radio_rules, srs_gateway
from app.utils.table import Column, ColumnValuesOut, Filters, Table, ValuesOf

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/radio", tags=["radio"])
admin_router = APIRouter(prefix="/admin/radio-messages", tags=["admin-radio"])
ban_router = APIRouter(prefix="/admin/radio-bans", tags=["admin-radio"])

# Same answer with or without the role, banned or not: a banned user is not told why
NO_ACCESS = "Vous n'avez pas accès à la radio."
GUARD_ADMIN_ONLY = "La garde (243.000 et 121.500 MHz) est réservée aux administrateurs."
TOO_MANY_MESSAGES = "Trop de messages, réessayez dans une minute."
UNKNOWN_VOICE = "Voix inconnue : choisissez une voix de la liste."
TOO_MANY_FREQUENCIES = f"Trop de fréquences : {MAX_FREQUENCIES} au plus, garde comprise."

DISABLED = "L'envoi de messages radio n'est pas configuré sur ce site."
BOT_DOWN = "La liste des serveurs DCS est indisponible (DCSServerBot ne répond pas) : réessayez dans un moment."
UNKNOWN_SERVER = "Ce serveur DCS n'est pas démarré, ou son serveur SRS n'est pas connu."
AIRBASES_DOWN = "Les fréquences des aérodromes sont indisponibles pour le moment (DCSServerBot ne répond pas)."
CHANNELS_DOWN = "Les canaux radio de la mission sont indisponibles pour le moment (DCSServerBot ne répond pas)."
BOT_UNKNOWN_SERVER = "DCSServerBot ne connaît pas ce serveur DCS : prévenez un administrateur."

# Gateway answer -> (code sent to the page, message). A 401 from the gateway must not reach the page as a 401:
# the page would take it for its own expired session.
GATEWAY_ERRORS: dict[int | None, tuple[int, str]] = {
    None: (502, "La passerelle SRS ne répond pas : réessayez dans un moment, puis prévenez un administrateur."),
    400: (400, "La passerelle SRS a refusé le message"),
    401: (502, "La passerelle SRS refuse la clé du site : prévenez un administrateur."),
    404: (502, "La passerelle SRS ne connaît pas le serveur SRS de ce serveur DCS : prévenez un administrateur."),
    413: (413, "Message trop long pour la passerelle SRS : raccourcissez-le."),
    429: (429, "La file d'attente de la radio est pleine sur ce serveur : réessayez dans un moment."),
    503: (503, "Le serveur SRS de ce serveur DCS n'est pas connecté à la passerelle : réessayez plus tard."),
}


async def _srs_server(name: str) -> dict:
    """The running server named *name*, with its SRS port and whether it is private (503: bot down, 400: unknown)."""
    found = await srs_gateway.srs_servers()
    if found is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=BOT_DOWN)
    server = next((s for s in found if s["name"] == name), None)
    if server is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=UNKNOWN_SERVER)
    return server


async def _is_private(name: str) -> bool:
    """Whether a server is private, for the routes that ask the bot about it anyway. A server the bot does not list
    as running with SRS, or a bot that cannot answer, counts as private: never opened wider than in game."""
    found = await srs_gateway.srs_servers()
    server = next((s for s in found or [] if s["name"] == name), None)
    return server is None or server["private"]


def _require_listen_on(user: User, *, private: bool) -> None:
    """Listening on one server: its rule or a hand-set role; a radio ban does not take it away."""
    if not can_listen_radio(user, private=private):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NO_ACCESS)


def _gateway_error(result: srs_gateway.SayResult) -> HTTPException:
    code, message = GATEWAY_ERRORS.get(
        result.status_code, (502, f"Réponse inattendue de la passerelle SRS (code {result.status_code}).")
    )
    if result.status_code == 400 and result.detail:
        message = f"{message} : {result.detail}"
    elif result.status_code == 400:
        message = f"{message}."
    return HTTPException(status_code=code, detail=message)


# Live radio (listen and talk from the browser through the gateway's web client): tickets a user may ask a minute.
# A ticket is cheap but each one reaches the gateway; ten covers reconnections and server changes.
LIVE_TICKETS_PER_MINUTE = 10
TOO_MANY_TICKETS = "Trop de connexions à la radio en direct, réessayez dans une minute."
_live_tickets: dict[int, deque[float]] = defaultdict(deque)

LIVE_ERRORS: dict[int | None, tuple[int, str]] = {
    None: (502, "La passerelle SRS ne répond pas : réessayez dans un moment, puis prévenez un administrateur."),
    400: (502, "La passerelle SRS a refusé la demande du site : prévenez un administrateur."),
    401: (502, "La passerelle SRS refuse la clé du site : prévenez un administrateur."),
    403: (502, "La passerelle SRS n'autorise pas le site à ouvrir la radio en direct : prévenez un administrateur."),
    404: (502, "La passerelle SRS ne connaît pas le serveur SRS de ce serveur DCS : prévenez un administrateur."),
    429: (429, "Trop d'auditeurs sur la radio en direct : réessayez plus tard."),
    503: (503, "La radio en direct n'est pas disponible sur ce serveur pour le moment."),
}


def _take_live_ticket(user_id: int) -> bool:
    """In memory (one uvicorn worker): at most LIVE_TICKETS_PER_MINUTE tickets per user over the last 60 s."""
    now = time.monotonic()
    stamps = _live_tickets[user_id]
    while stamps and now - stamps[0] > 60:
        stamps.popleft()
    if len(stamps) >= LIVE_TICKETS_PER_MINUTE:
        return False
    stamps.append(now)
    return True


@router.get("/servers", response_model=RadioServerListOut)
async def list_radio_servers(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """The DCS servers the user may listen to, each saying whether the user may speak there (503 when the feature is not
    configured or the bot is down). `join` when a private server was left out for a guest: the page invites them to
    join the VEAF."""
    if not srs_gateway.is_enabled():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=DISABLED)
    found = await srs_gateway.srs_servers()
    if found is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=BOT_DOWN)
    labels = dict(
        (await db.execute(select(Server.dcsbot_name, Server.name).where(Server.dcsbot_name.is_not(None)))).all()
    )
    servers = [
        RadioServerOut(
            name=s["name"],
            label=labels.get(s["name"]) or s["name"],
            srs_port=s["srs_port"],
            private=s["private"],
            transmit=await radio_rules.may_send_radio(db, user, private=s["private"]),
        )
        for s in found
        if can_listen_radio(user, private=s["private"])
    ]
    left_out = len(servers) < len(found)
    return RadioServerListOut(
        servers=sorted(servers, key=lambda s: s.label),
        join="join" if left_out and not radio_by_status(user, private=True) else None,
        voices=[RadioVoiceOut(id=voice_id, label=label) for voice_id, label in srs_gateway.VOICES.items()],
    )


@router.post("/messages", response_model=RadioSentOut, status_code=status.HTTP_202_ACCEPTED)
async def send_radio_message(
    data: RadioMessageIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    if not srs_gateway.is_enabled():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=DISABLED)
    # The port is read here: the page names a server, never a port
    server = await _srs_server(data.server_name)
    port = server["srs_port"]
    if not await radio_rules.may_send_radio(db, user, private=server["private"]):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=NO_ACCESS)
    if data.voice is not None and data.voice not in srs_gateway.VOICES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=UNKNOWN_VOICE)
    # The guard reaches every radio that watches it: admins only, whether typed by hand or ticked
    if not user.is_admin and (data.guard or any(radio_rules.is_guard(f.mhz) for f in data.frequencies)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=GUARD_ADMIN_ONLY)
    frequencies = radio_rules.with_guard([(f.mhz, f.modulation) for f in data.frequencies], data.guard)
    if len(frequencies) > MAX_FREQUENCIES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=TOO_MANY_FREQUENCIES)

    # The log entry is written before the count and before the gateway call, so that messages sent at the same time
    # see each other: counting first and logging after the gateway's answer (up to TIMEOUT seconds) let them all pass
    entry = RadioMessage(
        user_id=user.id,
        author_nickname=user.nickname,
        server_name=data.server_name,
        srs_port=port,
        frequencies=", ".join(f"{mhz:.3f} {mod}" for mhz, mod in frequencies),
        on_guard=any(radio_rules.is_guard(mhz) for mhz, _ in frequencies),
        coalition=data.coalition,
        text=data.text,
        voice=data.voice,
    )
    db.add(entry)
    await db.commit()
    limit = settings.RADIO_RATE_LIMIT_PER_MINUTE
    if not user.is_admin and limit > 0 and await radio_rules.sent_in_last_minute(db, user.id) > limit:
        await db.delete(entry)
        await db.commit()
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=TOO_MANY_MESSAGES)

    payload = {
        "srs_port": port,
        "frequencies": [mhz for mhz, _ in frequencies],
        "modulations": [mod for _, mod in frequencies],
        "coalition": data.coalition,
        "name": f"Site VEAF - {user.nickname}"[:64],
        "text": data.text,
        "voice": data.voice,
    }
    result = await srs_gateway.say(payload)

    entry.status_code = result.status_code
    entry.gateway_id = result.gateway_id
    entry.error = result.detail
    await db.commit()
    await db.refresh(entry)
    logger.info(
        "Radio message %s by user %s on %s (SRS %s): gateway %s",
        entry.id,
        user.id,
        data.server_name,
        port,
        result.status_code,
    )

    if result.status_code != 202:
        raise _gateway_error(result)
    return RadioSentOut(id=entry.id, gateway_id=result.gateway_id, queued=result.queued)


@router.get("/airbases", response_model=RadioAirbaseListOut)
async def list_radio_airbases(
    server_name: str = Query(min_length=1, max_length=255), user: User = Depends(get_current_user)
):
    """The VHF frequencies of the airfields of the server's running mission, the live radio's presets.

    Same right as listening to the radio. The bot's answer is kept 15 s; a bot that cannot answer gives a 503, a server the bot
    does not know a 404, and the page keeps its manual tuning.
    """
    _require_listen_on(user, private=await _is_private(server_name))
    try:
        found = await radio_presets.airbase_presets(server_name)
    except dcsbot.UnknownServerError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=BOT_UNKNOWN_SERVER) from None
    if found is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=AIRBASES_DOWN)
    return RadioAirbaseListOut(server_name=server_name, airbases=[RadioAirbaseOut(**a) for a in found])


@router.get("/presets", response_model=RadioChannelListOut)
async def list_radio_channels(
    server_name: str = Query(min_length=1, max_length=255), user: User = Depends(get_current_user)
):
    """The named channels of the server's mission (Magic, Texaco, the flights...), the live radio's channel list.

    Same right as listening to the radio. Every side: the page filters by the coalition chosen, a comfort and no secret, since SRS
    lets any client hear every frequency. The bot's answer is kept 15 s; a bot that cannot answer gives a 503, a server
    the bot does not know a 404, and the page keeps its manual tuning.
    """
    _require_listen_on(user, private=await _is_private(server_name))
    try:
        found = await radio_presets.mission_presets(server_name)
    except dcsbot.UnknownServerError:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=BOT_UNKNOWN_SERVER) from None
    if found is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=CHANNELS_DOWN)
    return RadioChannelListOut(
        server_name=server_name,
        theatre=found["theatre"],
        seq=found["seq"],
        channels=[RadioChannelOut(**c) for c in found["channels"]],
    )


@router.post("/live", response_model=RadioLiveTicketOut, status_code=status.HTTP_201_CREATED)
async def open_live_radio(
    data: RadioLiveIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)
):
    """A ticket for the gateway's web client: listen and talk on SRS from the browser.

    Open to the server's listeners (its rule or a hand-set role, ban or not); talking needs the right to send there
    (not banned), else the ticket is listen-only. The gateway enforces what the ticket says: guard
    frequencies for admins only, RADIO_RATE_LIMIT_PER_MINUTE transmissions a minute for non-admins.
    """
    if not srs_gateway.is_enabled():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=DISABLED)
    server = await _srs_server(data.server_name)
    port = server["srs_port"]
    _require_listen_on(user, private=server["private"])
    if not user.is_admin and not _take_live_ticket(user.id):
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=TOO_MANY_TICKETS)
    transmit = await radio_rules.may_send_radio(db, user, private=server["private"])
    tx_per_minute = 0 if user.is_admin else max(settings.RADIO_RATE_LIMIT_PER_MINUTE, 0)
    payload = {
        "user": str(user.id),
        "nickname": user.nickname,
        "srs_port": port,
        "transmit": transmit,
        "guard": user.is_admin,
        "tx_per_minute": tx_per_minute,
    }
    result = await srs_gateway.live_ticket(payload)
    if result.status_code != 201 or result.ticket is None:
        code, message = LIVE_ERRORS.get(
            result.status_code, (502, f"Réponse inattendue de la passerelle SRS (code {result.status_code}).")
        )
        raise HTTPException(status_code=code, detail=message)
    logger.info("Live radio ticket for user %s on %s (SRS %s)", user.id, data.server_name, port)
    return RadioLiveTicketOut(
        ticket=result.ticket,
        expires_in=result.expires_in or 60,
        ws_path=srs_gateway.LIVE_WS_PATH,
        callsign=result.callsign or f"WEB {user.nickname}",
        srs_port=port,
        transmit=transmit,
        guard=user.is_admin,
        tx_per_minute=tx_per_minute,
    )


MESSAGES = Table(
    {
        "created_at": Column(RadioMessage.created_at, "date"),
        "author": Column(RadioMessage.author_nickname),
        "server": Column(RadioMessage.server_name),
        "frequencies": Column(RadioMessage.frequencies),
        "coalition": Column(RadioMessage.coalition, "number"),
        "text": Column(RadioMessage.text),
        "result": Column(RadioMessage.status_code, "number"),
    },
    default="-created_at",
    tie=RadioMessage.id.desc(),
)


def _listed_messages(search: str | None) -> Select:
    query = select(RadioMessage)
    if search:
        pattern = f"%{search}%"
        query = query.where(
            or_(
                RadioMessage.author_nickname.ilike(pattern),
                RadioMessage.server_name.ilike(pattern),
                RadioMessage.frequencies.ilike(pattern),
                RadioMessage.text.ilike(pattern),
            )
        )
    return query


@admin_router.get("/values", response_model=ColumnValuesOut)
async def list_radio_messages_values(
    asked: ValuesOf,
    search: str | None = Query(None),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """The values of a column of the list, for its filter."""
    return await MESSAGES.values(db, _listed_messages(search), asked)


@admin_router.get("", response_model=RadioMessageListOut)
async def list_radio_messages(
    filters: Filters,
    search: str | None = Query(None),
    sort: str | None = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    query = _listed_messages(search).where(*MESSAGES.where(filters))
    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar_one()
    rows = await db.execute(query.order_by(*MESSAGES.order_by(sort)).offset(skip).limit(limit))
    messages = list(rows.scalars())
    author_ids = {m.user_id for m in messages if m.user_id is not None}
    admins = (
        {u.id for u in (await db.execute(select(User).where(User.id.in_(author_ids)))).scalars() if u.is_admin}
        if author_ids
        else set()
    )
    banned = await radio_rules.banned_user_ids(db, author_ids)
    items = [
        RadioMessageOut.model_validate(m).model_copy(
            update={"author_is_admin": m.user_id in admins, "author_banned": m.user_id in banned}
        )
        for m in messages
    ]
    return RadioMessageListOut(items=items, total=total)


def _ban_out(ban: RadioBan, nickname: str, now: datetime) -> RadioBanOut:
    return RadioBanOut(
        id=ban.id,
        user_id=ban.user_id,
        user_nickname=nickname,
        reason=ban.reason,
        created_at=radio_rules.as_utc(ban.created_at),
        created_by_nickname=ban.created_by_nickname,
        ends_at=radio_rules.as_utc(ban.ends_at),
        lifted_at=radio_rules.as_utc(ban.lifted_at),
        lifted_by_nickname=ban.lifted_by_nickname,
        active=radio_rules.ban_is_active(ban, now),
    )


BANS = Table(
    {
        "user": Column(User.nickname),
        "reason": Column(RadioBan.reason),
        "created_at": Column(RadioBan.created_at, "date"),
        "created_by": Column(RadioBan.created_by_nickname),
        "ends_at": Column(RadioBan.ends_at, "date"),
    },
    default="-created_at",
    tie=RadioBan.id.desc(),
)


def _listed_bans(search: str | None, active: bool | None, now: datetime) -> Select:
    query = select(RadioBan, User.nickname).join(User, User.id == RadioBan.user_id)
    if active is not None:
        running = radio_rules.active_ban_clause(now)
        query = query.where(running if active else ~running)
    if search:
        pattern = f"%{search}%"
        query = query.where(or_(User.nickname.ilike(pattern), RadioBan.reason.ilike(pattern)))
    return query


@ban_router.get("", response_model=RadioBanListOut)
async def list_radio_bans(
    filters: Filters,
    active: bool | None = Query(None, description="true: active bans only; false: past bans (expired or lifted) only"),
    search: str | None = Query(None),
    sort: str | None = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    now = datetime.now(UTC)
    query = _listed_bans(search, active, now).where(*BANS.where(filters))
    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar_one()
    rows = await db.execute(query.order_by(*BANS.order_by(sort)).offset(skip).limit(limit))
    return RadioBanListOut(items=[_ban_out(ban, nickname, now) for ban, nickname in rows.all()], total=total)


@ban_router.get("/values", response_model=ColumnValuesOut)
async def list_radio_bans_values(
    asked: ValuesOf,
    active: bool | None = Query(None, description="true: active bans only; false: past bans (expired or lifted) only"),
    search: str | None = Query(None),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    """The values of a column of the list, for its filter."""
    return await BANS.values(db, _listed_bans(search, active, datetime.now(UTC)), asked)


@ban_router.post("", response_model=RadioBanOut, status_code=status.HTTP_201_CREATED)
async def create_radio_ban(data: RadioBanIn, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    target = await db.get(User, data.user_id)
    if target is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Utilisateur introuvable.")
    if target.is_admin:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="On ne peut pas bannir un administrateur.")
    now = datetime.now(UTC)
    ends_at = radio_rules.as_utc(data.ends_at)
    if ends_at is not None and ends_at <= now:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="La date de fin du ban est déjà passée.")
    if await radio_rules.active_ban(db, target.id) is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"{target.nickname} est déjà banni de la radio : levez le ban en cours pour en poser un autre.",
        )
    ban = RadioBan(
        user_id=target.id,
        reason=data.reason,
        created_at=now,
        created_by_id=admin.id,
        created_by_nickname=admin.nickname,
        ends_at=ends_at,
    )
    db.add(ban)
    await db.commit()
    await db.refresh(ban)
    logger.info("Radio ban %s: user %s banned by admin %s until %s", ban.id, target.id, admin.id, ends_at or "ever")
    # A live radio session already open keeps its ticket's right to talk: the gateway closes it. The user may listen
    # still, and reconnects with a listen-only ticket
    if srs_gateway.is_enabled():
        await srs_gateway.live_kick(target.id)
    return _ban_out(ban, target.nickname, now)


@ban_router.post("/{ban_id}/lift", response_model=RadioBanOut)
async def lift_radio_ban(ban_id: int, admin: User = Depends(require_admin), db: AsyncSession = Depends(get_db)):
    ban = await db.get(RadioBan, ban_id)
    if ban is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ban introuvable.")
    now = datetime.now(UTC)
    if not radio_rules.ban_is_active(ban, now):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Ce ban n'est plus en cours.")
    ban.lifted_at = now
    ban.lifted_by_nickname = admin.nickname
    await db.commit()
    await db.refresh(ban)
    target = await db.get(User, ban.user_id)
    logger.info("Radio ban %s lifted by admin %s", ban.id, admin.id)
    return _ban_out(ban, target.nickname if target else "?", now)

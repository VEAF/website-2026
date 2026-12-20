"""The SITAC's recording driven from Discord and the DCS chat, through the bot's `sitac` plugin (VMCT
FEAT-SITAC-FLIGHT-RECORDING 05, D7).

The bot calls with its own key (SITAC_BOT_KEY, in the X-API-Key header) and names, on each call, the server by the
bot's display name (`Server.dcsbot_name`) and the player who typed the command: the UCID of the DCS player who wrote in
the chat, the Discord id of the member who ran the Discord command, or both. The site finds the linked account (the
account linked to that UCID, else the account with that Discord id) and checks its roles as the map does (D8): saving
from the buffer, starting and stopping the recorder are ROLE_SITAC_RECORDER's (or an admin's).

Every answer carries a `message` in French, ready for the chat or Discord: the bot shows it as it is. A refusal carries
it in `detail`, with a `reason` for the tests: `no_linked_account` says how to link one, `recorder_role_needed` says the
role is missing.
"""

import hmac
import logging
from datetime import UTC, datetime
from typing import Annotated
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, status
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.permissions import can_record_sitac, can_watch_sitac_buffer
from app.config import settings
from app.database import get_db
from app.models.dcs import Player, Server
from app.models.user import User
from app.services import sitac_store
from app.services.sitac_recorder import Recorder, RecorderError, get_recorder

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/sitac-bot", tags=["sitac-bot"])

PARIS = ZoneInfo("Europe/Paris")

LINK_HELP = (
    "Ton compte du site n'est pas relié à ton pilote DCS. Pour le relier, connecte-toi au site avec Discord, puis tape "
    "/linkme sur le Discord VEAF : le lien se fait tout seul dans l'heure. Si ça ne marche pas, demande à un "
    "administrateur."
)

#: what the recorder's refusals mean for a pilot
REFUSALS = {
    "recording_disabled": "La SITAC n'enregistre pas ce serveur.",
    "recording_off": "L'enregistrement est désactivé sur ce serveur (interrupteur de la SITAC, sur le site).",
    "buffer_empty": "La mémoire de la SITAC est vide : rien n'a encore été enregistré sur ce serveur.",
    "outside_buffer": "Cette période n'est plus dans la mémoire de la SITAC.",
    "empty_period": "La période demandée est vide.",
    "already_recording": "Le magnétoscope enregistre déjà sur ce serveur.",
    "not_recording": "Le magnétoscope n'enregistre pas sur ce serveur.",
    "buffer_paused": "Personne n'est sur le serveur : la mémoire de la SITAC est en pause, la marque n'est pas posée.",
}


# ---------------------------------------------------------------------------------------------------------------------
# The key and the caller
# ---------------------------------------------------------------------------------------------------------------------


def require_bot_key(x_api_key: Annotated[str | None, Header(alias="X-API-Key")] = None) -> None:
    """The bot's key, compared in constant time; never logged. No key configured = the routes are closed."""
    expected = settings.SITAC_BOT_KEY.get_secret_value()
    if not expected:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail={"reason": "bot_api_disabled"})
    if x_api_key is None or not hmac.compare_digest(x_api_key.encode(), expected.encode()):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail={"reason": "invalid_key"})


class ActorIn(BaseModel):
    """The server, by the bot's display name, and the player who typed the command."""

    server: str = Field(min_length=1, max_length=255)
    ucid: str | None = Field(default=None, max_length=64)
    discord_id: str | None = Field(default=None, max_length=32, pattern=r"^\d+$")

    @model_validator(mode="after")
    def _someone(self):
        if not self.ucid and not self.discord_id:
            raise ValueError("ucid or discord_id")
        return self


class SaveIn(ActorIn):
    # the last minutes of flight to keep; the buffer holds SITAC_RECORDING_BUFFER_MINUTES at most
    minutes: int = Field(ge=1, le=24 * 60)


class StartIn(ActorIn):
    # D5: the last minutes of the buffer the recording begins with; none = from now
    minutes: int | None = Field(default=None, ge=1, le=24 * 60)


class MarkIn(ActorIn):
    # ticket 07: made one line, MARK_TEXT_MAX characters at most; the route says in French what is wrong
    text: str = Field(max_length=1000)


class BotAnswer(BaseModel):
    message: str
    # the recording made (save, start, stop)
    id: int | None = None


class BotStatus(BotAnswer):
    recording: bool = False
    # the linked account's nickname, when the caller has one
    account: str | None = None
    can_record: bool = False


def _refuse(code: int, reason: str, message: str) -> HTTPException:
    return HTTPException(status_code=code, detail={"reason": reason, "message": message})


async def _account(actor: ActorIn, db: AsyncSession) -> User | None:
    """The account linked to the UCID, else the one with the Discord id; None when neither is linked."""
    if actor.ucid:
        user = (
            (await db.execute(select(User).join(Player, User.player_id == Player.id).where(Player.ucid == actor.ucid)))
            .scalars()
            .first()
        )
        if user is not None:
            return user
    if actor.discord_id:
        return (await db.execute(select(User).where(User.discord_id == actor.discord_id))).scalar_one_or_none()
    return None


async def _recorder_author(actor: ActorIn, db: AsyncSession) -> User:
    user = await _account(actor, db)
    if user is None:
        raise _refuse(status.HTTP_403_FORBIDDEN, "no_linked_account", LINK_HELP)
    if not can_record_sitac(user):
        raise _refuse(
            status.HTTP_403_FORBIDDEN,
            "recorder_role_needed",
            f"{user.nickname}, il te faut le droit d'enregistrer la SITAC (ROLE_SITAC_RECORDER) : demande-le à un "
            "administrateur.",
        )
    return user


async def _server(actor: ActorIn, db: AsyncSession) -> Server:
    server = (await db.execute(select(Server).where(Server.dcsbot_name == actor.server))).scalar_one_or_none()
    if server is None:
        raise _refuse(
            status.HTTP_404_NOT_FOUND, "unknown_server", f"Le site ne connaît pas le serveur « {actor.server} »."
        )
    return server


async def _recorded(actor: ActorIn, db: AsyncSession) -> tuple[Server, Recorder]:
    server = await _server(actor, db)
    if not server.sitac_recording:
        raise _refuse(status.HTTP_409_CONFLICT, "recording_disabled", REFUSALS["recording_disabled"])
    if server.sitac_recording_off:
        raise _refuse(status.HTTP_409_CONFLICT, "recording_off", REFUSALS["recording_off"])
    recorder = get_recorder()
    if recorder is None:
        raise _refuse(
            status.HTTP_503_SERVICE_UNAVAILABLE, "recording_unavailable", "L'enregistreur de la SITAC ne tourne pas."
        )
    return server, recorder


def _refused(exc: RecorderError) -> HTTPException:
    return _refuse(exc.status_code, exc.reason, REFUSALS.get(exc.reason, "La SITAC a refusé la demande."))


# ---------------------------------------------------------------------------------------------------------------------
# Reading the buffer
# ---------------------------------------------------------------------------------------------------------------------


def since_for(segments: list[tuple[float, float]], seconds: float) -> float | None:
    """The time the last *seconds* of flight start at, the pauses between the segments not counted (D2); the first
    segment's start when the buffer holds less. None for an empty buffer."""
    if not segments:
        return None
    left = seconds
    for start, end in reversed(segments):
        if end - start >= left:
            return end - left
        left -= end - start
    return segments[0][0]


def flight_seconds(segments: list[tuple[float, float]]) -> float:
    return sum(end - start for start, end in segments)


def duration(seconds: float) -> str:
    """« 1 h 05 », « 12 min »: how a pilot says it."""
    minutes = round(seconds / 60)
    if minutes < 60:
        return f"{minutes} min"
    return f"{minutes // 60} h {minutes % 60:02d}"


def clock(moment: str | float | None) -> str | None:
    """Paris time, HH:MM, of a time the recorder gives (ISO or a timestamp)."""
    if moment is None:
        return None
    if isinstance(moment, str):
        value = datetime.fromisoformat(moment.replace("Z", "+00:00"))
    else:
        value = datetime.fromtimestamp(moment, UTC)
    return value.astimezone(PARIS).strftime("%H:%M")


async def _since(recorder: Recorder, server: Server, minutes: int) -> tuple[float, float]:
    """(the start of the last *minutes* of flight, the flight the buffer really holds from there, in seconds)."""
    held = await recorder.buffer(server.id)
    if held is None:
        raise _refuse(status.HTTP_404_NOT_FOUND, "buffer_empty", REFUSALS["buffer_empty"])
    _low, _high, segments = held
    since = since_for(segments, minutes * 60)
    kept = flight_seconds([(max(a, since), b) for a, b in segments if b > since])
    return since, kept


# ---------------------------------------------------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------------------------------------------------


@router.post("/status", response_model=BotStatus, dependencies=[Depends(require_bot_key)])
async def bot_status(actor: ActorIn, db: AsyncSession = Depends(get_db)):
    """What the map's red dot says, for anyone; how much flight the buffer holds, for whoever may record or watch it
    (D8)."""
    server = await _server(actor, db)
    user = await _account(actor, db)
    can_record = can_record_sitac(user)
    recorder = get_recorder()
    if not server.sitac_recording or recorder is None:
        return BotStatus(message=f"{server.name} : la SITAC n'enregistre pas ce serveur.", account=_nick(user))
    if server.sitac_recording_off:
        return BotStatus(message=f"{server.name} : {REFUSALS['recording_off']}", account=_nick(user))
    runs = recorder.status(server.id)
    lines = []
    if runs["recorder"]:
        run = runs["recorder"]
        lines.append(f"magnétoscope en marche depuis {clock(run['started_at'])}, lancé par {run['by'] or '?'}")
    if runs["schedule"]:
        lines.append(f"enregistrement programmé en cours depuis {clock(runs['schedule']['started_at'])}")
    if not lines:
        lines.append("le magnétoscope est arrêté")
    if can_record or can_watch_sitac_buffer(user):
        held = await recorder.buffer(server.id)
        if held is None:
            lines.append("mémoire vide")
        else:
            lines.append(f"mémoire : {duration(flight_seconds(held[2]))} de vol")
    if user is None:
        lines.append("ton compte du site n'est pas relié à ce pilote")
    return BotStatus(
        message=f"{server.name} : " + " ; ".join(lines) + ".",
        recording=runs["recorder"] is not None or runs["schedule"] is not None,
        account=_nick(user),
        can_record=can_record,
    )


def _nick(user: User | None) -> str | None:
    return user.nickname if user is not None else None


@router.post(
    "/save", response_model=BotAnswer, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_bot_key)]
)
async def bot_save(data: SaveIn, db: AsyncSession = Depends(get_db)):
    """D4: keep the last N minutes of flight of the buffer as a recording."""
    author = await _recorder_author(data, db)
    server, recorder = await _recorded(data, db)
    since, kept = await _since(recorder, server, data.minutes)
    try:
        recording_id = await recorder.save_buffer(server.id, author, since, None)
    except RecorderError as exc:
        raise _refused(exc) from exc
    logger.info(
        "SITAC bot: %s saved the last %s min of %s (recording %s)",
        author.nickname,
        data.minutes,
        server.name,
        recording_id,
    )
    short = " (la mémoire n'en avait pas plus)" if kept < data.minutes * 60 - 60 else ""
    return BotAnswer(
        id=recording_id,
        message=f"{server.name} : enregistrement sauvegardé, {duration(kept)} de vol{short}. "
        f"À revoir sur {settings.APP_URL.rstrip('/')}/sitac/recordings",
    )


@router.post(
    "/start", response_model=BotAnswer, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_bot_key)]
)
async def bot_start(data: StartIn, db: AsyncSession = Depends(get_db)):
    """D5: start the recorder, optionally with the last N minutes of the buffer as its head; it stops by itself
    SITAC_RECORDING_AUTO_STOP_MINUTES after its starter last held a slot (after the start when they never take one)."""
    author = await _recorder_author(data, db)
    server, recorder = await _recorded(data, db)
    since = kept = None
    if data.minutes:
        since, kept = await _since(recorder, server, data.minutes)
    # D5 follows the player who started it: the UCID who typed in the chat, else the account's own player
    ucid = data.ucid
    if ucid is None and author.player_id is not None:
        player = await db.get(Player, author.player_id)
        ucid = player.ucid if player else None
    try:
        recording_id = await recorder.start_recorder(server.id, author, since, ucid)
    except RecorderError as exc:
        raise _refused(exc) from exc
    logger.info("SITAC bot: %s started the recorder of %s (recording %s)", author.nickname, server.name, recording_id)
    head = f", avec les {duration(kept)} de vol d'avant" if kept else ""
    return BotAnswer(
        id=recording_id,
        message=f"{server.name} : magnétoscope en marche{head}. Il s'arrête tout seul "
        f"{settings.SITAC_RECORDING_AUTO_STOP_MINUTES} min après que tu as quitté ton slot "
        "(après le démarrage si tu n'en prends pas).",
    )


@router.post("/stop", response_model=BotAnswer, dependencies=[Depends(require_bot_key)])
async def bot_stop(data: ActorIn, db: AsyncSession = Depends(get_db)):
    """Stop the recorder started by hand; the schedules' recording is stopped from the site."""
    author = await _recorder_author(data, db)
    server, recorder = await _recorded(data, db)
    try:
        recording_id = await recorder.stop(server.id, author, "recorder")
    except RecorderError as exc:
        raise _refused(exc) from exc
    logger.info("SITAC bot: %s stopped the recorder of %s (recording %s)", author.nickname, server.name, recording_id)
    return BotAnswer(
        id=recording_id,
        message=f"{server.name} : magnétoscope arrêté, l'enregistrement est sauvegardé. "
        f"À revoir sur {settings.APP_URL.rstrip('/')}/sitac/recordings",
    )


@router.post(
    "/mark", response_model=BotAnswer, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_bot_key)]
)
async def bot_mark(data: MarkIn, db: AsyncSession = Depends(get_db)):
    """Ticket 07: a mark on the timeline, now, with the pilot's name, in the buffer and in the recordings being made."""
    author = await _recorder_author(data, db)
    text = sitac_store.mark_text(data.text)
    if not text:
        raise _refuse(422, "mark_empty", "Il manque le texte de la marque : -rec mark <texte>.")
    if len(text) > sitac_store.MARK_TEXT_MAX:
        raise _refuse(
            422,
            "mark_too_long",
            f"Le texte d'une marque tient en {sitac_store.MARK_TEXT_MAX} caractères ; le tien en fait {len(text)}.",
        )
    server, recorder = await _recorded(data, db)
    try:
        dropped = await recorder.mark(server.id, author, text)
    except RecorderError as exc:
        raise _refused(exc) from exc
    logger.info("SITAC bot: %s dropped a mark on %s", author.nickname, server.name)
    return BotAnswer(message=f"{server.name} : marque « {dropped['text']} » posée à {clock(dropped['t'])}.")

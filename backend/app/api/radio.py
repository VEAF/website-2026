"""Radio messages typed on the site and spoken on SRS by the VEAF SRS gateway (`web` channel).

Sending needs ROLE_RADIO (ROLE_ADMIN includes it). Every message handed to the gateway is logged, whatever it answered.
"""

import logging

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user, require_admin
from app.auth.permissions import can_send_radio
from app.database import get_db
from app.models.dcs import Server
from app.models.radio import RadioMessage
from app.models.user import User
from app.schemas.radio import (
    RadioMessageIn,
    RadioMessageListOut,
    RadioMessageOut,
    RadioSentOut,
    RadioServerListOut,
    RadioServerOut,
)
from app.services import srs_gateway

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/radio", tags=["radio"])
admin_router = APIRouter(prefix="/admin/radio-messages", tags=["admin-radio"])

DISABLED = "L'envoi de messages radio n'est pas configuré sur ce site."
BOT_DOWN = "La liste des serveurs DCS est indisponible (DCSServerBot ne répond pas) : réessayez dans un moment."
UNKNOWN_SERVER = "Ce serveur DCS n'est pas démarré, ou son serveur SRS n'est pas connu."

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


def _require_radio(user: User = Depends(get_current_user)) -> User:
    if not can_send_radio(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Rôle radio requis")
    return user


def _gateway_error(result: srs_gateway.SayResult) -> HTTPException:
    code, message = GATEWAY_ERRORS.get(
        result.status_code, (502, f"Réponse inattendue de la passerelle SRS (code {result.status_code}).")
    )
    if result.status_code == 400 and result.detail:
        message = f"{message} : {result.detail}"
    elif result.status_code == 400:
        message = f"{message}."
    return HTTPException(status_code=code, detail=message)


@router.get("/servers", response_model=RadioServerListOut)
async def list_radio_servers(user: User = Depends(_require_radio), db: AsyncSession = Depends(get_db)):
    """The DCS servers a message can go to (503 when the feature is not configured or the bot is down)."""
    if not srs_gateway.is_enabled():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=DISABLED)
    found = await srs_gateway.srs_servers()
    if found is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=BOT_DOWN)
    labels = dict(
        (await db.execute(select(Server.dcsbot_name, Server.name).where(Server.dcsbot_name.is_not(None)))).all()
    )
    servers = [
        RadioServerOut(name=s["name"], label=labels.get(s["name"]) or s["name"], srs_port=s["srs_port"]) for s in found
    ]
    return RadioServerListOut(servers=sorted(servers, key=lambda s: s.label))


@router.post("/messages", response_model=RadioSentOut, status_code=status.HTTP_202_ACCEPTED)
async def send_radio_message(
    data: RadioMessageIn, user: User = Depends(_require_radio), db: AsyncSession = Depends(get_db)
):
    if not srs_gateway.is_enabled():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=DISABLED)
    # The port is read again here: the page names a server, never a port
    found = await srs_gateway.srs_servers()
    if found is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=BOT_DOWN)
    port = next((s["srs_port"] for s in found if s["name"] == data.server_name), None)
    if port is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=UNKNOWN_SERVER)

    payload = {
        "srs_port": port,
        "frequencies": [f.mhz for f in data.frequencies],
        "modulations": [f.modulation for f in data.frequencies],
        "coalition": data.coalition,
        "name": f"Site VEAF - {user.nickname}"[:64],
        "text": data.text,
        "voice": data.voice,
    }
    result = await srs_gateway.say(payload)

    entry = RadioMessage(
        user_id=user.id,
        author_nickname=user.nickname,
        server_name=data.server_name,
        srs_port=port,
        frequencies=", ".join(f"{f.mhz:.3f} {f.modulation}" for f in data.frequencies),
        coalition=data.coalition,
        text=data.text,
        voice=data.voice,
        status_code=result.status_code,
        gateway_id=result.gateway_id,
        error=result.detail,
    )
    db.add(entry)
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


@admin_router.get("", response_model=RadioMessageListOut)
async def list_radio_messages(
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    user: User = Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    query = select(RadioMessage)
    total = (await db.execute(select(func.count()).select_from(query.subquery()))).scalar_one()
    rows = await db.execute(
        query.order_by(RadioMessage.created_at.desc(), RadioMessage.id.desc()).offset(skip).limit(limit)
    )
    return RadioMessageListOut(items=[RadioMessageOut.model_validate(m) for m in rows.scalars()], total=total)

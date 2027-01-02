import logging

import bcrypt
from fastapi.concurrency import run_in_threadpool

logger = logging.getLogger(__name__)


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()


def verify_password(plain_password: str, hashed_password: str) -> bool:
    try:
        return bcrypt.checkpw(plain_password.encode(), hashed_password.encode())
    except ValueError:
        # Not a bcrypt hash (e.g. an Argon2 hash imported from the legacy site, or an empty value):
        # refuse the password instead of failing; the user can still reset it.
        logger.warning("Stored password is not a bcrypt hash (prefix %r)", hashed_password[:4])
        return False


async def hash_password_async(password: str) -> str:
    """`hash_password` in a worker thread: bcrypt is slow on purpose, and would hold every other request meanwhile."""
    return await run_in_threadpool(hash_password, password)


# A hash no password is checked against for real: see `check_password`
_NO_ACCOUNT_HASH = bcrypt.hashpw(b"no account", bcrypt.gensalt()).decode()


async def check_password(plain_password: str, hashed_password: str | None) -> bool:
    """`verify_password` in a worker thread. Without a hash (no such account, or one that logs in with Discord only),
    the answer is False after the same work, so that its delay says nothing about the account."""
    matches = await run_in_threadpool(verify_password, plain_password, hashed_password or _NO_ACCOUNT_HASH)
    return matches and hashed_password is not None

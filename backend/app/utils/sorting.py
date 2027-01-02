"""Order of a paginated list, chosen by the visitor: `sort=nickname`, or `sort=-nickname` for the reverse."""

from collections.abc import Mapping

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.orm import InstrumentedAttribute

from app.models.user import User


def by_text(column) -> ColumnElement:
    """Capitals do not count (the database would put Z before a), and an empty text counts as no value."""
    return func.nullif(func.lower(column), "")


def by_nickname(user_id: InstrumentedAttribute) -> ColumnElement:
    """The nickname of the user a foreign key points to."""
    return by_text(select(User.nickname).where(User.id == user_id).scalar_subquery())


def order_by(sort: str | None, columns: Mapping[str, ColumnElement], default: str, tie: ColumnElement) -> list:
    """The ORDER BY of `sort`, or of `default` when it names no known column.

    Rows without a value come last both ways; `tie` (the id) gives equal rows one order, so that no row shows on two
    pages or on none.
    """
    if sort is None or sort.removeprefix("-") not in columns:
        sort = default
    column = columns[sort.removeprefix("-")]
    return [(column.desc() if sort.startswith("-") else column.asc()).nulls_last(), tie]

"""The sort and the filters of a list, on every column, as in a spreadsheet.

A list the database cuts in pages describes its columns once (`Table`), and gets:
- its order: `sort=nickname`, or `sort=-nickname` for the reverse;
- its filters: `filters={"status": {"in": [1, 2]}, "created_at": {"from": "2027-01-01T00:00:00Z"}}`, all to be met;
- the values of a column to choose from, in the rows the other filters keep (route `<list>/values`).

The page writes the same two forms: `frontend/src/utils/table.ts`. A list the page holds whole needs none of this: the
page sorts and filters it itself.
"""

import math
import unicodedata
from collections import Counter
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

from fastapi import Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictFloat, StrictInt, StrictStr, TypeAdapter
from pydantic import ValidationError
from sqlalchemy import BigInteger, ColumnElement, Select, and_, func, literal, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from app.models.user import User

#: more values than this are not listed: the search narrows them
VALUES_MAX = 200
#: beyond, a number of the page is no longer exact
NUMBER_MAX = 2**53

Kind = Literal["text", "number", "date", "flag", "list"]
Cell = StrictBool | StrictInt | StrictFloat | StrictStr | None


class ColumnFilter(BaseModel):
    """The cells a column keeps; the conditions given together must all be met. None is an empty cell."""

    model_config = ConfigDict(extra="forbid")

    in_: list[Cell] | None = Field(default=None, alias="in", max_length=1000)
    out: list[Cell] | None = Field(default=None, max_length=1000)
    has: str | None = Field(default=None, max_length=200)
    from_: Cell = Field(default=None, alias="from")
    to: Cell = None


class ColumnValueOut(BaseModel):
    value: bool | int | float | str | None
    count: int


class ColumnValuesOut(BaseModel):
    values: list[ColumnValueOut]
    more: bool


def _refused(message: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=message)


_filters = TypeAdapter(dict[str, ColumnFilter])


def _read_filters(
    filters: str | None = Query(None, max_length=8000, description="JSON: one condition per column"),
) -> dict[str, ColumnFilter]:
    try:
        return _filters.validate_json(filters) if filters else {}
    except ValidationError as exc:
        raise _refused("Filtre illisible") from exc


#: the `filters` parameter of a list
Filters = Annotated[dict[str, ColumnFilter], Depends(_read_filters)]


@dataclass(frozen=True)
class ValuesQuery:
    """The parameters of a list's `/values` route, besides the list's own."""

    column: str
    find: str
    filters: dict[str, ColumnFilter]


def _read_values_query(
    filters: Filters, column: str = Query(max_length=64), find: str = Query("", max_length=200)
) -> ValuesQuery:
    return ValuesQuery(column=column, find=find.strip(), filters=filters)


ValuesOf = Annotated[ValuesQuery, Depends(_read_values_query)]


def _checked(kind: Kind, value: Any) -> Any:
    """A value of a filter as its column holds it; anything else is refused here rather than by the database."""
    if value is None:
        return None
    if kind == "flag" and isinstance(value, bool):
        return value
    if kind == "number" and isinstance(value, int | float) and not isinstance(value, bool) and abs(value) < NUMBER_MAX:
        return value
    if kind in ("text", "list") and isinstance(value, str) and "\x00" not in value:
        return value
    if kind == "date" and isinstance(value, str):
        try:
            instant = datetime.fromisoformat(value)
            return (instant if instant.tzinfo else instant.replace(tzinfo=UTC)).astimezone(UTC)
        except (ValueError, OverflowError):
            pass
    raise _refused("Valeur de filtre invalide")


def _plain(text: str) -> str:
    """Without accents nor capitals."""
    return "".join(c for c in unicodedata.normalize("NFD", text) if not unicodedata.combining(c)).casefold()


def _listed(found: Counter, find: str) -> ColumnValuesOut:
    """The names of a `list` column, in order, the empty cells last."""
    names = sorted((n for n in found if n is not None and _plain(find) in _plain(n)), key=_plain)
    return _cut([(n, found[n]) for n in names], found.get(None, 0))


def _cut(filled: list[tuple[Any, int]], empty: int) -> ColumnValuesOut:
    """The first values, then the empty cells: always there, as no search finds them."""
    values = [ColumnValueOut(value=value, count=count) for value, count in filled[:VALUES_MAX]]
    if empty:
        values.append(ColumnValueOut(value=None, count=empty))
    return ColumnValuesOut(values=values, more=len(filled) > VALUES_MAX)


@dataclass(frozen=True)
class Column:
    """A column of a `Table`. `kind` list is a text of names between commas, filtered by name.

    Numbers are whole numbers. `order` sorts the rows when it is not the value (a rank for a status).
    """

    value: ColumnElement | InstrumentedAttribute
    kind: Kind = "text"
    order: ColumnElement | None = None

    @property
    def cell(self) -> ColumnElement:
        # an empty text counts as no value
        return func.nullif(self.value, "") if self.kind in ("text", "list") else self.value

    @property
    def sort_key(self) -> ColumnElement:
        if self.order is not None:
            return self.order
        # capitals do not count: the database would put Z before a
        return func.nullif(func.lower(self.value), "") if self.kind in ("text", "list") else self.value

    def _one_of(self, values: list) -> ColumnElement:
        if self.kind == "list":
            # the commas around keep ROLE_RADIO apart from ROLE_RADIO_LISTEN
            names = "," + func.replace(self.value, " ", "") + ","
            return or_(*(names.contains(f",{value},", autoescape=True) for value in values))
        if self.kind == "number":
            return self.value.in_([literal(int(v), BigInteger) for v in values if v == int(v)])
        return self.cell.in_(values)

    def _none_but(self, values: list) -> ColumnElement:
        """Every name of the cell is one of these: a row stays as long as one of its names is still ticked."""
        if self.kind != "list":
            return self._one_of(values)
        # each name between two commas of its own, then the names taken out: only commas are left
        left = "," + func.replace(func.replace(self.value, " ", ""), ",", ",,") + ","
        for value in values:
            left = func.replace(left, f",{value},", "")
        return func.replace(left, ",", "") == ""

    def clauses(self, wanted: ColumnFilter) -> Iterable[ColumnElement]:
        empty = self.cell.is_(None)
        if wanted.in_ is not None:
            values = [_checked(self.kind, v) for v in wanted.in_ if v is not None]
            kept = self._one_of(values) if values else literal(False)
            yield or_(kept, empty) if None in wanted.in_ else and_(kept, ~empty)
        if wanted.out:
            values = [_checked(self.kind, v) for v in wanted.out if v is not None]
            if values:
                yield or_(empty, ~self._none_but(values))
            if None in wanted.out:
                yield ~empty
        if wanted.has:
            if self.kind != "text" or "\x00" in wanted.has:
                raise _refused("Valeur de filtre invalide")
            yield self.value.icontains(wanted.has, autoescape=True)
        for bound, end in ((wanted.from_, False), (wanted.to, True)):
            if bound is None:
                continue
            if self.kind not in ("number", "date"):
                raise _refused("Valeur de filtre invalide")
            limit = _checked(self.kind, bound)
            if self.kind == "number":
                limit = literal(math.floor(limit) if end else math.ceil(limit), BigInteger)
            yield self.value <= limit if end else self.value >= limit


def nickname_of(user_id: InstrumentedAttribute) -> ColumnElement:
    """The nickname of the user a foreign key points to."""
    return select(User.nickname).where(User.id == user_id).scalar_subquery()


class Table:
    """The columns of a list read from the database. `tie` (the id) gives equal rows one order, so that no row shows
    on two pages or on none."""

    def __init__(self, columns: Mapping[str, Column], default: str, tie: ColumnElement | InstrumentedAttribute):
        self.columns = columns
        self.default = default
        self.tie = tie

    def _column(self, name: str) -> Column:
        if name not in self.columns:
            raise _refused("Colonne inconnue")
        return self.columns[name]

    def where(self, filters: Mapping[str, ColumnFilter], but: str | None = None) -> list[ColumnElement]:
        """The conditions of the filters, but those of the column `but`."""
        return [
            clause for name, wanted in filters.items() if name != but for clause in self._column(name).clauses(wanted)
        ]

    def order_by(self, sort: str | None) -> list:
        """The ORDER BY of `sort`, or of the usual order when it names no known column; empty cells come last both
        ways."""
        if sort is None or sort.removeprefix("-") not in self.columns:
            sort = self.default
        key = self.columns[sort.removeprefix("-")].sort_key
        return [(key.desc() if sort.startswith("-") else key.asc()).nulls_last(), self.tie]

    async def values(self, db: AsyncSession, query: Select, asked: ValuesQuery) -> ColumnValuesOut:
        """The values of a column in the rows of `query` (the list without its filters) the other filters keep.

        A date has too many: only its empty cells are counted.
        """
        column = self._column(asked.column)
        cells = (
            query.where(*self.where(asked.filters, but=asked.column))
            .with_only_columns(column.cell.label("value"), maintain_column_froms=True)
            .order_by(None)
            .subquery()
        )
        counted = select(cells.c.value, func.count()).group_by(cells.c.value)
        if column.kind == "date":
            counted = counted.where(cells.c.value.is_(None))
        if column.kind == "list":
            found: Counter = Counter()
            for text, count in (await db.execute(counted)).all():
                for name in {n.strip() for n in (text or "").split(",")}:
                    found[name or None] += count
            return _listed(found, asked.find)
        if column.kind == "text" and asked.find:
            holds = cells.c.value.icontains(asked.find.replace("\x00", ""), autoescape=True)
            counted = counted.where(or_(cells.c.value.is_(None), holds))
        order = func.lower(cells.c.value) if column.kind == "text" else cells.c.value
        rows = (await db.execute(counted.order_by(order.asc().nulls_first()).limit(VALUES_MAX + 2))).all()
        return _cut([(v, n) for v, n in rows if v is not None], next((n for v, n in rows if v is None), 0))

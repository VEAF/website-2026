// The sort and the filters of a table, on every column. The backend reads the same two forms (app/utils/table.py):
// a sort is one text, a column with a « - » before it for the reverse; the filters are one condition per column.
import { TABLE_TEXTS, type TableLocale } from './tableTexts'

/** What a cell holds: a date is an ISO text, an empty text counts as nothing. */
export type Cell = string | number | boolean | null

/** The rows a column keeps; the conditions given together must all be met. */
export interface ColumnFilter {
  /** the cell is one of these (null: nothing in the cell) */
  in?: Cell[]
  /** the cell is none of these */
  out?: Cell[]
  /** the cell's text holds this one */
  has?: string
  /** a number, or a date in ISO; both ends are kept */
  from?: number | string
  to?: number | string
}
export type TableFilters = Record<string, ColumnFilter>

export interface ColumnDef<Row = never> {
  /** What the header says. */
  label: string
  /** `text` unless said otherwise; `flag` is a yes/no; `actions` is a column of buttons, the only one without sort nor filter. */
  kind?: 'text' | 'number' | 'date' | 'flag' | 'actions'
  /** What the cell holds, several values for a list; the row's own key unless given. Unused when the backend sorts. */
  value?: (row: Row) => unknown
  /** What orders the rows, when it is not the value shown (a rank for a status). */
  order?: (row: Row) => unknown
  /** The value as the table writes it, for the list of the filter. */
  format?: (value: Cell) => string
  /** What an empty cell means, when the table says it: « non associé ». */
  empty?: string
  /** The unit of a number in the filter when the cell holds another: minutes typed for seconds kept is 60. */
  unit?: { label: string; factor: number }
  /** The first click sorts the largest or the latest first; so for a number, a date or a yes/no unless told not to. */
  descFirst?: boolean
  /** Classes of the header cell, and the icon before its label. */
  class?: string
  icon?: string
  title?: string
}
export type Columns<Row = never> = Record<string, ColumnDef<Row>>

export interface ColumnValue {
  value: Cell
  count: number
}
export interface ColumnValues {
  values: ColumnValue[]
  /** There are more: the search finds the others. */
  more: boolean
}

/** What `TableHead` shows and changes: made by `useTable`, or by `usePaginatedList`. */
export interface TableModel {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the header never calls `value`, which needs the row
  columns: Columns<any>
  sort: string
  filters: TableFilters
  /** The values of a column in the rows the other filters keep, those that hold `search` only. */
  values: (column: string, search: string) => Promise<ColumnValues>
  /** How many rows are shown, and out of how many when that is known. */
  shown: number
  total?: number
  /** The language of the header's own texts: French unless given. */
  locale?: TableLocale
}

/** More values than this are not listed: the search narrows them. */
export const VALUES_MAX = 200

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' })

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === ''
}

/** The sort after a click on a column: the first click takes the column's natural order, the next ones reverse it. */
export function nextSort(sort: string, column: string, descFirst = false): string {
  if (sort === column) return `-${column}`
  if (sort === `-${column}`) return column
  return descFirst ? `-${column}` : column
}

function compare(x: unknown, y: unknown): number {
  if (typeof x === 'string' && typeof y === 'string') return collator.compare(x, y)
  return Number(x) - Number(y)
}

function plain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/** Whether one of the texts holds what was typed, whatever the capitals and the accents. */
export function matchesSearch(search: string, ...texts: (string | null | undefined)[]): boolean {
  const wanted = plain(search.trim())
  return !wanted || texts.some((text) => !!text && plain(text).includes(wanted))
}

/** The cells of a row in a column: several for a list, a null for nothing. */
function cellsOf<Row>(row: Row, column: string, def: ColumnDef<Row>): Cell[] {
  const value = def.value ? def.value(row) : (row as Record<string, unknown>)[column]
  const cells = (Array.isArray(value) ? value : [value]).map((v) => (isEmpty(v) ? null : (v as Cell)))
  return cells.length ? cells : [null]
}

/** The rows in the order of `sort`; rows without a value come last both ways, and equal rows keep their order. */
export function sortRows<Row>(rows: readonly Row[], sort: string, columns: Columns<Row>): Row[] {
  const column = sort.replace(/^-/, '')
  const def = columns[column]
  if (!def) return [...rows]
  const key = (row: Row): unknown => {
    if (def.order) return def.order(row)
    const [first] = cellsOf(row, column, def)
    return first !== null && def.format && typeof first !== 'boolean' && def.kind !== 'number' && def.kind !== 'date'
      ? def.format(first)
      : first
  }
  const factor = sort.startsWith('-') ? -1 : 1
  return rows
    .map((row) => ({ row, key: key(row) }))
    .sort((a, b) => {
      if (isEmpty(a.key) || isEmpty(b.key)) return Number(isEmpty(a.key)) - Number(isEmpty(b.key))
      return compare(a.key, b.key) * factor
    })
    .map(({ row }) => row)
}

/** A date or a number as what orders it. */
function rank(value: Cell | undefined): number {
  return typeof value === 'string' ? Date.parse(value) : Number(value)
}

function keeps(cells: Cell[], filter: ColumnFilter): boolean {
  if (filter.in && !cells.some((c) => filter.in!.includes(c))) return false
  if (filter.out && cells.every((c) => filter.out!.includes(c))) return false
  if (filter.has && !cells.some((c) => c !== null && matchesSearch(filter.has!, String(c)))) return false
  if (filter.from !== undefined && !cells.some((c) => c !== null && rank(c) >= rank(filter.from))) return false
  if (filter.to !== undefined && !cells.some((c) => c !== null && rank(c) <= rank(filter.to))) return false
  return true
}

/** The rows every filter keeps, but the one of the column `except`. */
export function filterRows<Row>(
  rows: readonly Row[],
  filters: TableFilters,
  columns: Columns<Row>,
  except?: string,
): Row[] {
  const wanted = Object.entries(filters).filter(([column]) => column !== except && columns[column])
  return rows.filter((row) => wanted.every(([column, filter]) => keeps(cellsOf(row, column, columns[column]!), filter)))
}

/** A value as the filter of its column writes it. */
export function valueLabel(value: Cell, def: ColumnDef<never>, locale: TableLocale = 'fr'): string {
  const texts = TABLE_TEXTS[locale]
  if (value === null) return def.empty ?? texts.empty
  if (def.format) return def.format(value)
  if (typeof value === 'boolean') return value ? texts.yes : texts.no
  return String(value)
}

/**
 * Whether a column takes a range and no list of values: a date, or a number the table rounds (a size, a duration).
 * Several of its values would read the same in the list, and a live one is gone at the next reading.
 */
export function isMeasure(def: ColumnDef<never>): boolean {
  return def.kind === 'date' || (def.kind === 'number' && !!def.format)
}

/** The values of a column in these rows, in order, nothing last. Of a measure, only the empty cells are counted. */
export function columnValues<Row>(
  rows: readonly Row[],
  column: string,
  def: ColumnDef<Row>,
  search = '',
  locale: TableLocale = 'fr',
): ColumnValues {
  const counts = new Map<Cell, number>()
  const measure = isMeasure(def as ColumnDef<never>)
  for (const row of rows) {
    for (const cell of new Set(cellsOf(row, column, def))) {
      if (measure && cell !== null) continue
      counts.set(cell, (counts.get(cell) ?? 0) + 1)
    }
  }
  const label = (value: Cell) => valueLabel(value, def as ColumnDef<never>, locale)
  const values = [...counts]
    .map(([value, count]) => ({ value, count }))
    .filter(({ value }) => matchesSearch(search, label(value)))
  // never cut off by the limit: nothing else finds the empty cells
  const empty = values.filter(({ value }) => value === null)
  const filled = values
    .filter(({ value }) => value !== null)
    .sort((a, b) => {
      return typeof a.value === 'number' && !def.format ? a.value - Number(b.value) : compare(label(a.value), label(b.value))
    })
  return { values: [...filled.slice(0, VALUES_MAX), ...empty], more: filled.length > VALUES_MAX }
}

/** The last instant of a day typed in the filter, or its first one, on the visitor's clock; '' for nothing typed. */
export function dayEdge(day: string, end: boolean): string | undefined {
  const date = new Date(`${day}T${end ? '23:59:59.999' : '00:00:00'}`)
  return day && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined
}

/** The day of an instant on the visitor's clock, as a date field wants it. */
export function dayOf(instant: number | string | undefined): string {
  if (instant === undefined) return ''
  const date = new Date(instant)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

/** A filter in a few words, for the line above the table. */
export function filterLabel(filter: ColumnFilter, def: ColumnDef<never>, locale: TableLocale = 'fr'): string {
  const texts = TABLE_TEXTS[locale]
  const list = (values: Cell[]) => {
    const names = values.slice(0, 3).map((v) => valueLabel(v, def, locale))
    return names.join(', ') + (values.length > 3 ? texts.others(values.length - 3) : '')
  }
  const isDate = def.kind === 'date'
  const bound = (value: number | string) =>
    isDate
      ? new Date(value).toLocaleDateString(locale === 'fr' ? 'fr-FR' : 'en-GB')
      : `${Number(value) / (def.unit?.factor ?? 1)}${def.unit ? ` ${def.unit.label}` : ''}`
  const parts: string[] = []
  if (filter.in) parts.push(list(filter.in))
  if (filter.has) parts.push(texts.has(filter.has))
  if (filter.out) parts.push(texts.except(list(filter.out)))
  if (filter.from !== undefined) parts.push((isDate ? texts.since : texts.atLeast)(bound(filter.from)))
  if (filter.to !== undefined) parts.push((isDate ? texts.until : texts.atMost)(bound(filter.to)))
  return parts.join(', ')
}

/** The filters written in an address (`filtersText`); what is not a filter is left out. */
export function parseFilters(text: unknown): TableFilters {
  let read: unknown
  try {
    read = JSON.parse(String(text))
  } catch {
    return {}
  }
  if (!read || typeof read !== 'object') return {}
  const isBound = (v: unknown) => v === undefined || typeof v === 'number' || typeof v === 'string'
  const isList = (v: unknown) => v === undefined || Array.isArray(v)
  return Object.fromEntries(
    Object.entries(read as Record<string, ColumnFilter | null>).filter(
      (entry): entry is [string, ColumnFilter] =>
        !!entry[1] &&
        typeof entry[1] === 'object' &&
        isList(entry[1].in) &&
        isList(entry[1].out) &&
        (entry[1].has === undefined || typeof entry[1].has === 'string') &&
        isBound(entry[1].from) &&
        isBound(entry[1].to),
    ),
  )
}

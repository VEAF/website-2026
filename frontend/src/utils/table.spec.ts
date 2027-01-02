import { describe, expect, it } from 'vitest'
import {
  columnValues, dayEdge, dayOf, filterLabel, filterRows, matchesSearch, nextSort, parseFilters, sortRows, VALUES_MAX,
  type Columns, type TableFilters,
} from './table'

interface Row {
  id: number
  name: string | null
  size: number | null
  status?: number
  tags?: string[]
  at?: string | null
  on?: boolean
}
const ROWS: Row[] = [
  { id: 1, name: 'zulu', size: 10, status: 1, tags: ['a', 'b'], at: '2026-12-10T10:00:00Z', on: true },
  { id: 2, name: null, size: 9, status: 2, tags: [], at: null, on: false },
  { id: 3, name: 'Écho', size: null, status: 9, tags: ['b'], at: '2026-12-12T23:30:00Z', on: false },
  { id: 4, name: 'Alpha 10', size: 100, status: 1, tags: ['c'], at: '2026-12-13T00:30:00Z', on: true },
  { id: 5, name: 'alpha 2', size: 9, status: 2, tags: ['a'], at: '2026-12-01T00:00:00Z', on: true },
]
const STATUS: Record<number, string> = { 1: 'Cadet', 2: 'Membre', 9: 'Invité' }
const COLUMNS: Columns<Row> = {
  name: { label: 'Nom' },
  size: { label: 'Taille', kind: 'number', unit: { label: 'min', factor: 60 } },
  status: { label: 'Statut', format: (v) => STATUS[Number(v)]! },
  rank: { label: 'Rang', value: (r) => STATUS[r.status!], order: (r) => (r.status === 9 ? 0 : r.status) },
  tags: { label: 'Étiquettes' },
  at: { label: 'Date', kind: 'date' },
  on: { label: 'Actif', kind: 'flag' },
}

describe('nextSort', () => {
  it('takes the natural order first, then reverses at each click', () => {
    expect(nextSort('', 'name')).toBe('name')
    expect(nextSort('name', 'name')).toBe('-name')
    expect(nextSort('-name', 'name')).toBe('name')
    expect(nextSort('name', 'size', true)).toBe('-size')
    expect(nextSort('-size', 'size', true)).toBe('size')
  })
})

describe('sortRows', () => {
  const ids = (sort: string) => sortRows(ROWS, sort, COLUMNS).map((r) => r.id)

  it('sorts texts without minding capitals, accents nor the length of numbers, and leaves the empty ones last', () => {
    expect(ids('name')).toEqual([5, 4, 3, 1, 2])
    expect(ids('-name')).toEqual([1, 3, 4, 5, 2])
  })

  it('sorts numbers as numbers, and equal rows keep their order', () => {
    expect(ids('size')).toEqual([2, 5, 1, 4, 3])
    expect(ids('-size')).toEqual([4, 1, 2, 5, 3])
  })

  it('sorts a coded value by its name, or by the order given', () => {
    expect(ids('status')).toEqual([1, 4, 3, 2, 5])
    expect(ids('rank')).toEqual([3, 1, 4, 2, 5])
  })

  it('keeps the order it got without a known column', () => {
    expect(ids('')).toEqual([1, 2, 3, 4, 5])
    expect(ids('other')).toEqual([1, 2, 3, 4, 5])
  })
})

describe('filterRows', () => {
  const ids = (filters: TableFilters, except?: string) => filterRows(ROWS, filters, COLUMNS, except).map((r) => r.id)

  it('keeps the ticked values, or all but the unticked ones; an empty cell is a value', () => {
    expect(ids({ status: { in: [1] } })).toEqual([1, 4])
    expect(ids({ status: { out: [1] } })).toEqual([2, 3, 5])
    expect(ids({ name: { in: [null] } })).toEqual([2])
    expect(ids({ name: { out: [null] } })).toEqual([1, 3, 4, 5])
  })

  it('keeps a text, a range of numbers or of dates, both ends included', () => {
    expect(ids({ name: { has: 'ALPHA' } })).toEqual([4, 5])
    expect(ids({ name: { has: 'alpha', out: ['Alpha 10'] } })).toEqual([5])
    expect(ids({ size: { from: 9, to: 10 } })).toEqual([1, 2, 5])
    expect(ids({ at: { from: '2026-12-10T10:00:00.000Z', to: '2026-12-13T00:00:00.000Z' } })).toEqual([1, 3])
  })

  it('looks at each value of a list', () => {
    expect(ids({ tags: { in: ['a'] } })).toEqual([1, 5])
    expect(ids({ tags: { out: ['a'] } })).toEqual([1, 2, 3, 4])
    expect(ids({ tags: { in: [null] } })).toEqual([2])
  })

  it('combines the filters, leaves one out on demand, and ignores a column that is gone', () => {
    expect(ids({ status: { in: [1] }, on: { in: [true] }, name: { has: 'zu' } })).toEqual([1])
    expect(ids({ status: { in: [1] }, name: { has: 'zu' } }, 'name')).toEqual([1, 4])
    expect(ids({ gone: { in: [1] } })).toHaveLength(5)
  })
})

describe('columnValues', () => {
  it('counts each value, in order, nothing last', () => {
    expect(columnValues(ROWS, 'status', COLUMNS.status!)).toEqual({
      values: [{ value: 1, count: 2 }, { value: 9, count: 1 }, { value: 2, count: 2 }],
      more: false,
    })
    expect(columnValues(ROWS, 'size', COLUMNS.size!).values.map((v) => v.value)).toEqual([9, 10, 100, null])
    expect(columnValues(ROWS, 'tags', COLUMNS.tags!).values.map((v) => v.value)).toEqual(['a', 'b', 'c', null])
  })

  it('gives of a rounded number only the empty cells: several would read the same', () => {
    const size = { ...COLUMNS.size!, format: (v: unknown) => `${v} min` }
    expect(columnValues(ROWS, 'size', size).values).toEqual([{ value: null, count: 1 }])
  })

  it('never cuts off the empty cells', () => {
    const many: Row[] = Array.from({ length: VALUES_MAX + 1 }, (_, id) => ({ id, name: `n${id}`, size: null }))
    const found = columnValues<Row>([...many, { id: -1, name: null, size: null }], 'name', COLUMNS.name!)
    expect(found.more).toBe(true)
    expect(found.values.at(-1)).toEqual({ value: null, count: 1 })
  })

  it('finds a value by the name the table gives it', () => {
    expect(columnValues(ROWS, 'status', COLUMNS.status!, 'inv').values).toEqual([{ value: 9, count: 1 }])
  })

  it('gives of the dates only the empty ones, and says when there are too many values', () => {
    expect(columnValues(ROWS, 'at', COLUMNS.at!).values).toEqual([{ value: null, count: 1 }])
    const many = Array.from({ length: VALUES_MAX + 1 }, (_, i) => ({ id: i, name: `n${i}`, size: 0 }))
    const found = columnValues<Row>(many, 'name', COLUMNS.name!)
    expect(found.values).toHaveLength(VALUES_MAX)
    expect(found.more).toBe(true)
  })
})

describe('filterLabel', () => {
  it('says a filter in a few words, in the language of the page', () => {
    expect(filterLabel({ in: [1, 2] }, COLUMNS.status as never)).toBe('Cadet, Membre')
    expect(filterLabel({ out: [null] }, COLUMNS.name as never)).toBe('sauf (vide)')
    expect(filterLabel({ in: ['a', 'b', 'c', 'd', 'e'] }, COLUMNS.name as never)).toBe('a, b, c, et 2 de plus')
    expect(filterLabel({ from: 120, to: 600 }, COLUMNS.size as never)).toBe("à partir de 2 min, jusqu'à 10 min")
    expect(filterLabel({ has: 'x' }, COLUMNS.name as never, 'en')).toBe('contains “x”')
  })
})

describe('the days of a filter', () => {
  it('go from the first to the last instant of the day, on the clock of the visitor', () => {
    const from = dayEdge('2026-12-10', false)!
    const to = dayEdge('2026-12-10', true)!
    expect(Date.parse(to) - Date.parse(from)).toBe(24 * 3600 * 1000 - 1)
    expect(dayOf(from)).toBe('2026-12-10')
    expect(dayOf(to)).toBe('2026-12-10')
    expect(dayEdge('', false)).toBeUndefined()
  })
})

describe('parseFilters', () => {
  it('reads the filters of an address, and leaves out what is not one', () => {
    expect(parseFilters('{"a":{"in":[1,null]},"b":{"in":3},"c":null,"d":{"has":"x"},"e":{"has":4}}')).toEqual({
      a: { in: [1, null] },
      d: { has: 'x' },
    })
    expect(parseFilters('{broken')).toEqual({})
    expect(parseFilters('null')).toEqual({})
  })
})

describe('matchesSearch', () => {
  it('finds a part of any text, whatever the capitals and the accents', () => {
    expect(matchesSearch('ECH', 'Écho')).toBe(true)
    expect(matchesSearch(' b ', null, 'abc')).toBe(true)
    expect(matchesSearch('x', 'abc', undefined)).toBe(false)
    expect(matchesSearch('', null)).toBe(true)
  })
})

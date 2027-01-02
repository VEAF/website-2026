import { describe, expect, it } from 'vitest'
import { matchesSearch, nextSort, sortRows } from './tableSort'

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
  const rows = [
    { id: 1, name: 'zulu', size: 10 },
    { id: 2, name: null, size: 9 },
    { id: 3, name: 'Écho', size: null },
    { id: 4, name: 'Alpha 10', size: 100 },
    { id: 5, name: 'alpha 2', size: 9 },
  ]
  const values = { name: (r: (typeof rows)[number]) => r.name, size: (r: (typeof rows)[number]) => r.size }
  const ids = (sort: string) => sortRows(rows, sort, values).map((r) => r.id)

  it('sorts texts without minding capitals, accents nor the length of numbers, and leaves the empty ones last', () => {
    expect(ids('name')).toEqual([5, 4, 3, 1, 2])
    expect(ids('-name')).toEqual([1, 3, 4, 5, 2])
  })

  it('sorts numbers as numbers, and equal rows keep their order', () => {
    expect(ids('size')).toEqual([2, 5, 1, 4, 3])
    expect(ids('-size')).toEqual([4, 1, 2, 5, 3])
  })

  it('keeps the order it got without a known column', () => {
    expect(ids('')).toEqual([1, 2, 3, 4, 5])
    expect(ids('other')).toEqual([1, 2, 3, 4, 5])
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

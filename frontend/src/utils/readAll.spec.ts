import { describe, expect, it, vi } from 'vitest'
import { readAll } from './readAll'

describe('readAll', () => {
  it('asks for page after page until the last', async () => {
    const all = [1, 2, 3, 4, 5]
    const ask = vi.fn(async (offset: number) => ({ rows: all.slice(offset, offset + 2), more: offset + 2 < all.length }))
    expect(await readAll(ask)).toEqual(all)
    expect(ask.mock.calls).toEqual([[0], [2], [4]])
  })

  it('stops on an empty page, whatever is announced', async () => {
    const ask = vi.fn(async () => ({ rows: [], more: true }))
    expect(await readAll(ask)).toEqual([])
    expect(ask).toHaveBeenCalledOnce()
  })
})

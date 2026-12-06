import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PREFS_KEY, readPrefs, writePrefs } from '@/utils/campaignPrefs'

// Node's own (empty) `localStorage` global shadows the DOM one here: a plain in-memory one instead
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

describe('campaign map preferences (one localStorage key)', () => {
  beforeEach(() => store.clear())

  it('reads back what was written, one key for everything', () => {
    writePrefs({ base: 'topo' })
    writePrefs({ hidden: ['units', 'front'] })

    expect(readPrefs()).toEqual({ base: 'topo', hidden: ['units', 'front'] })
    expect([...store.keys()]).toEqual([PREFS_KEY])
    expect(PREFS_KEY).toBe('campaign-map-prefs')
  })

  it('gives nothing when nothing was written', () => {
    expect(readPrefs()).toEqual({})
  })

  it('falls back on the defaults for unreadable JSON, a wrong shape, or wrong types', () => {
    store.set(PREFS_KEY, '{not json')
    expect(readPrefs()).toEqual({})
    store.set(PREFS_KEY, '[1, 2]')
    expect(readPrefs()).toEqual({})
    store.set(PREFS_KEY, JSON.stringify({ base: 3, hidden: [1, 'units', null] }))
    expect(readPrefs()).toEqual({ hidden: ['units'] })
  })

  it('does not keep the profile or the unticked capabilities, even if an older value holds them', () => {
    store.set(PREFS_KEY, JSON.stringify({ base: 'topo', profile: 'full', off: ['ownUnits'] }))
    expect(readPrefs()).toEqual({ base: 'topo' })
    writePrefs({ hidden: ['front'] })
    expect(JSON.parse(store.get(PREFS_KEY)!)).toEqual({ base: 'topo', hidden: ['front'] })
  })

  it('recovers from unreadable JSON on the next write', () => {
    store.set(PREFS_KEY, '{not json')
    writePrefs({ base: 'streets' })
    expect(readPrefs()).toEqual({ base: 'streets' })
  })

  it('breaks nothing when localStorage is unavailable (private mode)', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    })
    expect(readPrefs()).toEqual({})
    expect(() => writePrefs({ base: 'topo' })).not.toThrow()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    })
  })
})

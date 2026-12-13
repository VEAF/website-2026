import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOSS_WINDOWS,
  MARKPOINTS_KEY,
  PREFS_KEY,
  readMarkpoints,
  readPrefs,
  toolSettings,
  writeMarkpoints,
  writePrefs,
} from '@/utils/campaignPrefs'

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

describe('tool settings (same key)', () => {
  beforeEach(() => store.clear())

  it('keeps the coordinate format, the cruise speed, the distance unit and the language', () => {
    writePrefs({ coordFormat: 'ddm', speed: 420, unit: 'km', locale: 'en' })
    expect(readPrefs()).toEqual({ coordFormat: 'ddm', speed: 420, unit: 'km', locale: 'en' })
  })

  it('drops a value it does not know, and a speed that is not a positive number', () => {
    store.set(PREFS_KEY, JSON.stringify({ coordFormat: 'utm', speed: -5, unit: 'mi', locale: 'de' }))
    expect(readPrefs()).toEqual({})
    store.set(PREFS_KEY, JSON.stringify({ speed: '300' }))
    expect(readPrefs()).toEqual({})
  })

  it('gives the defaults of the old SITAC: DMS, 250 kt, nautical miles', () => {
    expect(toolSettings({})).toEqual({ coordFormat: 'dms', speed: 250, unit: 'nm' })
    expect(toolSettings({ speed: 480, unit: 'km' })).toEqual({ coordFormat: 'dms', speed: 480, unit: 'km' })
  })
})

describe('the losses timeline (same key)', () => {
  beforeEach(() => store.clear())

  it('keeps the position of the slider, a number of minutes or « always »', () => {
    writePrefs({ lossesSince: 60 })
    expect(readPrefs()).toEqual({ lossesSince: 60 })
    writePrefs({ lossesSince: 'always' })
    expect(readPrefs()).toEqual({ lossesSince: 'always' })
    writePrefs({ lossesSince: 0 })
    expect(readPrefs()).toEqual({ lossesSince: 0 })
  })

  it('drops a position the slider does not have', () => {
    store.set(PREFS_KEY, JSON.stringify({ lossesSince: 45 }))
    expect(readPrefs()).toEqual({})
    store.set(PREFS_KEY, JSON.stringify({ lossesSince: 'never' }))
    expect(readPrefs()).toEqual({})
  })

  it('runs from none to always', () => {
    expect(LOSS_WINDOWS[0]).toBe(0)
    expect(LOSS_WINDOWS[LOSS_WINDOWS.length - 1]).toBe('always')
  })
})

describe('markpoints (one key, by campaign)', () => {
  beforeEach(() => store.clear())

  it('keeps each campaign its own markpoints', () => {
    writeMarkpoints('a@x', [{ lat: 36, lon: 37, label: 'IP' }])
    writeMarkpoints('b@y', [{ lat: 35, lon: 36, label: 'Cible' }])
    expect(readMarkpoints('a@x')).toEqual([{ lat: 36, lon: 37, label: 'IP' }])
    expect(readMarkpoints('b@y')).toEqual([{ lat: 35, lon: 36, label: 'Cible' }])
    expect([...store.keys()]).toEqual([MARKPOINTS_KEY])
  })

  it('removes the campaign entry when its list is empty', () => {
    writeMarkpoints('a@x', [{ lat: 36, lon: 37, label: 'IP' }])
    writeMarkpoints('a@x', [])
    expect(JSON.parse(store.get(MARKPOINTS_KEY)!)).toEqual({})
  })

  it('skips a malformed markpoint and reads unreadable JSON as none', () => {
    store.set(MARKPOINTS_KEY, JSON.stringify({ 'a@x': [{ lat: 36, lon: 37, label: 'ok' }, { lat: 'x' }, null] }))
    expect(readMarkpoints('a@x')).toEqual([{ lat: 36, lon: 37, label: 'ok' }])
    store.set(MARKPOINTS_KEY, '{nope')
    expect(readMarkpoints('a@x')).toEqual([])
  })
})

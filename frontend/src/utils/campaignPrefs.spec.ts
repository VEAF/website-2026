import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOSS_WINDOWS,
  MAX_LAYER_OPACITY,
  MIN_LAYER_OPACITY,
  MARKPOINTS_KEY,
  PREFS_KEY,
  readLayerPrefs,
  readMarkpoints,
  readPrefs,
  toolSettings,
  writeControllerPrefs,
  writeLayerPrefs,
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

  it("keeps the controller's layers apart from those of the other profiles", () => {
    expect(readLayerPrefs(true)).toEqual({ hidden: ['territory', 'connections', 'supply'], airfields: true })
    expect(readLayerPrefs(false)).toEqual({ hidden: [] })

    writeLayerPrefs(false, { hidden: ['threats'], airfields: false })
    expect(readLayerPrefs(true)).toEqual({ hidden: ['territory', 'connections', 'supply'], airfields: true })
    writeLayerPrefs(true, { hidden: ['units'], airspaces: true })
    expect(readLayerPrefs(true)).toEqual({ hidden: ['units'], airfields: true, airspaces: true })
    expect(readLayerPrefs(false)).toEqual({ hidden: ['threats'], airfields: false })
  })

  it("keeps the controller's profile and radar, and drops what it cannot read of them", () => {
    writeControllerPrefs({ profile: 'advanced' })
    writeControllerPrefs({ radar: false })
    writePrefs({ base: 'topo' })
    expect(readPrefs()).toEqual({ base: 'topo', controller: { profile: 'advanced', radar: false } })
    store.set(PREFS_KEY, JSON.stringify({ controller: { profile: 'boss', radar: 'yes', hidden: 'all', airfields: 1 } }))
    expect(readPrefs()).toEqual({ controller: {} })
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

  it("keeps DCS's answer with a markpoint only whole, and the site's mark as it is (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION)", () => {
    store.set(
      MARKPOINTS_KEY,
      JSON.stringify({
        'a@x': [
          { lat: 36, lon: 37, label: 'dcs', source: 'dcs', elevation: 384, mgrs: '37S BV 1 2', extra: 1 },
          { lat: 36, lon: 37, label: 'no mgrs', source: 'dcs', elevation: 12 },
          { lat: 36, lon: 37, label: 'broken', source: 'dcs', elevation: 'high', mgrs: '37S BV 1 2' },
          { lat: 36, lon: 37, label: 'site', source: 'site', elevation: 5 },
          { lat: 36, lon: 37, label: 'other', source: 'moon' },
        ],
      }),
    )
    expect(readMarkpoints('a@x')).toEqual([
      { lat: 36, lon: 37, label: 'dcs', source: 'dcs', elevation: 384, mgrs: '37S BV 1 2' },
      { lat: 36, lon: 37, label: 'no mgrs', source: 'dcs', elevation: 12 },
      { lat: 36, lon: 37, label: 'broken' },
      { lat: 36, lon: 37, label: 'site', source: 'site' },
      { lat: 36, lon: 37, label: 'other' },
    ])
  })
})

describe('layer opacity preference', () => {
  beforeEach(() => store.clear())

  it('loads preferences saved before the field existed, with no opacity', () => {
    // GIVEN preferences written by an older version of the map
    store.set(PREFS_KEY, JSON.stringify({ base: 'topo', hidden: ['units'], airfields: true }))
    // WHEN they are read
    const prefs = readPrefs()
    // THEN everything else is there and no layer has an opacity
    expect(prefs).toEqual({ base: 'topo', hidden: ['units'], airfields: true })
    expect(prefs.opacity).toBeUndefined()
  })

  it('reads back the opacity of each layer, by its key', () => {
    // GIVEN two layers made lighter
    writePrefs({ opacity: { zones: 0.4, airspaces: 0.65 } })
    // WHEN another preference is written after
    writePrefs({ base: 'streets' })
    // THEN the opacities are kept beside it
    expect(readPrefs()).toEqual({ base: 'streets', opacity: { zones: 0.4, airspaces: 0.65 } })
  })

  it('keeps every opacity between the minimum and 1, and drops what is not a number', () => {
    // GIVEN a stored value hand-edited or corrupted
    store.set(PREFS_KEY, JSON.stringify({ opacity: { zones: 0, front: 7, units: 'half', bullseye: null, support: 0.5 } }))
    // WHEN it is read
    const { opacity } = readPrefs()
    // THEN out-of-range values are clamped and the others dropped
    expect(opacity).toEqual({ zones: MIN_LAYER_OPACITY, front: MAX_LAYER_OPACITY, support: 0.5 })
  })

  it('keeps a factor above 1 (a layer made denser) and an old value saved under the former 100 % bound', () => {
    // GIVEN a layer at 150 % and one saved at 40 % before the slider went above 100 %
    store.set(PREFS_KEY, JSON.stringify({ opacity: { airspaces: 1.5, zones: 0.4 } }))
    // WHEN they are read THEN both keep their meaning, unconverted
    expect(readPrefs().opacity).toEqual({ airspaces: 1.5, zones: 0.4 })
  })

  it('ignores an opacity field of the wrong shape', () => {
    store.set(PREFS_KEY, JSON.stringify({ base: 'topo', opacity: [0.5] }))
    expect(readPrefs()).toEqual({ base: 'topo' })
  })
})

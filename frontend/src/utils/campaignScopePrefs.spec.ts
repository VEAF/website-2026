import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SCOPE,
  readContactBlocks,
  readScopeSettings,
  SCOPE_BLOCKS_KEY,
  SCOPE_PREFS_KEY,
  writeContactBlocks,
  writeScopeSettings,
} from '@/utils/campaignScopePrefs'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

beforeEach(() => store.clear())

describe('the radar settings in the browser', () => {
  it('starts off, a one minute vector and a one minute trail, every block field but the type', () => {
    expect(readScopeSettings()).toEqual(DEFAULT_SCOPE)
    expect(DEFAULT_SCOPE.radar).toBe(false)
    expect(DEFAULT_SCOPE.block.full).not.toContain('type')
  })

  it('reads back what it wrote', () => {
    const settings = { ...DEFAULT_SCOPE, radar: true, vectorSeconds: 120, trailSeconds: 300, magnetic: false }
    writeScopeSettings(settings)
    expect(readScopeSettings()).toEqual(settings)
  })

  it('keeps the common setting of the contact cards, and drops a value it cannot use', () => {
    const cards = { reportDistance: 40, coordFormat: 'mgrs' as const, showCircle: true }
    writeScopeSettings({ ...DEFAULT_SCOPE, cards })
    expect(readScopeSettings().cards).toEqual(cards)
    for (const reportDistance of [0, 501, 12.5, '40'])
      expect((store.set(SCOPE_PREFS_KEY, JSON.stringify({ cards: { reportDistance, coordFormat: 'utm', showCircle: 1 } })), readScopeSettings().cards)).toEqual(
        DEFAULT_SCOPE.cards,
      )
    expect(DEFAULT_SCOPE.cards).toEqual({ reportDistance: null, coordFormat: null, showCircle: false })
  })

  it('gives the default for each field it cannot read, and keeps the others', () => {
    store.set(
      SCOPE_PREFS_KEY,
      JSON.stringify({ radar: 'yes', vectorSeconds: 45, trailSeconds: 600, fuelPercent: 150, block: { short: ['name', 'bogus'] }, filters: { mode: 'hidden', altitudeMin: -5, speedMax: 100 }, minuteMarks: false }),
    )
    const read = readScopeSettings()
    expect(read.radar).toBe(false)
    expect(read.vectorSeconds).toBe(60)
    expect(read.trailSeconds).toBe(60)
    expect(read.fuelPercent).toBe(20)
    expect(read.minuteMarks).toBe(false)
    expect(read.block).toEqual({ short: ['name'], full: DEFAULT_SCOPE.block.full })
    expect(read.filters).toMatchObject({ mode: 'hidden', altitudeMin: null, speedMax: 100 })
    store.set(SCOPE_PREFS_KEY, '{not json')
    expect(readScopeSettings()).toEqual(DEFAULT_SCOPE)
  })
})

describe('each contact own block in the browser', () => {
  it('keeps « hidden » and the own fields by unit name, and drops a malformed entry', () => {
    writeContactBlocks({ 'Viper-1-1': { mode: 'hidden' }, 'MiG-1': { mode: 'own', short: ['type'], full: ['type', 'name'] } })
    expect(readContactBlocks()).toEqual({
      'Viper-1-1': { mode: 'hidden' },
      'MiG-1': { mode: 'own', short: ['type'], full: ['name', 'type'] },
    })
    store.set(SCOPE_BLOCKS_KEY, JSON.stringify({ a: { mode: 'global' }, b: 'x', c: { mode: 'hidden' } }))
    expect(readContactBlocks()).toEqual({ c: { mode: 'hidden' } })
  })
})

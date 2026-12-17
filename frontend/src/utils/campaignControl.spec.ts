import { describe, expect, it } from 'vitest'
import {
  absentCards,
  callsignOf,
  cardSettings,
  defaultParams,
  flightsFor,
  formatCardPosition,
  identLit,
  IDENT_MIN_MS,
  latLonToMgrs,
  mode3Of,
  movedZone,
  respawnQuestion,
  zoneCentre,
} from '@/utils/campaignControl'
import type { ContactCard } from '@/types/campaignControl'

const card = (player: string, spawnedAt: number, more: Partial<ContactCard> = {}): ContactCard => ({
  player_name: player,
  spawned_at: spawnedAt,
  callsign: null,
  superseded: false,
  ...more,
})

describe('latLonToMgrs', () => {
  // Expected values from the Python `mgrs` package (the one DCSServerBot uses), 5 digits
  it.each([
    [36.1898, 37.1628, '37S CA 34806 06564'],
    [41.9, 41.85, '37T GG 36410 42601'],
    [42.2, 42.05, '38T KM 56443 76196'],
    [43.6, 39.7, '37T EJ 56497 27685'],
    [36.0, 36.0, '37S BV 29578 88111'],
    [-33.9, 151.2, '56H LH 33568 47473'],
    [60.5, 5.3, '32V KN 96817 12810'],
  ])('%s, %s is %s', (lat, lon, mgrs) => {
    expect(latLonToMgrs(lat, lon)).toBe(mgrs)
  })

  it('has no MGRS near the poles', () => {
    expect(latLonToMgrs(85, 10)).toBeNull()
  })
})

describe('formatCardPosition', () => {
  it('writes the position in the card format', () => {
    expect(formatCardPosition([41.9, 41.85], 'mgrs')).toBe('37T GG 36410 42601')
    expect(formatCardPosition([41.9, 41.85], 'ddm')).toBe("N 41°54.0000' E 041°51.0000'")
    expect(formatCardPosition([41.9, 41.85], 'dms')).toBe('N 41°54\'00.00" E 041°51\'00.00"')
  })
})

describe('cardSettings', () => {
  const NONE = { reportDistance: null, coordFormat: null, showCircle: false }
  const COMMON = { reportDistance: 40, coordFormat: 'mgrs' as const, showCircle: true }

  it('takes the aircraft type values when neither the card nor the common setting says any', () => {
    expect(cardSettings(undefined, NONE, 'F-16C_50')).toEqual({
      reportDistance: { value: 20, from: 'type' },
      coordFormat: { value: 'ddm', from: 'type' },
      showCircle: { value: false, from: 'type' },
    })
  })

  it('takes the common setting over the type, for a pilot with no card as for a card with nothing set', () => {
    const common = {
      reportDistance: { value: 40, from: 'common' },
      coordFormat: { value: 'mgrs', from: 'common' },
      showCircle: { value: true, from: 'common' },
    }
    expect(cardSettings(undefined, COMMON, 'F-16C_50')).toEqual(common)
    expect(cardSettings({ report_distance: null, coord_format: null, show_circle: null }, COMMON, 'F-16C_50')).toEqual(common)
  })

  it('keeps what was set by hand over both, a circle switched off included', () => {
    expect(cardSettings({ report_distance: 15, coord_format: 'dms', show_circle: false }, COMMON, 'F-16C_50')).toEqual({
      reportDistance: { value: 15, from: 'card' },
      coordFormat: { value: 'dms', from: 'card' },
      showCircle: { value: false, from: 'card' },
    })
  })

  it('decides each setting on its own', () => {
    const read = cardSettings({ report_distance: 15 }, { ...NONE, coordFormat: 'mgrs' }, 'F-16C_50')
    expect([read.reportDistance.from, read.coordFormat.from, read.showCircle.from]).toEqual(['card', 'common', 'type'])
  })
})

describe('defaultParams', () => {
  it('gives the A-10 and the AH-64 MGRS, the F-16 and the F/A-18 degrees and decimal minutes', () => {
    expect(defaultParams('A-10C_2').coordFormat).toBe('mgrs')
    expect(defaultParams('AH-64D_BLK_II').coordFormat).toBe('mgrs')
    expect(defaultParams('F-16C_50').coordFormat).toBe('ddm')
    expect(defaultParams('FA-18C_hornet').coordFormat).toBe('ddm')
  })

  it('falls back on degrees, minutes, seconds for an aircraft the table does not know', () => {
    expect(defaultParams('Yak-52')).toEqual({ reportDistance: 20, coordFormat: 'dms' })
    expect(defaultParams(undefined)).toEqual({ reportDistance: 20, coordFormat: 'dms' })
  })
})

describe('flightsFor', () => {
  it('offers the flights given to the type first', () => {
    const flights = [
      { id: 1, name: 'Archer', position: 1, aircraft_types: [] },
      { id: 2, name: 'Viper', position: 2, aircraft_types: ['F-16C_50'] },
      { id: 3, name: 'Hawg', position: 3, aircraft_types: ['A-10C_2'] },
    ]
    expect(flightsFor(flights, 'F-16C_50').map((f) => f.name)).toEqual(['Viper', 'Archer', 'Hawg'])
    expect(flightsFor(flights, undefined).map((f) => f.name)).toEqual(['Archer', 'Viper', 'Hawg'])
  })
})

describe('callsignOf', () => {
  const cards = [card('Zip', 120, { callsign: 'Archer 1-1' }), card('Zip', 900, { callsign: 'Viper 2-1' })]

  it('reads the callsign of this spawn', () => {
    expect(callsignOf(cards, 'Zip', 120)).toBe('Archer 1-1')
    expect(callsignOf(cards, 'Zip', 1500)).toBeNull()
  })

  it('reads the latest card when no spawn is known (an ejected pilot)', () => {
    expect(callsignOf(cards, 'Zip', undefined)).toBe('Viper 2-1')
  })
})

describe('respawnQuestion', () => {
  it('asks about the latest earlier card nobody answered for', () => {
    const cards = [card('Zip', 60), card('Zip', 120)]
    expect(respawnQuestion(cards, 'Zip', 900)?.spawned_at).toBe(120)
  })

  it('asks no more once answered, unless the reader still holds notes on it', () => {
    expect(respawnQuestion([card('Zip', 120, { superseded: true })], 'Zip', 900)).toBeNull()
    expect(respawnQuestion([card('Zip', 120, { superseded: true, note: 'x' })], 'Zip', 900)?.spawned_at).toBe(120)
  })

  it('asks nothing for the first spawn or an unknown spawn', () => {
    expect(respawnQuestion([card('Zip', 120)], 'Zip', 120)).toBeNull()
    expect(respawnQuestion([card('Zip', 120)], 'Zip', undefined)).toBeNull()
  })
})

describe('absentCards', () => {
  it('keeps the latest card of a pilot who left, not of one in flight', () => {
    const cards = [card('Zip', 60), card('Zip', 120), card('Bob', 300), card('Old', 10, { superseded: true })]
    expect(absentCards(cards, [{ player: 'Bob', spawnedAt: 300 }]).map((c) => [c.player_name, c.spawned_at])).toEqual([
      ['Zip', 120],
    ])
  })

  it('does not grey a pilot who respawned: the respawn question takes the card', () => {
    expect(absentCards([card('Zip', 120)], [{ player: 'Zip', spawnedAt: 900 }])).toEqual([])
  })
})

describe('identLit', () => {
  it('lights a contact while it squawks IDENT and for 5 s at least', () => {
    const seen = new Map<string, number>()
    expect(identLit(seen, [{ id: 'a', iff: { ident: true } }], 1000)).toEqual(new Set(['a']))
    // the next tick lost IDENT: still lit
    expect(identLit(seen, [{ id: 'a', iff: { ident: false } }], 2000)).toEqual(new Set(['a']))
    // 5 s after the last IDENT seen: off
    expect(identLit(seen, [{ id: 'a', iff: { ident: false } }], 1000 + IDENT_MIN_MS)).toEqual(new Set())
    expect(seen.size).toBe(0)
  })

  it('keeps lit a long IDENT', () => {
    const seen = new Map<string, number>()
    for (let now = 0; now <= 20000; now += 1000) identLit(seen, [{ id: 'a', iff: { ident: true } }], now)
    expect(identLit(seen, [{ id: 'a', iff: { ident: true } }], 21000)).toEqual(new Set(['a']))
  })

  it('lights nothing without a transponder', () => {
    expect(identLit(new Map(), [{ id: 'a' }, { id: 'b', iff: null }], 0)).toEqual(new Set())
  })
})

describe('mode3Of', () => {
  it('reads the mode 3 code', () => {
    expect(mode3Of({ mode3: '4201' })).toBe('4201')
    expect(mode3Of({ mode3: null })).toBeNull()
    expect(mode3Of(undefined)).toBeNull()
  })
})

describe('movedZone', () => {
  it('moves a circle by its centre and keeps its radius', () => {
    expect(movedZone({ center: [42, 41], radius_m: 9000 }, [43, 40])).toEqual({ center: [43, 40], radius_m: 9000 })
  })

  it('moves a polygon by its average corner and keeps its shape', () => {
    const moved = movedZone({ points: [[0, 0], [0, 2], [2, 2], [2, 0]] }, [11, 21])
    expect(moved.points).toEqual([[10, 20], [10, 22], [12, 22], [12, 20]])
    expect(zoneCentre(moved)).toEqual([11, 21])
  })
})

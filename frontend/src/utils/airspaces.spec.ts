import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CONTROLLED_COLOR,
  CROSS_HATCH,
  HAZARD_COLOR,
  SINGLE_HATCH,
  airspaceAttribution,
  airspaceCardLines,
  airspaceStyle,
  airspacesAt,
  clearAirspaceCache,
  formatLimit,
  insidePolygon,
  loadAirspaces,
  polygonArea,
} from './airspaces'
import { SIDE_COLORS } from './campaign'
import { AIRSPACES } from './fixtures/airspaces'
import { airspaceEn, airspaceFr } from '@/composables/campaignAirspaceMessages'

const translator = (dictionary: Record<string, string>) => (key: string, params: Record<string, string | number> = {}) =>
  (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
const fr = translator(airspaceFr)
const en = translator(airspaceEn)
const [, CTR, RESTRICTED] = AIRSPACES.airspaces

describe('loadAirspaces', () => {
  beforeEach(() => clearAirspaceCache())

  it('fetches the theatre file once and keeps it', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(AIRSPACES) })
    expect(await loadAirspaces('Caucasus', fetcher)).toEqual(AIRSPACES)
    expect(await loadAirspaces('Caucasus', fetcher)).toEqual(AIRSPACES)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('/airspaces/airspaces-Caucasus.json')
  })

  it('gives null for a theatre the site has no file for, a file of another shape, or a strange name', async () => {
    expect(await loadAirspaces('Normandy', vi.fn().mockResolvedValue({ ok: false }))).toBeNull()
    const airfields = { theatre: 'Syria', airfields: [] }
    expect(await loadAirspaces('Syria', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(airfields) }))).toBeNull()
    expect(await loadAirspaces('Kola', vi.fn().mockRejectedValue(new Error('offline')))).toBeNull()
    const fetcher = vi.fn()
    expect(await loadAirspaces('../secret', fetcher)).toBeNull()
    expect(await loadAirspaces(null, fetcher)).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('formatLimit', () => {
  it('reads a limit as a controller reads it, in French and in English', () => {
    expect(formatLimit({ value: 0, unit: 'ft', ref: 'GND' }, fr)).toBe('SOL')
    expect(formatLimit({ value: 0, unit: 'ft', ref: 'GND' }, en)).toBe('GND')
    expect(formatLimit({ value: 1500, unit: 'ft', ref: 'GND' }, fr)).toBe('1500 ft sol')
    expect(formatLimit({ value: 1500, unit: 'ft', ref: 'GND' }, en)).toBe('1500 ft AGL')
    expect(formatLimit({ value: 95, unit: 'FL', ref: 'STD' }, fr)).toBe('FL95')
    expect(formatLimit({ value: 5000, unit: 'ft', ref: 'MSL' }, fr)).toBe('5000 ft MSL')
    expect(formatLimit({ value: 0, unit: 'ft', ref: 'UNL' }, fr)).toBe('illimité')
    expect(formatLimit(null, fr)).toBe('?')
  })
})

describe('airspaceCardLines', () => {
  it('gives the name, type and class, limits, frequencies and source', () => {
    expect(airspaceCardLines(CTR, AIRSPACES, fr)).toEqual([
      'KUTAISI CTR · CTR classe D',
      'Plancher SOL, plafond 5000 ft MSL',
      'Fréquences : KUTAISI TOWER 118.100',
      'Source : openAIP, 2026-12-14',
    ])
  })

  it('leaves out what a zone does not have, and gives its remarks', () => {
    expect(airspaceCardLines(RESTRICTED, AIRSPACES, en)).toEqual([
      'UG R-1 · R',
      'Floor GND, ceiling unlimited',
      'Active by NOTAM',
      'Source: openAIP, 2026-12-14',
    ])
  })
})

describe('airspaceAttribution', () => {
  it('credits each source the zones use, once', () => {
    expect(airspaceAttribution(AIRSPACES)).toBe('Espaces aériens : openAIP (CC BY-NC 4.0)')
    const both = {
      ...AIRSPACES,
      sources: { ...AIRSPACES.sources, aip: { name: 'AIP Syrie', attribution: 'CTR syriennes : AIP Syrie (GACA)' } },
      airspaces: [...AIRSPACES.airspaces, { ...CTR, name: 'ALEPPO CTR', source: 'aip' }],
    }
    expect(airspaceAttribution(both)).toBe('Espaces aériens : openAIP (CC BY-NC 4.0) · CTR syriennes : AIP Syrie (GACA)')
  })
})

describe('airspacesAt', () => {
  it('finds every zone stacked at a point, the smallest first', () => {
    expect(airspacesAt(AIRSPACES, [42.2, 42.5]).map((a) => a.name)).toEqual(['KUTAISI CTR', 'KUTAISI TMA'])
    expect(airspacesAt(AIRSPACES, [42.45, 42.9]).map((a) => a.name)).toEqual(['KUTAISI TMA'])
    expect(airspacesAt(AIRSPACES, [40, 40])).toEqual([])
  })

  it('tells inside from outside a concave outline', () => {
    const notch: [number, number][] = [
      [0, 0],
      [0, 3],
      [3, 3],
      [3, 2],
      [1, 2],
      [1, 1],
      [3, 1],
      [3, 0],
    ]
    expect(insidePolygon([0.5, 1.5], notch)).toBe(true)
    expect(insidePolygon([2, 1.5], notch)).toBe(false)
    expect(polygonArea(notch)).toBe(7)
  })
})

describe('airspaceStyle', () => {
  it('draws the controlled zones in one green, the line telling them apart, whatever their class', () => {
    const [ctr, atz, tma] = (['CTR', 'ATZ', 'TMA'] as const).map((type) => airspaceStyle({ type }))
    expect(new Set([ctr.color, atz.color, tma.color])).toEqual(new Set([CONTROLLED_COLOR]))
    expect(new Set([ctr.dashArray, atz.dashArray, tma.dashArray]).size).toBe(3)
    expect(ctr.dashArray).toBeUndefined()
    expect(tma.fillOpacity).toBe(0)
    expect(airspaceStyle(CTR)).toEqual(ctr)
  })

  it('draws the prohibited, restricted and danger areas in one orange, told apart by the line and the hatching', () => {
    const [p, r, dng] = (['P', 'R', 'D'] as const).map((type) => airspaceStyle({ type }))
    expect(new Set([p.color, r.color, dng.color])).toEqual(new Set([HAZARD_COLOR]))
    expect(p.fillColor).toBe(`url(#${CROSS_HATCH})`)
    expect(r.fillColor).toBe(`url(#${SINGLE_HATCH})`)
    expect(p.weight).toBeGreaterThan(r.weight)
    expect(dng.dashArray).toBeDefined()
    expect(dng.fillColor).toBe(HAZARD_COLOR)
  })

  it("uses neither side's colour, for any type", () => {
    for (const type of ['CTR', 'MCTR', 'ATZ', 'MATZ', 'TMA', 'CTA', 'P', 'R', 'D', 'TRA', 'TSA'] as const)
      expect([SIDE_COLORS.blue, SIDE_COLORS.red]).not.toContain(airspaceStyle({ type } as never).color)
  })
})

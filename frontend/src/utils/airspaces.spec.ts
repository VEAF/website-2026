import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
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
import { AIRSPACES } from './fixtures/airspaces'
import { airspaceEn, airspaceFr } from '@/composables/campaignAirspaceMessages'

const translator = (dictionary: Record<string, string>) => (key: string, params: Record<string, string | number> = {}) =>
  (dictionary[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))
const fr = translator(airspaceFr)
const en = translator(airspaceEn)
const [TMA, CTR, RESTRICTED] = AIRSPACES.airspaces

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
  it('outlines the controlled zones in their class colour: CTR solid, TMA dashed, unfilled', () => {
    const ctr = airspaceStyle(CTR)
    const tma = airspaceStyle(TMA)
    expect(ctr.dashArray).toBeUndefined()
    expect(tma.dashArray).toBeDefined()
    expect(tma.fillOpacity).toBe(0)
    expect(ctr.color).not.toBe(tma.color) // class D and class C
    expect(airspaceStyle({ type: 'CTR', class: 'D' }).color).toBe(ctr.color)
    expect(airspaceStyle({ type: 'ATZ', class: null }).dashArray).toBeDefined()
  })

  it('tints the restricted, prohibited and danger areas, each its own colour', () => {
    const styles = (['R', 'P', 'D', 'TRA'] as const).map((type) => airspaceStyle({ type, class: null }))
    expect(styles.every((s) => s.fillOpacity > 0)).toBe(true)
    expect(new Set(styles.map((s) => s.color)).size).toBe(4)
    expect(airspaceStyle({ type: 'P', class: null }).fillOpacity).toBeGreaterThan(airspaceStyle({ type: 'R', class: null }).fillOpacity)
  })
})

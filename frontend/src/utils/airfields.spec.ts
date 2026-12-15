import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ILS_TICKS_NM,
  airfieldAt,
  airfieldCardLines,
  bearing,
  clearAirfieldCache,
  destination,
  distance,
  ilsCenterline,
  loadAirfields,
  runwayNumberPlace,
  runwayOutline,
  shownFromAfar,
  type Airfield,
  type AirfieldFile,
} from './airfields'
import { BATUMI } from './fixtures/airfields'
import { airfieldEn } from '@/composables/campaignAirfieldMessages'

const t = (key: string, params: Record<string, string | number> = {}) =>
  ((airfieldEn as Record<string, string>)[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''))

describe('loadAirfields', () => {
  beforeEach(() => clearAirfieldCache())

  it('fetches the theatre file once and keeps it', async () => {
    const file: AirfieldFile = { theatre: 'Caucasus', airfields: [BATUMI] }
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(file) })

    expect(await loadAirfields('Caucasus', fetcher)).toEqual(file)
    expect(await loadAirfields('Caucasus', fetcher)).toEqual(file)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('/airfields/airfields-Caucasus.json')
  })

  it('gives null for a theatre the site has no file for, or a file it cannot read', async () => {
    expect(await loadAirfields('Kola', vi.fn().mockResolvedValue({ ok: false }))).toBeNull()
    expect(await loadAirfields('Iraq', vi.fn().mockRejectedValue(new Error('offline')))).toBeNull()
    expect(await loadAirfields('Nevada', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({}) }))).toBeNull()
  })

  it('asks nothing for a missing theatre or a name that is not one', async () => {
    const fetcher = vi.fn()
    expect(await loadAirfields(null, fetcher)).toBeNull()
    expect(await loadAirfields('../secret', fetcher)).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('geometry', () => {
  it('goes a distance along a bearing and comes back', () => {
    const to = destination([41.6, 41.6], 131.4, 18520)
    expect(distance([41.6, 41.6], to)).toBeCloseTo(18520, 0)
    expect(bearing([41.6, 41.6], to)).toBeCloseTo(131.4, 1)
  })

  it('lays a runway outline as wide as the runway, along its ends', () => {
    const outline = runwayOutline(BATUMI.runways![0])
    expect(outline).toHaveLength(4)
    expect(distance(outline[0], outline[3])).toBeCloseTo(60, 0)
    expect(distance(outline[0], outline[1])).toBeCloseTo(distance([41.6187, 41.5852], [41.6027, 41.6077]), 0)
  })

  it('writes a runway number before its threshold, on the approach side', () => {
    const place = runwayNumberPlace(BATUMI.runways![0], 0)
    const threshold: [number, number] = [41.6187, 41.5852]
    expect(distance(place, threshold)).toBeCloseTo(120, 0)
    // runway 13 is landed on 131°: its approach side is to the north-west
    expect(bearing(threshold, place)).toBeCloseTo(bearing([41.6027, 41.6077], threshold), 0)
  })
})

describe('ilsCenterline', () => {
  it('runs 10 NM from the threshold against the landing course, with a tick every 2 NM', () => {
    const centreline = ilsCenterline(BATUMI.ils![0])!
    const [from, to] = centreline.line
    expect(from).toEqual([41.6187, 41.5852])
    expect(distance(from, to)).toBeCloseTo(18520, 0)
    expect(bearing(from, to)).toBeCloseTo((131.4 + 180) % 360, 0)
    expect(centreline.ticks).toHaveLength(ILS_TICKS_NM.length)
    // each tick crosses the line at its distance
    const [a, b] = centreline.ticks[0]
    const middle: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    expect(distance(from, middle)).toBeCloseTo(2 * 1852, -1)
  })

  it('draws nothing for an ILS whose file gives no threshold', () => {
    expect(ilsCenterline({ freq: 109.75, callsign: 'IKS', course: 74 })).toBeNull()
  })
})

describe('airfieldAt', () => {
  const other: Airfield = { ...BATUMI, id: 23, name: 'Kobuleti', lat: 41.93, lon: 41.86 }

  it('finds the airfield a zone stands on, within 5 km', () => {
    expect(airfieldAt([other, BATUMI], [41.61, 41.61])?.name).toBe('Batumi')
  })

  it('finds none when no airfield is that close', () => {
    expect(airfieldAt([other, BATUMI], [42.5, 42.5])).toBeNull()
  })
})

describe('airfieldCardLines', () => {
  it('gives the elevation, runways, frequencies, TACAN and ILS', () => {
    expect(airfieldCardLines(BATUMI, t)).toEqual([
      'Field elevation: 33 ft (10 m)',
      'Runway 13/31: 7874 ft (2400 m) × 60 m',
      'Frequencies: UHF 260.000 · VHF 131.000 · FM 40.400',
      'TACAN: 16X',
      'ILS 13: 110.30 MHz, ILU, course 131° true',
    ])
  })

  it('leaves out what the file does not carry, and the elevation when asked', () => {
    const bare: Airfield = { id: 1, name: 'Strip', lat: 0, lon: 0, elevation: 100, parking: [] }
    expect(airfieldCardLines(bare, t, false)).toEqual([])
    const ils: Airfield = { ...bare, ils: [{ freq: 108.9, callsign: 'IXX', course: 0.2 }] }
    expect(airfieldCardLines(ils, t, false)).toEqual(['ILS: 108.90 MHz, IXX, course 360° true'])
  })
})

describe('shownFromAfar', () => {
  const field: Airfield = { id: 1, name: 'Nicosia', lat: 35, lon: 33, parking: [] }
  const runways: Airfield['runways'] = [{ ends: [{ number: '09', lat: 35, lon: 33 }, { number: '27', lat: 35, lon: 33.02 }], length: 1800, width: 45 }]

  it('keeps a field with no runway for a closer zoom, unless a side holds it', () => {
    const shown = shownFromAfar({ theatre: 'Syria', airfields: [field, { ...field, runways }] })
    expect(shown({ ...field, runways }, 'neutral')).toBe(true)
    expect([shown(field, 'neutral'), shown(field, undefined)]).toEqual([false, false])
    expect([shown(field, 'blue'), shown(field, 'red')]).toEqual([true, true])
  })

  it('shows every field of a theatre whose runways are not captured', () => {
    expect(shownFromAfar({ theatre: 'Kola', airfields: [field] })(field, 'neutral')).toBe(true)
  })
})

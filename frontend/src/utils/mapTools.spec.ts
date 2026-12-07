import { describe, expect, it } from 'vitest'
import {
  bearingDegrees,
  cardinal,
  distanceMeters,
  flightMinutes,
  formatCoordinates,
  formatDdm,
  formatDecimal,
  formatDistance,
  formatFlightTime,
  rulerLegs,
} from '@/utils/mapTools'

// Reference values: the old SITAC's `coords.js` (VEAF/foothold-sitac) run on the same points, 2026-12-07
const ALEPPO: [number, number] = [36.1898, 37.1628]
const BASSEL: [number, number] = [35.4167, 35.9487]
const INCIRLIK: [number, number] = [37.0021, 35.4259]
const HAMA: [number, number] = [35.1179, 36.7111]

describe('distance and bearing (as the old SITAC)', () => {
  it('gives the old SITAC distance, haversine on a 6371 km sphere', () => {
    expect(distanceMeters(ALEPPO, BASSEL)).toBeCloseTo(139203.12749049912, 3)
    expect(distanceMeters(INCIRLIK, HAMA)).toBeCloseTo(239246.77182569323, 3)
  })

  it('gives the old SITAC initial true bearing, 0 to 360', () => {
    expect(bearingDegrees(ALEPPO, BASSEL)).toBeCloseTo(232.2197212195061, 6)
    expect(bearingDegrees(INCIRLIK, HAMA)).toBeCloseTo(150.74702128915078, 6)
    expect(bearingDegrees([0, 0], [1, 0])).toBe(0)
    expect(bearingDegrees([0, 1], [0, 0])).toBe(270)
  })

  it('names the cardinal point of a bearing on 16 points', () => {
    expect(cardinal(232.2)).toBe('SW')
    expect(cardinal(150.7)).toBe('SSE')
    expect(cardinal(359)).toBe('N')
  })

  it('gives the flight time at a speed in knots, rounded to the minute', () => {
    expect(flightMinutes(139203.12749049912, 250)).toBe(18)
    expect(flightMinutes(139203.12749049912, 420)).toBe(11)
    expect(flightMinutes(239246.77182569323, 250)).toBe(31)
    expect(flightMinutes(239246.77182569323, 420)).toBe(18)
    expect(flightMinutes(1000, 0)).toBeNull() // no speed, no time
  })

  it('writes a flight time in minutes, then hours', () => {
    expect(formatFlightTime(18)).toBe('18 min')
    expect(formatFlightTime(125)).toBe('2 h 05')
    expect(formatFlightTime(null)).toBe('—')
  })

  it('writes a distance in the unit chosen first, the other one after', () => {
    expect(formatDistance(139203.12749049912, 'km')).toBe('139.2 km · 75.2 NM')
    expect(formatDistance(139203.12749049912, 'nm')).toBe('75.2 NM · 139.2 km')
  })
})

describe('coordinate formats', () => {
  it('writes DDM as the old SITAC, with a space after the hemisphere as the DMS of the site', () => {
    expect(formatDdm(36.1898, 37.1628)).toBe(`N 36°11.3880' E 037°09.7680'`)
    expect(formatDdm(-33.865, -151.2094)).toBe(`S 33°51.9000' W 151°12.5640'`)
  })

  it('writes a tiny negative that rounds to zero as N or E, as the DMS does', () => {
    expect(formatDdm(-1e-9, -1e-9)).toBe(`N 00°00.0000' E 000°00.0000'`)
    expect(formatDecimal(-1e-9, -1e-9)).toBe('N 00.000000° E 000.000000°')
    expect(formatDecimal(0, -0.0000006)).toBe('N 00.000000° W 000.000001°')
  })

  it('carries a minute that rounds up to 60 into the degree', () => {
    expect(formatDdm(36.99999999, 37)).toBe(`N 37°00.0000' E 037°00.0000'`)
  })

  it('writes decimal degrees to six places, two and three digits of degrees (the old SITAC padded one too many)', () => {
    expect(formatDecimal(36.1898, 37.1628)).toBe('N 36.189800° E 037.162800°')
    expect(formatDecimal(-33.865, -151.2094)).toBe('S 33.865000° W 151.209400°')
  })

  it('picks the format of the settings', () => {
    expect(formatCoordinates(36.1898, 37.1628, 'dms')).toBe(`N 36°11'23.28" E 037°09'46.08"`)
    expect(formatCoordinates(36.1898, 37.1628, 'ddm')).toBe(`N 36°11.3880' E 037°09.7680'`)
    expect(formatCoordinates(36.1898, 37.1628, 'decimal')).toBe('N 36.189800° E 037.162800°')
  })
})

describe('rulerLegs', () => {
  it('measures each leg and the total along the clicked points', () => {
    const { legs, total } = rulerLegs([ALEPPO, BASSEL, HAMA], 250)
    expect(legs).toHaveLength(2)
    expect(legs[0].meters).toBeCloseTo(139203.127, 2)
    expect(legs[0].bearing).toBeCloseTo(232.22, 2)
    expect(legs[0].minutes).toBe(18)
    expect(total.meters).toBeCloseTo(legs[0].meters + legs[1].meters, 6)
    expect(total.minutes).toBe(flightMinutes(total.meters, 250))
  })

  it('has no leg with fewer than two points', () => {
    expect(rulerLegs([ALEPPO], 250)).toEqual({ legs: [], total: { meters: 0, minutes: 0 } })
    expect(rulerLegs([], 250).legs).toEqual([])
  })
})

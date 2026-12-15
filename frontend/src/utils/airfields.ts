// Airfield diagrams of a theatre (VMCT FEAT-SITAC-AIRFIELD-DIAGRAMS): the files `veaf-build airfield-diagrams`
// writes from DCS's own data, served from `public/airfields/`. This module loads them and does their geometry;
// `airfieldsLayer.ts` draws them on the map. No live call: an airfield does not move.
import type { LatLon } from '@/types/campaign'

export interface RunwayEnd {
  number: string
  lat: number
  lon: number
}

export interface Runway {
  ends: [RunwayEnd, RunwayEnd]
  length: number // metres
  width: number // metres
}

export interface Ils {
  freq: number // MHz
  callsign: string
  course: number // true degrees, the landing course
  runway?: string
  threshold?: LatLon // where the extended centreline starts; absent: none is drawn
}

export interface Airfield {
  id: number
  name: string
  lat: number
  lon: number
  elevation?: number // metres
  runways?: Runway[] // absent: the theatre's runways are not captured yet
  parking: [number, number, number][] // lat, lon, DCS Term_Type
  freqs?: { uhf?: number; vhf?: number; fm?: number }
  tacan?: string
  ils?: Ils[]
}

export interface AirfieldFile {
  theatre: string
  airfields: Airfield[]
}

// Below this zoom a runway is a few pixels: nothing is drawn. The parking stands, by the hundred on a large field,
// wait for a closer zoom.
export const AIRFIELDS_MIN_ZOOM = 10
export const PARKING_MIN_ZOOM = 13

/**
 * Whether a server's map shows a field from afar, below AIRFIELDS_MIN_ZOOM: one a side holds, or one with a runway. The
 * others are mostly helipads (144 of Syria's 225 fields on an Open Training), shown from that zoom on. A theatre whose
 * runways are not captured (Kola, Iraq, Nevada) cannot tell them apart: all its fields are shown.
 */
export function shownFromAfar(file: AirfieldFile): (airfield: Airfield, side: string | undefined) => boolean {
  const captured = file.airfields.some((a) => a.runways?.length)
  return (airfield, side) => !captured || !!airfield.runways?.length || side === 'blue' || side === 'red'
}
// the extended centreline of an ILS and its ticks, in nautical miles
export const ILS_LENGTH_NM = 10
export const ILS_TICKS_NM = [2, 4, 6, 8, 10]
const NAUTICAL_MILE = 1852
const EARTH_RADIUS = 6371008.8

const cache = new Map<string, Promise<AirfieldFile | null>>()

/** The theatre's airfield file, fetched once per page; null when the site has none for it (or it cannot be read). */
export function loadAirfields(theatre: string | null | undefined, fetcher: typeof fetch = fetch): Promise<AirfieldFile | null> {
  if (!theatre || !/^[A-Za-z0-9]+$/.test(theatre)) return Promise.resolve(null)
  let pending = cache.get(theatre)
  if (!pending) {
    pending = fetcher(`/airfields/airfields-${theatre}.json`)
      .then((response) => (response.ok ? (response.json() as Promise<AirfieldFile>) : null))
      .then((file) => (file && Array.isArray(file.airfields) ? file : null))
      .catch(() => null)
    cache.set(theatre, pending)
  }
  return pending
}

/** Forgets the fetched files (tests). */
export function clearAirfieldCache() {
  cache.clear()
}

/** The point `meters` from `from` along a true `bearing` (degrees), on a sphere. */
export function destination(from: LatLon, bearing: number, meters: number): LatLon {
  const d = meters / EARTH_RADIUS
  const b = (bearing * Math.PI) / 180
  const p1 = (from[0] * Math.PI) / 180
  const l1 = (from[1] * Math.PI) / 180
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b))
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2))
  return [(p2 * 180) / Math.PI, (l2 * 180) / Math.PI]
}

/** The true bearing from one point to another, in degrees. */
export function bearing(from: LatLon, to: LatLon): number {
  const p1 = (from[0] * Math.PI) / 180
  const p2 = (to[0] * Math.PI) / 180
  const dl = ((to[1] - from[1]) * Math.PI) / 180
  const y = Math.sin(dl) * Math.cos(p2)
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

/** A runway's outline: its four corners, its width laid across the line of its two ends. */
export function runwayOutline(runway: Runway): LatLon[] {
  const [a, b] = runway.ends.map((end) => [end.lat, end.lon] as LatLon)
  const along = bearing(a, b)
  const half = runway.width / 2
  return [
    destination(a, along - 90, half),
    destination(b, along - 90, half),
    destination(b, along + 90, half),
    destination(a, along + 90, half),
  ]
}

/** Where a runway number is written: just before its threshold, on the approach side. */
export function runwayNumberPlace(runway: Runway, index: 0 | 1): LatLon {
  const end = runway.ends[index]
  const other = runway.ends[1 - index]
  return destination([end.lat, end.lon], bearing([other.lat, other.lon], [end.lat, end.lon]), 120)
}

/** An ILS's extended centreline, from its threshold outwards against the landing course, and a tick across it at
 * each of ILS_TICKS_NM; null when the file gives no threshold. */
export function ilsCenterline(ils: Ils): { line: [LatLon, LatLon]; ticks: [LatLon, LatLon][] } | null {
  if (!ils.threshold) return null
  const outward = (ils.course + 180) % 360
  const from = ils.threshold
  const line: [LatLon, LatLon] = [from, destination(from, outward, ILS_LENGTH_NM * NAUTICAL_MILE)]
  const ticks = ILS_TICKS_NM.map((nm) => {
    const at = destination(from, outward, nm * NAUTICAL_MILE)
    // a longer tick every 4 NM, so the eye counts them
    const half = nm % 4 === 0 ? 600 : 350
    return [destination(at, outward - 90, half), destination(at, outward + 90, half)] as [LatLon, LatLon]
  })
  return { line, ticks }
}

/** The great-circle distance between two points, in metres. */
export function distance(a: LatLon, b: LatLon): number {
  const p1 = (a[0] * Math.PI) / 180
  const p2 = (b[0] * Math.PI) / 180
  const dp = p2 - p1
  const dl = ((b[1] - a[1]) * Math.PI) / 180
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** The airfield a campaign zone stands on: the nearest one within `maxMeters` of its centre, or null. */
export function airfieldAt(airfields: Airfield[], at: LatLon, maxMeters = 5000): Airfield | null {
  let best: Airfield | null = null
  let bestDistance = maxMeters
  for (const airfield of airfields) {
    const d = distance(at, [airfield.lat, airfield.lon])
    if (d <= bestDistance) {
      best = airfield
      bestDistance = d
    }
  }
  return best
}

type Translate = (key: string, params?: Record<string, string | number>) => string

const mhz = (value: number) => value.toFixed(3)

/** An airfield's card, line by line (its name is the caller's title): elevation, runways, frequencies, TACAN, ILS.
 * A line the file does not carry is left out; `withElevation` false leaves out the elevation (a campaign zone's
 * popup already gives the terrain's). */
export function airfieldCardLines(airfield: Airfield, t: Translate, withElevation = true): string[] {
  const lines: string[] = []
  if (withElevation && typeof airfield.elevation === 'number')
    lines.push(t('airfield.elevation', { ft: Math.round(airfield.elevation * 3.28084), m: airfield.elevation }))
  for (const runway of airfield.runways ?? [])
    lines.push(
      t('airfield.runway', {
        numbers: runway.ends.map((end) => end.number).join('/'),
        ft: Math.round(runway.length * 3.28084),
        m: runway.length,
        width: runway.width,
      }),
    )
  const freqs = airfield.freqs ?? {}
  const bands = (['uhf', 'vhf', 'fm'] as const)
    .filter((band) => typeof freqs[band] === 'number')
    .map((band) => `${band.toUpperCase()} ${mhz(freqs[band] as number)}`)
  if (bands.length) lines.push(t('airfield.freqs', { freqs: bands.join(' · ') }))
  if (airfield.tacan) lines.push(t('airfield.tacan', { channel: airfield.tacan }))
  for (const ils of airfield.ils ?? []) lines.push(ilsLine(ils, t))
  return lines
}

/** One ILS in a line: runway, frequency, callsign and true landing course. */
export function ilsLine(ils: Ils, t: Translate): string {
  return t(ils.runway ? 'airfield.ils' : 'airfield.ilsNoRunway', {
    runway: ils.runway ?? '',
    freq: ils.freq.toFixed(2),
    callsign: ils.callsign,
    course: String(Math.round(ils.course) % 360 || 360).padStart(3, '0'),
  })
}

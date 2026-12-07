// The computations of the map tools (ruler, cursor readout): pure functions, the old SITAC's own formulas
// (VEAF/foothold-sitac `coords.js`) so both give the same figures on the same points.
import { formatDms } from '@/utils/coordinates'
import type { LatLon } from '@/types/campaign'

export type CoordFormat = 'dms' | 'ddm' | 'decimal'
export const COORD_FORMATS: CoordFormat[] = ['dms', 'ddm', 'decimal']
export type DistanceUnit = 'nm' | 'km'
export const DISTANCE_UNITS: DistanceUnit[] = ['nm', 'km']

const EARTH_RADIUS = 6371000 // metres, as the old SITAC
const NAUTICAL_MILE = 1852 // metres
const rad = (deg: number) => (deg * Math.PI) / 180

/** Great-circle distance in metres (haversine). */
export function distanceMeters(a: LatLon, b: LatLon): number {
  const dLat = rad(b[0] - a[0])
  const dLon = rad(b[1] - a[1])
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2
  return EARTH_RADIUS * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

/** Initial true bearing from `a` to `b`, in degrees from 0 to 360 (not magnetic). */
export function bearingDegrees(a: LatLon, b: LatLon): number {
  const dLon = rad(b[1] - a[1])
  const y = Math.sin(dLon) * Math.cos(rad(b[0]))
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(dLon)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

const CARDINALS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW']

/** The nearest of the 16 cardinal points. */
export function cardinal(bearing: number): string {
  return CARDINALS[Math.round(bearing / 22.5) % 16]
}

/** Minutes to fly `meters` at `knots`, rounded; null without a positive speed. */
export function flightMinutes(meters: number, knots: number): number | null {
  if (!(knots > 0)) return null
  return Math.round((meters / NAUTICAL_MILE / knots) * 60)
}

export function formatFlightTime(minutes: number | null): string {
  if (minutes == null) return '—'
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`
}

/** `75.2 NM · 139.2 km`: the chosen unit first. */
export function formatDistance(meters: number, unit: DistanceUnit): string {
  const nm = `${(meters / NAUTICAL_MILE).toFixed(1)} NM`
  const km = `${(meters / 1000).toFixed(1)} km`
  return unit === 'nm' ? `${nm} · ${km}` : `${km} · ${nm}`
}

function hemisphere(value: number, signs: [string, string]): string {
  return value < 0 ? signs[1] : signs[0]
}

/** One axis in degrees and decimal minutes (4 places); a minute that rounds to 60 carries into the degree. */
function ddmAxis(value: number, signs: [string, string], degreeDigits: number): string {
  const tenThousandths = Math.round(Math.abs(value) * 60 * 10000)
  const degrees = Math.floor(tenThousandths / 600000)
  const minutes = (tenThousandths % 600000) / 10000
  // a tiny negative that rounds to zero is N or E, as in `coordinates.ts`
  return `${hemisphere(tenThousandths === 0 ? 0 : value, signs)} ${String(degrees).padStart(degreeDigits, '0')}°${minutes.toFixed(4).padStart(7, '0')}'`
}

/** `N 36°11.3880' E 037°09.7680'`. */
export function formatDdm(lat: number, lon: number): string {
  return `${ddmAxis(lat, ['N', 'S'], 2)} ${ddmAxis(lon, ['E', 'W'], 3)}`
}

/** `N 36.189800° E 037.162800°`. */
export function formatDecimal(lat: number, lon: number): string {
  const axis = (v: number, signs: [string, string], digits: number) =>
    `${hemisphere(Number(Math.abs(v).toFixed(6)) === 0 ? 0 : v, signs)} ${Math.abs(v).toFixed(6).padStart(digits + 7, '0')}°`
  return `${axis(lat, ['N', 'S'], 2)} ${axis(lon, ['E', 'W'], 3)}`
}

export function formatCoordinates(lat: number, lon: number, format: CoordFormat): string {
  if (format === 'ddm') return formatDdm(lat, lon)
  if (format === 'decimal') return formatDecimal(lat, lon)
  return formatDms(lat, lon)
}

export interface RulerLeg {
  meters: number
  bearing: number
  minutes: number | null
}

/** Each leg between consecutive points (distance, true bearing, flight time at `knots`) and the total. */
export function rulerLegs(
  points: LatLon[],
  knots: number,
): { legs: RulerLeg[]; total: { meters: number; minutes: number | null } } {
  const legs = points.slice(1).map((to, i) => {
    const meters = distanceMeters(points[i], to)
    return { meters, bearing: bearingDegrees(points[i], to), minutes: flightMinutes(meters, knots) }
  })
  const meters = legs.reduce((sum, leg) => sum + leg.meters, 0)
  return { legs, total: { meters, minutes: flightMinutes(meters, knots) } }
}

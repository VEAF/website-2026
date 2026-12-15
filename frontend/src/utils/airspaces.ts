// Real airspaces of a theatre (VMCT FEAT-SITAC-AIRSPACES): the files `veaf-build airspaces` writes from openAIP and
// from AIPs redrawn by hand, served from `public/airspaces/`. This module loads them, formats their limits and finds
// the zones under a point; `airspacesLayer.ts` draws them. No live call: the files are frozen in VMCT.
import type { LatLon } from '@/types/campaign'

export type AirspaceType = 'CTR' | 'MCTR' | 'ATZ' | 'MATZ' | 'TMA' | 'CTA' | 'R' | 'D' | 'P' | 'TRA' | 'TSA'

export interface AirspaceLimit {
  value: number
  unit: 'ft' | 'm' | 'FL'
  ref: 'GND' | 'MSL' | 'STD' | 'UNL'
}

export interface Airspace {
  name: string
  type: AirspaceType
  class: string | null // ICAO class A to G; null for a zone with none (R, D, P…)
  floor: AirspaceLimit | null
  ceiling: AirspaceLimit | null
  frequencies: { mhz: string; name: string }[]
  country: string | null
  source: string // a key of the file's `sources`
  polygon: LatLon[] // not closed
  remarks?: string
}

export interface AirspaceSource {
  name: string
  date?: string
  url?: string
  licence?: string
  attribution?: string
}

export interface AirspaceFile {
  theatre: string
  sources: Record<string, AirspaceSource>
  airspaces: Airspace[]
}

const cache = new Map<string, Promise<AirspaceFile | null>>()

/** The theatre's airspace file, fetched once per page; null when the site has none for it (or it cannot be read). */
export function loadAirspaces(theatre: string | null | undefined, fetcher: typeof fetch = fetch): Promise<AirspaceFile | null> {
  if (!theatre || !/^[A-Za-z0-9]+$/.test(theatre)) return Promise.resolve(null)
  let pending = cache.get(theatre)
  if (!pending) {
    pending = fetcher(`/airspaces/airspaces-${theatre}.json`)
      .then((response) => (response.ok ? (response.json() as Promise<AirspaceFile>) : null))
      .then((file) => (file && Array.isArray(file.airspaces) && file.sources ? file : null))
      .catch(() => null)
    cache.set(theatre, pending)
  }
  return pending
}

/** Forgets the fetched files (tests). */
export function clearAirspaceCache() {
  cache.clear()
}

type Translate = (key: string, params?: Record<string, string | number>) => string

/** A vertical limit as a controller reads it: « SOL », « FL95 », « 5000 ft MSL », « 1500 ft sol », « illimité ». */
export function formatLimit(limit: AirspaceLimit | null | undefined, t: Translate): string {
  if (!limit) return '?'
  if (limit.ref === 'UNL') return t('airspace.unlimited')
  if (limit.unit === 'FL') return `FL${limit.value}`
  if (limit.ref === 'GND') return limit.value ? t('airspace.agl', { value: limit.value, unit: limit.unit }) : t('airspace.ground')
  return `${limit.value} ${limit.unit} ${limit.ref}`
}

/** The lines of a zone's card: its name, type and class, limits, frequencies, remarks and source. */
export function airspaceCardLines(airspace: Airspace, file: AirspaceFile, t: Translate): string[] {
  const kind = airspace.class ? t('airspace.kindClass', { type: airspace.type, class: airspace.class }) : airspace.type
  const lines = [
    `${airspace.name} · ${kind}`,
    t('airspace.limits', { floor: formatLimit(airspace.floor, t), ceiling: formatLimit(airspace.ceiling, t) }),
  ]
  if (airspace.frequencies.length)
    lines.push(
      t('airspace.freqs', {
        freqs: airspace.frequencies.map((f) => (f.name ? `${f.name} ${f.mhz}` : f.mhz)).join(', '),
      }),
    )
  if (airspace.remarks) lines.push(airspace.remarks)
  const source = file.sources[airspace.source]
  if (source) lines.push(t('airspace.source', { source: source.date ? `${source.name}, ${source.date}` : source.name }))
  return lines
}

/** The attribution shown with the layer: each source's own, once, in the file's order. */
export function airspaceAttribution(file: AirspaceFile): string {
  const used = new Set(file.airspaces.map((a) => a.source))
  return Object.entries(file.sources)
    .filter(([key]) => used.has(key))
    .map(([, source]) => source.attribution ?? source.name)
    .join(' · ')
}

/** Whether `point` lies inside `polygon` (ray casting on lat/lon: right at the size of an airspace). */
export function insidePolygon(point: LatLon, polygon: LatLon[]): boolean {
  const [y, x] = point
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [yi, xi] = polygon[i]
    const [yj, xj] = polygon[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** A polygon's area in square degrees: enough to order zones by size. */
export function polygonArea(polygon: LatLon[]): number {
  let sum = 0
  polygon.forEach(([y, x], i) => {
    const [y2, x2] = polygon[(i + 1) % polygon.length]
    sum += x * y2 - x2 * y
  })
  return Math.abs(sum) / 2
}

/** Every zone of the file under `point`, the smallest first (a CTR before the TMA above it). */
export function airspacesAt(file: AirspaceFile, point: LatLon): Airspace[] {
  return file.airspaces
    .filter((a) => insidePolygon(point, a.polygon))
    .sort((a, b) => polygonArea(a.polygon) - polygonArea(b.polygon))
}

export interface AirspaceStyle {
  color: string
  weight: number
  dashArray?: string
  fillColor: string
  fillOpacity: number
}

// Blue and red are the two sides' colours on this map, and nothing else's (David, 2026-12-15): green for the controlled
// zones, orange for the prohibited, restricted and danger areas, white for the reserved ones. Within a colour, the line
// and the hatching tell the types apart. The ICAO class is in the click card, no longer a colour.
export const CONTROLLED_COLOR = '#4ade80'
export const HAZARD_COLOR = '#ff7a1a'
export const RESERVED_COLOR = '#f8fafc'
// a dark line under each outline: it is read on the satellite imagery and on the light maps alike
export const AIRSPACE_CASING = '#111827'
// the SVG patterns of the hatchings, defined once by the map (`AirspacePatterns.vue`)
export const CROSS_HATCH = 'airspace-cross-hatch'
export const SINGLE_HATCH = 'airspace-single-hatch'

const line = (color: string, weight: number, dashArray?: string): AirspaceStyle => ({
  color,
  weight,
  ...(dashArray ? { dashArray } : {}),
  fillColor: color,
  fillOpacity: 0,
})

/** How a zone is drawn: see the colours above; the legend (`AIRSPACE_LEGEND`) shows the same styles. */
export function airspaceStyle(airspace: Pick<Airspace, 'type'>): AirspaceStyle {
  switch (airspace.type) {
    case 'CTR':
    case 'MCTR':
      return { ...line(CONTROLLED_COLOR, 2), fillOpacity: 0.08 }
    case 'ATZ':
    case 'MATZ':
      return { ...line(CONTROLLED_COLOR, 2, '2, 5'), fillOpacity: 0.08 }
    case 'TMA':
    case 'CTA':
      return line(CONTROLLED_COLOR, 2, '12, 7')
    case 'P':
      return { ...line(HAZARD_COLOR, 3), fillColor: `url(#${CROSS_HATCH})`, fillOpacity: 0.6 }
    case 'R':
      return { ...line(HAZARD_COLOR, 2), fillColor: `url(#${SINGLE_HATCH})`, fillOpacity: 0.6 }
    case 'D':
      return { ...line(HAZARD_COLOR, 2, '6, 5'), fillOpacity: 0.1 }
    default:
      return line(RESERVED_COLOR, 2, '6, 5')
  }
}

/** The lines of the legend: a type to draw its swatch from, and its text's key. */
export const AIRSPACE_LEGEND: { type: Airspace['type']; label: string }[] = [
  { type: 'CTR', label: 'airspace.legend.ctr' },
  { type: 'ATZ', label: 'airspace.legend.atz' },
  { type: 'TMA', label: 'airspace.legend.tma' },
  { type: 'P', label: 'airspace.legend.p' },
  { type: 'R', label: 'airspace.legend.r' },
  { type: 'D', label: 'airspace.legend.d' },
  { type: 'TRA', label: 'airspace.legend.tra' },
]

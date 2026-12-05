// What the campaign map draws, computed from the bot's `sitac` block. Pure functions, no Leaflet:
// the public view lacks most keys, so every list is read through a tolerant accessor.

import type {
  CampaignData,
  CampaignSitac,
  CampaignZone,
  LatLon,
} from '@/types/campaign'

export const SIDE_COLORS: Record<string, string> = {
  blue: '#3b82f6',
  red: '#ef4444',
  neutral: '#9ca3af',
}

export const KIND_ICONS: Record<string, string> = {
  airfield: 'fa-plane-departure',
  outpost: 'fa-flag',
  factory: 'fa-industry',
  depot: 'fa-warehouse',
}

const KIND_RADIUS: Record<string, number> = { airfield: 5000, outpost: 3000, factory: 3000, depot: 3000 }

export function sideColor(side?: string | null): string {
  return SIDE_COLORS[side ?? ''] ?? SIDE_COLORS.neutral
}

export function zoneRadius(zone: CampaignZone): number {
  return KIND_RADIUS[zone.kind ?? ''] ?? 3000
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isPoint(value: unknown): value is LatLon {
  return Array.isArray(value) && value.length >= 2 && isNumber(value[0]) && isNumber(value[1])
}

// A position as the block writes it: `[lat, lon]` (front, territory), `{ lat, lon }` (zones) or
// `{ latitude, longitude }` (bullseye, support route and orbit)
function toPoint(value: unknown): LatLon | null {
  if (isPoint(value)) return [value[0], value[1]]
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>
    const lat = v.latitude ?? v.lat
    const lon = v.longitude ?? v.lon
    if (isNumber(lat) && isNumber(lon)) return [lat, lon]
  }
  return null
}

function toPoints(value: unknown): LatLon[] {
  return list<unknown>(value).flatMap((v) => {
    const point = toPoint(v)
    return point ? [point] : []
  })
}

// A Lua table that is empty or a list may come as `[]` or `{}`: only an array is a list
function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

export interface MapModel {
  zones: CampaignZone[]
  connections: { from: LatLon; to: LatLon }[]
  convoys: { from: LatLon; to: LatLon; side: string; fromName: string; toName: string; units: number }[]
  front: LatLon[][]
  territory: { color: string; polygon: LatLon[] }[]
  players: { name: string; unit: string; color: string; pos: LatLon; altitude?: number }[]
  ejected: { name: string; pos: LatLon; altitude?: number; lostCredits: number }[]
  support: {
    name: string
    kind: string
    color: string
    pos: LatLon | null
    altitude?: number
    frequency?: number
    tacan?: string
    route: LatLon[]
    // Race-Track: two points (the leg DCS flies between them); Circle: one point
    orbit: LatLon[]
    orbitPattern?: string
  }[]
  bullseyes: { side: string; pos: LatLon }[]
  center: LatLon | null
}

/** Everything the map draws, with malformed entries skipped and absent keys as empty lists. */
export function buildMapModel(sitac: CampaignSitac | null | undefined): MapModel {
  const block = sitac ?? {}
  const zones = list<CampaignZone>(block.zones).filter((z) => isNumber(z?.lat) && isNumber(z?.lon))
  const byName = new Map(zones.map((z) => [z.name, z]))
  const at = (name: string): LatLon | null => {
    const z = byName.get(name)
    return z ? [z.lat, z.lon] : null
  }

  const connections = list<[string, string]>(block.connections).flatMap((pair) => {
    const from = Array.isArray(pair) ? at(pair[0]) : null
    const to = Array.isArray(pair) ? at(pair[1]) : null
    return from && to ? [{ from, to }] : []
  })

  const convoys = list<NonNullable<CampaignSitac['convoys']>[number]>(block.convoys).flatMap((c) => {
    const from = at(c?.from)
    const to = at(c?.to)
    return from && to
      ? [{ from, to, side: c.side ?? 'neutral', fromName: c.from, toName: c.to, units: c.units ?? 0 }]
      : []
  })

  const front = list<unknown>(block.front)
    .map((segment) => list<unknown>(segment).filter(isPoint))
    .filter((segment) => segment.length >= 2)

  const territory = list<NonNullable<CampaignSitac['territory']>[number]>(block.territory).flatMap((cell) => {
    const polygon = list<unknown>(cell?.polygon).filter(isPoint)
    return polygon.length >= 3 ? [{ color: sideColor(cell.owner), polygon }] : []
  })

  const players = list<NonNullable<CampaignSitac['players']>[number]>(block.players)
    .filter((p) => isNumber(p?.latitude) && isNumber(p?.longitude))
    .map((p) => ({
      name: p.playerName ?? '?',
      unit: p.unitType ?? '',
      color: sideColor(p.coalition),
      pos: [p.latitude, p.longitude] as LatLon,
      altitude: p.altitude,
    }))

  const ejected = list<NonNullable<CampaignSitac['ejectedPilots']>[number]>(block.ejectedPilots)
    .filter((p) => isNumber(p?.latitude) && isNumber(p?.longitude))
    .map((p) => ({
      name: p.playerName ?? '?',
      pos: [p.latitude, p.longitude] as LatLon,
      altitude: p.altitude,
      lostCredits: p.lostCredits ?? 0,
    }))

  // A destroyed support aircraft (`alive = false`) is not drawn
  const support = list<NonNullable<CampaignSitac['support']>[number]>(block.support)
    .filter((s) => s && s.alive !== false)
    .map((s) => ({
      name: s.name,
      kind: s.kind ?? 'tanker',
      color: sideColor(s.side ?? 'blue'),
      pos: isNumber(s.latitude) && isNumber(s.longitude) ? ([s.latitude, s.longitude] as LatLon) : null,
      altitude: s.altitude,
      frequency: s.frequency,
      tacan: s.tacan,
      route: toPoints(s.route),
      orbit: toPoints(Array.isArray(s.orbit) ? s.orbit : s.orbit?.points),
      orbitPattern: Array.isArray(s.orbit) ? undefined : s.orbit?.pattern,
    }))

  const bullseyes: MapModel['bullseyes'] = []
  const rawBullseye = block.bullseye && !Array.isArray(block.bullseye) ? block.bullseye : {}
  for (const [side, b] of Object.entries(rawBullseye)) {
    const pos = toPoint(b)
    if (pos) bullseyes.push({ side, pos })
  }

  const center: LatLon | null = zones.length
    ? [zones.reduce((s, z) => s + z.lat, 0) / zones.length, zones.reduce((s, z) => s + z.lon, 0) / zones.length]
    : null

  return { zones, connections, convoys, front, territory, players, ejected, support, bullseyes, center }
}

/** The line to show above the map, or null when the data is fresh and the server runs. */
export function freshnessState(data: Pick<CampaignData, 'stale' | 'server_status'>): 'stopped' | 'stale' | null {
  const running = data.server_status === 'Running' || data.server_status === 'Paused'
  if (data.server_status && !running) return 'stopped'
  return data.stale ? 'stale' : null
}

// The controller's part C on the campaign map (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 18 to 21): pure computations for
// the contact cards, the IDENT highlight and the coordinates a card reads its aircraft's position in.
import type { LatLon } from '@/types/campaign'
import type { ContactCard, CoordFormat, VeafFlight } from '@/types/campaignControl'
import { formatDms } from '@/utils/coordinates'
import { formatDdm } from '@/utils/mapTools'

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

// --- MGRS: the players' live feed carries no MGRS (DCS writes it for the AI units only), so the card computes it

const A = 6378137 // WGS84
const F = 1 / 298.257223563
const K0 = 0.9996
const E2 = F * (2 - F)
const EP2 = E2 / (1 - E2)
const BANDS = 'CDEFGHJKLMNPQRSTUVWXX'
const COLUMNS = ['STUVWXYZ', 'ABCDEFGH', 'JKLMNPQR'] // by zone % 3
const ROWS = 'ABCDEFGHJKLMNPQRSTUV'

function utmZone(lat: number, lon: number): number {
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) return 32 // Norway
  if (lat >= 72 && lat < 84 && lon >= 0 && lon < 42) return lon < 9 ? 31 : lon < 21 ? 33 : lon < 33 ? 35 : 37 // Svalbard
  return Math.floor((lon + 180) / 6) + 1
}

/**
 * `37T GG 36410 42601`: the MGRS of a point, on 5 digits (1 m), truncated as DCS and every MGRS tool do. Null outside
 * the UTM latitudes (south of 80° S, north of 84° N).
 */
export function latLonToMgrs(lat: number, lon: number): string | null {
  if (!isNumber(lat) || !isNumber(lon) || lat < -80 || lat > 84) return null
  const zone = utmZone(lat, lon)
  const phi = (lat * Math.PI) / 180
  const lambda0 = (((zone - 1) * 6 - 180 + 3) * Math.PI) / 180
  const lambda = (lon * Math.PI) / 180
  const sin = Math.sin(phi)
  const cos = Math.cos(phi)
  const n = A / Math.sqrt(1 - E2 * sin * sin)
  const t = Math.tan(phi) ** 2
  const c = EP2 * cos * cos
  const a = cos * (lambda - lambda0)
  const e4 = E2 * E2
  const e6 = e4 * E2
  const m =
    A *
    ((1 - E2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi -
      ((3 * E2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi) -
      ((35 * e6) / 3072) * Math.sin(6 * phi))
  const easting =
    K0 * n * (a + ((1 - t + c) * a ** 3) / 6 + ((5 - 18 * t + t * t + 72 * c - 58 * EP2) * a ** 5) / 120) + 500000
  let northing =
    K0 *
    (m +
      n *
        Math.tan(phi) *
        ((a * a) / 2 +
          ((5 - t + 9 * c + 4 * c * c) * a ** 4) / 24 +
          ((61 - 58 * t + t * t + 600 * c - 330 * EP2) * a ** 6) / 720))
  if (lat < 0) northing += 10_000_000
  const band = BANDS[Math.floor((lat + 80) / 8)]
  const column = COLUMNS[zone % 3][Math.floor(easting / 100000) - 1]
  const row = ROWS[(Math.floor(northing / 100000) + (zone % 2 === 0 ? 5 : 0)) % 20]
  const digits = (v: number) => String(Math.floor(v % 100000)).padStart(5, '0')
  return `${zone}${band} ${column}${row} ${digits(easting)} ${digits(northing)}`
}

/** A position in the card's format: MGRS, degrees and decimal minutes (F-16, F/A-18), or degrees, minutes, seconds. */
export function formatCardPosition(pos: LatLon, format: CoordFormat): string {
  if (format === 'mgrs') return latLonToMgrs(pos[0], pos[1]) ?? formatDms(pos[0], pos[1])
  if (format === 'ddm') return formatDdm(pos[0], pos[1])
  return formatDms(pos[0], pos[1])
}

// --- the card's defaults, by aircraft type

export const CARD_MISSIONS = ['SEAD', 'DEAD', 'CAP', 'BARCAP', 'TARCAP', 'CAS', 'Strike', 'Escort', 'Recon'] as const

export interface CardParams {
  reportDistance: number // nautical miles
  coordFormat: CoordFormat
}

// The report distance and coordinate format a controller gives an aircraft by default, by DCS type (a prefix):
// David, 2026-12-12, « A-10, AH-64 in MGRS; F-16, F/A-18 in DMS with decimals ». The distances are a starting point to
// tune with the controllers: slow movers close, fast jets further out.
export const AIRCRAFT_PARAMS: { prefix: string; params: CardParams }[] = [
  { prefix: 'A-10', params: { reportDistance: 10, coordFormat: 'mgrs' } },
  { prefix: 'AH-64', params: { reportDistance: 5, coordFormat: 'mgrs' } },
  { prefix: 'Ka-50', params: { reportDistance: 5, coordFormat: 'mgrs' } },
  { prefix: 'Mi-24', params: { reportDistance: 5, coordFormat: 'mgrs' } },
  { prefix: 'UH-1H', params: { reportDistance: 5, coordFormat: 'mgrs' } },
  { prefix: 'SA342', params: { reportDistance: 5, coordFormat: 'mgrs' } },
  { prefix: 'AV8B', params: { reportDistance: 10, coordFormat: 'mgrs' } },
  { prefix: 'F-16', params: { reportDistance: 20, coordFormat: 'ddm' } },
  { prefix: 'FA-18', params: { reportDistance: 20, coordFormat: 'ddm' } },
  { prefix: 'F-15', params: { reportDistance: 20, coordFormat: 'ddm' } },
  { prefix: 'F-14', params: { reportDistance: 20, coordFormat: 'ddm' } },
  { prefix: 'M-2000', params: { reportDistance: 20, coordFormat: 'ddm' } },
]
export const DEFAULT_PARAMS: CardParams = { reportDistance: 20, coordFormat: 'dms' }

export function defaultParams(type: string | undefined): CardParams {
  return AIRCRAFT_PARAMS.find((entry) => type?.startsWith(entry.prefix))?.params ?? DEFAULT_PARAMS
}

// --- the settings of a card (VMCT FEAT-SITAC-CARD-COMMON-SETTINGS)

export const MAX_REPORT_DISTANCE = 500

/** What a controller sets for all the cards he opens, in his browser alone; null (no circle): nothing set. */
export interface CommonCardSettings {
  reportDistance: number | null // nautical miles
  coordFormat: CoordFormat | null
  showCircle: boolean
}

export const NO_COMMON_SETTINGS: CommonCardSettings = { reportDistance: null, coordFormat: null, showCircle: false }

/** Who said a setting: this card, set by hand; the reader's common setting; the aircraft type. */
export type SettingSource = 'card' | 'common' | 'type'
export interface CardSetting<T> {
  value: T
  from: SettingSource
}

/** The settings a card is read with, each on its own: set by hand on the card, else common, else the type's. */
export function cardSettings(
  card: Pick<ContactCard, 'report_distance' | 'coord_format' | 'show_circle'> | undefined,
  common: CommonCardSettings,
  type: string | undefined,
) {
  const pick = <T>(own: T | null | undefined, shared: T | null, byType: T): CardSetting<T> =>
    own != null ? { value: own, from: 'card' } : shared != null ? { value: shared, from: 'common' } : { value: byType, from: 'type' }
  const params = defaultParams(type)
  return {
    reportDistance: pick(card?.report_distance, common.reportDistance, params.reportDistance),
    coordFormat: pick(card?.coord_format, common.coordFormat, params.coordFormat),
    showCircle: pick(card?.show_circle, common.showCircle || null, false),
  }
}

/** The flights the card offers, those given to `type` first, each part in the admin's order. */
export function flightsFor(flights: VeafFlight[], type: string | undefined): VeafFlight[] {
  const given = (f: VeafFlight) => !!type && f.aircraft_types.includes(type)
  return [...flights.filter(given), ...flights.filter((f) => !given(f))]
}

// --- the cards of a mission run

/** The pilot's card for this spawn, or undefined. */
export function cardOf(cards: ContactCard[], player: string, spawnedAt: number | undefined): ContactCard | undefined {
  return cards.find((c) => c.player_name === player && c.spawned_at === spawnedAt)
}

/** The pilot's latest card, whatever the spawn: an ejected pilot keeps his pilot's callsign. */
export function latestCard(cards: ContactCard[], player: string): ContactCard | undefined {
  return cards.filter((c) => c.player_name === player).sort((a, b) => b.spawned_at - a.spawned_at)[0]
}

/** The callsign the map shows for a pilot: his card's for this spawn, else his latest card's when no spawn is known. */
export function callsignOf(cards: ContactCard[], player: string, spawnedAt: number | undefined): string | null {
  const card = spawnedAt == null ? latestCard(cards, player) : cardOf(cards, player, spawnedAt)
  return card?.callsign ?? null
}

/**
 * The card the respawn question is about: the pilot's latest card of an earlier spawn, while the reader still has to
 * answer — nobody answered yet (not superseded), or the reader still holds notes on it. Null: no question.
 */
export function respawnQuestion(cards: ContactCard[], player: string, spawnedAt: number | undefined): ContactCard | null {
  if (spawnedAt == null) return null
  const earlier = cards
    .filter((c) => c.player_name === player && c.spawned_at < spawnedAt)
    .sort((a, b) => b.spawned_at - a.spawned_at)[0]
  if (!earlier) return null
  return !earlier.superseded || earlier.note ? earlier : null
}

/** The cards of pilots no longer in flight with that spawn, latest per pilot, not answered for: shown greyed. */
export function absentCards(cards: ContactCard[], present: { player: string; spawnedAt?: number }[]): ContactCard[] {
  const flying = new Set(present.map((p) => `${p.player}\u0000${p.spawnedAt}`))
  const latest = new Map<string, ContactCard>()
  for (const card of cards) {
    const known = latest.get(card.player_name)
    if (!known || card.spawned_at > known.spawned_at) latest.set(card.player_name, card)
  }
  const players = new Set(present.map((p) => p.player))
  return [...latest.values()].filter(
    (c) => !c.superseded && !flying.has(`${c.player_name}\u0000${c.spawned_at}`) && !players.has(c.player_name),
  )
}

// --- IDENT

export const IDENT_MIN_MS = 5000

/**
 * The contacts whose icon pulses: those squawking IDENT now, and those that did within `IDENT_MIN_MS` (a short IDENT
 * is not missed between two ticks). `seen` keeps, by contact id, when each was last seen squawking.
 */
export function identLit(
  seen: Map<string, number>,
  contacts: { id: string; iff?: { ident?: boolean } | null }[],
  now: number,
): Set<string> {
  for (const c of contacts) if (c.iff?.ident) seen.set(c.id, now)
  const lit = new Set<string>()
  for (const [id, at] of seen) {
    if (now - at < IDENT_MIN_MS) lit.add(id)
    else seen.delete(id)
  }
  return lit
}

/** `4201`, the mode 3 code as a controller reads it; null when the transponder gives none. */
export function mode3Of(iff: { mode3?: string | null } | null | undefined): string | null {
  return typeof iff?.mode3 === 'string' && iff.mode3 ? iff.mode3 : null
}

// --- the zones

export interface ZoneGeometryValue {
  center?: LatLon
  radius_m?: number
  points?: LatLon[]
}

/** The centre of a zone: a circle's centre, a polygon's average corner. */
export function zoneCentre(geometry: ZoneGeometryValue): LatLon | null {
  if (geometry.center) return geometry.center
  const points = geometry.points ?? []
  if (!points.length) return null
  return [points.reduce((s, p) => s + p[0], 0) / points.length, points.reduce((s, p) => s + p[1], 0) / points.length]
}

/** The zone moved so its centre is `to`: a circle keeps its radius, a polygon its shape. */
export function movedZone(geometry: ZoneGeometryValue, to: LatLon): ZoneGeometryValue {
  if (geometry.center) return { center: to, radius_m: geometry.radius_m }
  const from = zoneCentre(geometry)
  if (!from) return geometry
  return { points: (geometry.points ?? []).map((p) => [p[0] + to[0] - from[0], p[1] + to[1] - from[1]] as LatLon) }
}

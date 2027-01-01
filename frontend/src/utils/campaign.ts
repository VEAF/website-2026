// What the campaign map draws, computed from the bot's `sitac` block. Pure functions, no Leaflet:
// the public view lacks most keys, so every list is read through a tolerant accessor.

import type { RouteLocationRaw } from 'vue-router'
import { typeText, type UnitNameFile } from './unitNames'
import type {
  CampaignData,
  CampaignLive,
  CampaignMission,
  CampaignPlayer,
  CampaignSideSupply,
  CampaignSupplyDelivery,
  CampaignSupplyRoute,
  CampaignSitac,
  CampaignUnit,
  CampaignZone,
  LatLon,
} from '@/types/campaign'
import { mgrsAsWritten } from '@/utils/coordinates'
import type { LossWindow } from '@/utils/campaignPrefs'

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

// Icons for the unit kinds we expect; any other kind (the list of kinds is VMCT's) falls back to a generic one
export const UNIT_ICONS: Record<string, string> = {
  convoy: 'fa-truck-moving',
  ground: 'fa-truck-moving',
  armor: 'fa-truck-moving',
  air_defense: 'fa-shield',
  sam: 'fa-shield',
  ship: 'fa-ship',
  naval: 'fa-ship',
  helicopter: 'fa-helicopter',
  plane: 'fa-plane',
}

// A unit's family, written by the mission from the DCS attributes of its type (VMCT `veafCampaign.unitRole`)
export const UNIT_ROLES = ['sam', 'aaa', 'heavy_armor', 'light_vehicle', 'infantry', 'other'] as const

const ROLE_ICONS: Record<string, string> = {
  light_vehicle: 'fa-truck-pickup',
  infantry: 'fa-person-military-rifle',
  other: 'fa-crosshairs',
}

// Font Awesome Free has no tank, no gun and no missile launcher (its rocket, drawn askew with round fins, read as
// a fish on the map, David 2026-12-08): solid pictograms in its style, drawn in the marker's colour
const svg = (viewBox: string, width: number, body: string) =>
  `<svg class="campaign-glyph" xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}em" height="1em" fill="currentColor" fill-rule="evenodd" aria-hidden="true">${body}</svg>`
const wheel = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`

const ROLE_SVGS: Record<string, string> = {
  // a launcher: a long pointed missile with swept fins, raised on its rail above a two-axle carriage
  sam: svg(
    '0 0 512 512',
    1,
    `<path d="${wheel(128, 456, 48)}${wheel(128, 456, 18)}"/>` +
      `<path d="${wheel(384, 456, 48)}${wheel(384, 456, 18)}"/>` +
      '<rect x="24" y="360" width="464" height="56" rx="28"/>' +
      '<path d="M96 368l48-72h128l48 72z"/>' +
      '<g transform="translate(240 236) rotate(-40)">' +
      '<rect x="-150" y="30" width="250" height="20" rx="10"/>' +
      '<path d="M-200-20h300c40 0 110 10 140 20-30 10-100 20-140 20h-300z"/>' +
      '<path d="M-200-20l-30-60h40l60 60z"/>' +
      '<path d="M-200 20l-30 60h40l60-60z"/>' +
      '<path d="M40-20l-10-36h28l22 36z"/>' +
      '</g>',
  ),
  heavy_armor: svg(
    '0 0 640 512',
    1.25,
    `<path d="M104 320h432a72 72 0 0 1 0 144H104a72 72 0 0 1 0-144z${[112, 216, 320, 424, 528].map((x) => wheel(x, 392, 34)).join('')}"/>` +
      '<path d="M88 304l48-80h368l48 80z"/>' +
      '<path d="M208 224v-56a40 40 0 0 1 40-40h112a40 40 0 0 1 40 40v56z"/>' +
      '<rect x="392" y="148" width="224" height="32" rx="8"/>',
  ),
  aaa: svg(
    '0 0 512 512',
    1,
    `<path d="${wheel(128, 440, 60)}${wheel(128, 440, 20)}"/>` +
      `<path d="${wheel(384, 440, 60)}${wheel(384, 440, 20)}"/>` +
      '<rect x="32" y="336" width="448" height="56" rx="28"/>' +
      '<path d="M144 344l56-152h128l56 152z"/>' +
      '<rect x="236" y="180" width="280" height="40" rx="10" transform="rotate(-45 236 200)"/>' +
      '<rect x="276" y="220" width="280" height="40" rx="10" transform="rotate(-45 276 240)"/>',
  ),
}

/** A unit's glyph: its family's icon (a Font Awesome class or an inline SVG), or, for a unit whose file carries no
 * family yet (written before the mission was rebuilt) or a family this page does not know, today's icon by `kind`. */
export function unitGlyph(role: string | undefined, kind: string): { fa?: string; svg?: string } {
  if (role && ROLE_SVGS[role]) return { svg: ROLE_SVGS[role] }
  if (role && ROLE_ICONS[role]) return { fa: ROLE_ICONS[role] }
  return { fa: UNIT_ICONS[kind] ?? 'fa-crosshairs' }
}

/** A destroyed unit's glyph (FEAT-CAMPAIGN-SITAC-LOSSES): its family's, as a living unit's; an aircraft (whose family is
 * an aircraft's, `fighter`, `helicopter`...) a plane or a helicopter. */
export function lossGlyph(role: string | undefined, kind: string): { fa?: string; svg?: string } {
  if (kind === 'aircraft') return { fa: role === 'helicopter' ? 'fa-helicopter' : 'fa-plane' }
  return unitGlyph(role, kind)
}

/** How long ago a unit was lost or a weapon ended, in seconds: from the simulation time of the save it comes with, plus the seconds since
 * that save was written (`sinceSave`, 0 when unknown); null when either time is unknown (a loss of an earlier mission
 * has no `at`). Never negative. */
export function lossAge(at: unknown, updated: unknown, sinceSave = 0): number | null {
  if (!isNumber(at) || !isNumber(updated)) return null
  return Math.max(0, updated - at) + Math.max(0, sinceSave)
}

/** How long ago a loss or an impact happened, in seconds, at `now` (seconds since 1970): from its real time (`time`) when it has one,
 * which a restart does not reset; else from its mission time (`lossAge`). Null when neither is known. */
export function lossAgeOf(
  loss: { at?: unknown; time?: unknown },
  updated: unknown,
  sinceSave: number,
  now: number,
): number | null {
  if (isNumber(loss.time)) return Math.max(0, now - loss.time)
  return lossAge(loss.at, updated, sinceSave)
}

/** Whether the losses timeline keeps a loss or an impact of age `age` (seconds) for the window chosen on its slider: `always` keeps
 * all the save still carries, 0 (« aucune ») none; one of unknown age only at `always`. */
export function withinLossWindow(age: number | null, window: LossWindow): boolean {
  if (window === 'always') return true
  return window > 0 && age != null && age <= window * 60
}

// How a supply travels (VMCT `sitacSupply`): a road convoy, a staged convoy standing in view, a supply
// helicopter, or a timer (nothing physical exists, only the delay: never drawn or named as a convoy)
export const DELIVERY_HOWS = ['convoy', 'staged', 'helicopter', 'timer'] as const
export const DELIVERY_PHASES = ['waiting_calm', 'waiting_delay', 'staged', 'on_road', 'in_the_air', 'landed'] as const

export const DELIVERY_ICONS: Record<string, string> = {
  convoy: 'fa-truck-moving',
  staged: 'fa-truck-ramp-box',
  helicopter: 'fa-helicopter',
  timer: 'fa-hourglass-half',
}

// The task kinds VMCT offers (`veafCampaignEconomy` candidates); an unknown kind gets a generic icon
export const MISSION_ICONS: Record<string, string> = {
  attack: 'fa-crosshairs',
  capture: 'fa-flag',
  intercept: 'fa-jet-fighter',
  resupply: 'fa-truck-ramp-box',
  air: 'fa-jet-fighter-up',
  defend: 'fa-shield-halved',
  free: 'fa-scroll',
}

export interface MapMission {
  id?: number // its number on the mission's board
  title: string
  kind: string
  zone?: string
  reward?: number
  description?: string
  text?: string // a game master's task: its text (a `free` task's order)
  by?: string // a game master's task: who posted it
  ends?: number // a `defend` task: the mission time it ends at
  pos: LatLon | null // its target (a `free` task), else its zone's centre; null for a mission with neither (air superiority)
}

/** Who posted a task, in words: VMCT writes `gm` for the game master's (FEAT-CAMPAIGN-SITAC-GAME-MASTER). */
export function missionAuthor(by: string | undefined, t: (key: string, params?: Record<string, string>) => string): string {
  if (!by) return ''
  return by === 'gm' ? t('missionByGm') : t('missionBy', { by })
}

/** The `missions` of the block, each placed on its `zone` when the map knows that zone. */
export function missionsOnMap(sitac: CampaignSitac | null | undefined, model: Pick<MapModel, 'zones'>): MapMission[] {
  const byName = new Map(model.zones.map((z) => [z.name, z]))
  return list<NonNullable<CampaignSitac['missions']>[number]>(sitac?.missions)
    .filter((m) => m && typeof m === 'object')
    .map((m) => {
      const zone = m.zone ? byName.get(m.zone) : undefined
      return {
        id: typeof m.id === 'number' ? m.id : undefined,
        title: m.title ?? '',
        kind: m.kind ?? '',
        zone: m.zone,
        reward: m.reward,
        description: m.description || undefined,
        text: typeof m.text === 'string' && m.text ? m.text : undefined,
        by: typeof m.by === 'string' && m.by ? m.by : undefined,
        ends: typeof m.ends === 'number' && Number.isFinite(m.ends) ? m.ends : undefined,
        pos: isLatLon(m.target) ? m.target : zone ? ([zone.lat, zone.lon] as LatLon) : null,
      }
    })
}

/** A road convoy's `eta` is a straight line from its lead vehicle to the zone: an estimate, said "about". */
export function etaIsEstimate(delivery: Pick<CampaignSupplyDelivery, 'how'>): boolean {
  return delivery.how === 'convoy'
}

/** A zone no source reaches: listed as a route with `cut_off`, and no source or delay. */
export function isCutOff(route: CampaignSupplyRoute): boolean {
  return route?.cut_off === true
}

const KIND_RADIUS:Record<string, number> = { airfield: 5000, outpost: 3000, factory: 3000, depot: 3000 }

const PLAYER_SIDES = ['blue', 'red']

/** The side the players fly: the block's `player_side` when it is `blue` or `red`, else `blue`. */
export function playerSide(sitac: Pick<CampaignSitac, 'player_side'> | null | undefined): string {
  const side = sitac?.player_side
  return typeof side === 'string' && PLAYER_SIDES.includes(side) ? side : 'blue'
}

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

// A `[lat, lon]` pair, two finite numbers
function isLatLon(value: unknown): value is LatLon {
  return Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'number' && Number.isFinite(v))
}

// A Lua table that is empty or a list may come as `[]` or `{}`: only an array is a list
function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

export interface MapModel {
  zones: CampaignZone[]
  connections: { from: LatLon; to: LatLon }[]
  convoys: MapConvoy[]
  front: LatLon[][]
  territory: { color: string; polygon: LatLon[] }[]
  // `side`: blue or red, as the block says; `unitName`: the unit's name, in the game master's live feed only
  players: {
    name: string
    unit: string
    color: string
    pos: LatLon
    altitude?: number
    side: string | null
    unitName: string | null
    spawnedAt?: number // the spawn that keys the pilot's contact card (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 16)
  }[]
  ejected: { name: string; pos: LatLon; altitude?: number; elevation?: number; lostCredits: number }[]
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
  units: MapUnit[]
  aircraft: MapAircraft[]
  losses: MapLoss[]
  impacts: MapImpact[]
  weapons: MapWeapon[]
  supply: MapSupply[]
  playerSide: string
  updated?: number // the save's simulation time, which a loss's `at` is counted in
  center: LatLon | null
}

export interface MapConvoy {
  from: LatLon
  to: LatLon
  side: string
  fromName: string
  toName: string
  units: number
  group?: string
  informed: boolean // the players' side knows of it (FEAT-CAMPAIGN-SITAC-ENEMY-VISIBILITY); false in the public view
  route: LatLon[] // its axis, when informed; empty otherwise
  pos: LatLon // where its truck is drawn
  placed: boolean // `pos` comes from its vehicles; false: two thirds of the line, a stand-in
  ambiguous: boolean // another convoy of its side heads for the same zone and neither names its group
}

export interface MapSupply {
  side: string
  own: boolean // the players' side
  stock?: number
  perHour?: number
  factories: NonNullable<CampaignSideSupply['factories']>
  routes: NonNullable<CampaignSideSupply['routes']>
  deliveries: (CampaignSupplyDelivery & { path: LatLon[] })[]
}

export interface MapUnit {
  side: string
  kind: string
  role?: string
  type: string
  group: string
  groupKey?: string // its group, or the neutral name the bot gives an enemy's: never shown
  pos: LatLon
  mgrs: string | null
  zone?: string
  detected?: boolean
  route: LatLon[]
  name?: string
  heading?: number // degrees true
  speed?: number // ground speed, m/s
  threat?: number // an air defence unit's engagement range, metres
  elevation?: number // the terrain at its place, metres
  lost?: LostContact // lost from sight: `pos` is where it was last seen
}

/** A ground target lost from sight (VMCT FEAT-SITAC-GROUND-CONTACTS): seconds since it was seen, and how opaque it is. */
export interface LostContact {
  age: number
  opacity: number
}

// From the contact just lost to the one about to leave the map. Few steps, as a symbol is painted again at each; the
// first is well under 1, a target seen now, and the last still reads on the satellite imagery
const LOST_OPACITIES = [0.7, 0.6, 0.5, 0.4]

/** What the map shows of a contact: nothing special when its target is seen now, or when the mission says nothing. */
export function lostContact(contact: unknown): LostContact | undefined {
  const { age, left } = (contact ?? {}) as { age?: unknown; left?: unknown }
  if (!isNumber(age) || age <= 0) return undefined
  const spent = isNumber(left) ? age / (age + Math.max(0, left)) : 0
  const step = Math.min(LOST_OPACITIES.length - 1, Math.floor(spent * LOST_OPACITIES.length))
  return { age, opacity: LOST_OPACITIES[step] }
}

/** A destroyed unit (FEAT-CAMPAIGN-SITAC-LOSSES): `at` the simulation time of the loss, `by` a player's name or `ai`. */
/** Where a weapon of the running mission ended (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS): the game master's. */
export interface MapImpact {
  pos: LatLon
  mgrs: string | null
  type: string
  name?: string
  category: string
  shooter?: string
  shooterType?: string
  side: string
  count: number
  at?: number
  time?: number
  altitude?: number // metres above sea level: above `elevation` for a weapon that ended in the air
  elevation?: number
  target?: { type?: string; side?: string; player?: string }
}

/** A missile, a bomb or a rocket salvo in flight, from the live feed: heading in degrees true, speed in m/s. */
export interface MapWeapon {
  id: number
  pos: LatLon
  type: string
  name?: string
  category: string
  shooter?: string
  shooterType?: string
  side: string
  count: number
  altitude?: number
  heading?: number
  speed?: number
}

export interface MapLoss {
  side: string
  kind: string
  role?: string
  type: string
  group: string
  pos: LatLon
  mgrs: string | null
  zone?: string
  at?: number
  time?: number
  by?: string
  elevation?: number // the terrain at the wreck, metres
}

/** An enemy AI aircraft in flight: altitude in metres, heading in degrees from the north, speed in m/s. */
export interface MapAircraft {
  side: string
  type: string
  role?: string
  group: string
  pos: LatLon
  mgrs: string | null
  detected?: boolean
  altitude?: number
  heading?: number
  speed?: number
}

/** Everything the map draws, with malformed entries skipped and absent keys as empty lists. */
export function buildMapModel(sitac: CampaignSitac | null | undefined): MapModel {
  const block = sitac ?? {}
  const own = playerSide(block)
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

  const rawConvoys = list<NonNullable<CampaignSitac['convoys']>[number]>(block.convoys).flatMap((c) => {
    const from = at(c?.from)
    const to = at(c?.to)
    return from && to
      ? [
          {
            from,
            to,
            side: c.side ?? 'neutral',
            fromName: c.from,
            toName: c.to,
            units: c.units ?? 0,
            group: c.group,
            informed: c.informed === true,
            route: toPoints(c.route),
          },
        ]
      : []
  })

  const front = list<unknown>(block.front)
    .map((segment) => list<unknown>(segment).filter(isPoint))
    .filter((segment) => segment.length >= 2)

  const territory = list<NonNullable<CampaignSitac['territory']>[number]>(block.territory).flatMap((cell) => {
    const polygon = list<unknown>(cell?.polygon).filter(isPoint)
    return polygon.length >= 3 ? [{ color: sideColor(cell.owner), polygon }] : []
  })

  const unitNameOf = (p: CampaignPlayer & { name?: unknown }) => (typeof p.name === 'string' ? p.name : null)
  const players = list<NonNullable<CampaignSitac['players']>[number]>(block.players)
    .filter((p) => isNumber(p?.latitude) && isNumber(p?.longitude))
    .map((p) => ({
      name: p.playerName ?? '?',
      unit: p.unitType ?? '',
      color: sideColor(p.coalition),
      pos: [p.latitude, p.longitude] as LatLon,
      altitude: p.altitude,
      side: typeof p.coalition === 'string' ? p.coalition : null,
      // the live feed's players carry the unit's name, the saved ones do not
      unitName: unitNameOf(p),
      spawnedAt: isNumber(p.spawnedAt) ? p.spawnedAt : undefined,
    }))

  const ejected = list<NonNullable<CampaignSitac['ejectedPilots']>[number]>(block.ejectedPilots)
    .filter((p) => isNumber(p?.latitude) && isNumber(p?.longitude))
    .map((p) => ({
      name: p.playerName ?? '?',
      pos: [p.latitude, p.longitude] as LatLon,
      altitude: p.altitude,
      elevation: isNumber(p.elevation) ? p.elevation : undefined,
      lostCredits: p.lostCredits ?? 0,
    }))

  // A destroyed support aircraft (`alive = false`) is not drawn
  const support = list<NonNullable<CampaignSitac['support']>[number]>(block.support)
    .filter((s) => s && s.alive !== false)
    .map((s) => ({
      name: s.name,
      kind: s.kind ?? 'tanker',
      color: sideColor(s.side ?? own),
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

  // Units (advanced pilot and above): an entry without a numeric lat and lon cannot be placed and is skipped
  const placed = list<NonNullable<CampaignSitac['units']>[number]>(block.units).filter(
    (u) => isNumber(u?.lat) && isNumber(u?.lon),
  )
  // the enemy AI aircraft (`kind = 'aircraft'`) have their own layer and their own marker
  const aircraft: MapAircraft[] = placed
    .filter((u) => u.kind === 'aircraft')
    .map((u) => ({
      side: u.side ?? 'neutral',
      type: u.type ?? '',
      role: u.role,
      group: u.group ?? '',
      pos: [u.lat, u.lon] as LatLon,
      mgrs: mgrsAsWritten(u.mgrs),
      detected: u.detected,
      altitude: isNumber(u.altitude) ? u.altitude : undefined,
      heading: isNumber(u.heading) ? u.heading : undefined,
      speed: isNumber(u.speed) ? u.speed : undefined,
    }))
  const units = placed
    .filter((u) => u.kind !== 'aircraft')
    .map((u) => ({
      side: u.side ?? 'neutral',
      kind: u.kind ?? '',
      role: u.role,
      type: u.type ?? '',
      group: u.group ?? '',
      groupKey: u.group ?? u.group_id ?? '',
      pos: [u.lat, u.lon] as LatLon,
      mgrs: mgrsAsWritten(u.mgrs),
      zone: u.zone,
      detected: u.detected,
      route: toPoints(u.route),
      name: typeof u.name === 'string' && u.name ? u.name : undefined,
      heading: isNumber(u.heading) ? u.heading : undefined,
      speed: isNumber(u.speed) ? u.speed : undefined,
      threat: isNumber(u.threat) && u.threat > 0 ? u.threat : undefined,
      elevation: isNumber(u.elevation) ? u.elevation : undefined,
      lost: lostContact(u.contact),
    }))

  const convoys = rawConvoys.map((c) => ({ ...c, ...convoyTruck(c, rawConvoys, units) }))

  // Losses (advanced pilot and above): the destroyed units, drawn in grey; one without a position is skipped
  const losses: MapLoss[] = list<NonNullable<CampaignSitac['losses']>[number]>(block.losses)
    .filter((u) => isNumber(u?.lat) && isNumber(u?.lon))
    .map((u) => ({
      side: u.side ?? 'neutral',
      kind: u.kind ?? '',
      role: u.role,
      type: u.type ?? '',
      group: u.group ?? '',
      pos: [u.lat, u.lon] as LatLon,
      mgrs: mgrsAsWritten(u.mgrs),
      zone: u.zone,
      at: isNumber(u.at) ? u.at : undefined,
      time: isNumber(u.time) ? u.time : undefined,
      by: typeof u.by === 'string' && u.by ? u.by : undefined,
      elevation: isNumber(u.elevation) ? u.elevation : undefined,
    }))

  // The weapons of the running mission: where each ended (the game master's), and those in flight (live only)
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
  const impacts: MapImpact[] = list<NonNullable<CampaignSitac['impacts']>[number]>(block.impacts)
    .filter((i) => isNumber(i?.lat) && isNumber(i?.lon))
    .map((i) => ({
      pos: [i.lat, i.lon] as LatLon,
      mgrs: mgrsAsWritten(i.mgrs),
      type: i.type ?? '',
      name: text(i.name),
      category: i.category ?? '',
      shooter: text(i.shooter),
      shooterType: text(i.shooterType),
      side: i.side ?? 'neutral',
      count: isNumber(i.count) ? i.count : 1,
      at: isNumber(i.at) ? i.at : undefined,
      time: isNumber(i.time) ? i.time : undefined,
      altitude: isNumber(i.altitude) ? i.altitude : undefined,
      elevation: isNumber(i.elevation) ? i.elevation : undefined,
      target: i.target && typeof i.target === 'object' ? i.target : undefined,
    }))
  const weapons: MapWeapon[] = list<NonNullable<CampaignSitac['weapons']>[number]>(block.weapons)
    .filter((w) => isNumber(w?.id) && isNumber(w?.latitude) && isNumber(w?.longitude))
    .map((w) => ({
      id: w.id,
      pos: [w.latitude, w.longitude] as LatLon,
      type: w.type ?? '',
      name: text(w.name),
      category: w.category ?? '',
      shooter: text(w.shooter),
      shooterType: text(w.shooterType),
      side: w.side ?? 'neutral',
      count: isNumber(w.count) ? w.count : 1,
      altitude: isNumber(w.altitude) ? w.altitude : undefined,
      heading: isNumber(w.heading) ? w.heading : undefined,
      speed: isNumber(w.speed) ? w.speed : undefined,
    }))

  // Supply per side, the players' side first; an empty Lua table comes as `[]`, so only an object is read
  const rawSupply = block.supply && !Array.isArray(block.supply) ? block.supply : {}
  const supply = Object.entries(rawSupply)
    .filter(([, v]) => v && typeof v === 'object')
    .sort(([a], [b]) => (a === own ? -1 : b === own ? 1 : a.localeCompare(b)))
    .map(([side, v]) => ({
      side,
      own: side === own,
      stock: isNumber(v.stock) ? v.stock : undefined,
      perHour: isNumber(v.per_hour) ? v.per_hour : undefined,
      factories: list<NonNullable<CampaignSideSupply['factories']>[number]>(v.factories),
      routes: list<NonNullable<CampaignSideSupply['routes']>[number]>(v.routes),
      deliveries: list<NonNullable<CampaignSideSupply['deliveries']>[number]>(v.deliveries).map((d) => ({
        ...d,
        path: toPoints(d?.route),
      })),
    }))

  const center: LatLon | null = zones.length
    ? [zones.reduce((s, z) => s + z.lat, 0) / zones.length, zones.reduce((s, z) => s + z.lon, 0) / zones.length]
    : null

  return {
    zones,
    connections,
    convoys,
    front,
    territory,
    players,
    ejected,
    support,
    bullseyes,
    units,
    aircraft,
    losses,
    impacts,
    weapons,
    supply,
    playerSide: own,
    updated: isNumber(block.updated) ? block.updated : undefined,
    center,
  }
}

/**
 * Where a convoy's truck goes on its line (PRD point 13): the projection of its lead vehicle (the one nearest the
 * target) onto the segment from origin to target, clamped to it. Its vehicles are the `units` of kind `convoy` of
 * its side and its `group` when the convoy names one; otherwise those heading for its zone, but only when no other
 * convoy of that side heads there too (VMCT's convoy entries carried no group until then). No vehicle known (the
 * public view, an undetected enemy convoy) or no telling them apart: two thirds of the line, a stand-in.
 */
function convoyTruck(
  convoy: Omit<MapConvoy, 'pos' | 'placed' | 'ambiguous'>,
  all: Omit<MapConvoy, 'pos' | 'placed' | 'ambiguous'>[],
  units: MapUnit[],
): { pos: LatLon; placed: boolean; ambiguous: boolean } {
  const { from, to } = convoy
  const along = (t: number): LatLon => [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]
  const sameTarget = all.filter((c) => c.side === convoy.side && c.toName === convoy.toName)
  const vehicles = units.filter(
    (u) =>
      u.kind === 'convoy' &&
      u.side === convoy.side &&
      // by its group, or by its zone when one of the two carries no group's name (an enemy's, below Maître de jeu)
      ((convoy.group && (u.groupKey || u.group) === convoy.group) ||
        ((!convoy.group || !u.group) && sameTarget.length === 1 && u.zone === convoy.toName)),
  )
  const ambiguous = !convoy.group && sameTarget.length > 1
  if (vehicles.length === 0) return { pos: along(2 / 3), placed: false, ambiguous }
  // a local flat projection (longitude shrunk by the cosine of the latitude): the lines are tens of kilometres
  const k = Math.cos((((from[0] + to[0]) / 2) * Math.PI) / 180)
  const flat = (p: LatLon) => [(p[1] - from[1]) * k, p[0] - from[0]]
  const gap = (p: LatLon) => Math.hypot(p[0] - to[0], (p[1] - to[1]) * k)
  const lead = vehicles.reduce((best, u) => (gap(u.pos) < gap(best.pos) ? u : best))
  const [dx, dy] = flat(to)
  const [px, py] = flat(lead.pos)
  const length = dx * dx + dy * dy
  const t = length > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / length)) : 0
  return { pos: along(t), placed: true, ambiguous }
}

/**
 * The line to show above the map, or null when the data is fresh and the server runs. A paused server (the
 * bot's `Paused` status, as on the servers pages) saves nothing since time stands still: its old save is told
 * as a pause, not as frozen data.
 */
export function freshnessState(
  data: Pick<CampaignData, 'stale' | 'server_status'>,
): 'stopped' | 'paused' | 'stale' | null {
  const running = data.server_status === 'Running' || data.server_status === 'Paused'
  if (data.server_status && !running) return 'stopped'
  if (!data.stale) return null
  return data.server_status === 'Paused' ? 'paused' : 'stale'
}

/**
 * How much a marker says at a zoom level: its icon alone from afar (the whole theatre), its name closer, its
 * name and details (a player's aircraft) up close.
 */
export function labelLevel(zoom: number): 'icon' | 'name' | 'detail' {
  if (zoom < 8) return 'icon'
  return zoom < 10 ? 'name' : 'detail'
}

/**
 * How old the data looks in the toolbar: fresh while the bot's one-minute save and the backend's 30 s cache can
 * explain the age, ageing up to five minutes, stale beyond.
 */
export function freshnessLevel(ageSeconds: number): 'fresh' | 'ageing' | 'stale' {
  if (ageSeconds < 120) return 'fresh'
  return ageSeconds < 300 ? 'ageing' : 'stale'
}

/** A duration the bot gives in seconds, as `45 s`, `12 min` or `1 h 05`; anything else is shown as written. */
export function formatDuration(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return value == null ? '' : String(value)
  const seconds = Math.max(0, Math.round(value))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`
}

/** South-west and north-east corners, in degrees (latitude, longitude) */
export type TileBounds = [[number, number], [number, number]]

export interface Basemap {
  url: string
  minNativeZoom: number
  maxNativeZoom: number
  bounds: TileBounds
  attribution: string
}

// DCS Olympus' tile sets, by theatre (name lowercased, without spaces, dashes or underscores).
// Checked against maps.dcsolympus.com; whole-theatre coverage of the Caucasus stops at zoom 13.
// `bounds`: the extent of the tiles the set has, read from the index of maps.dcsolympus.com on 2026-12-15 (zooms 11 to
// 13) and rounded inwards by less than a tile, so that Leaflet asks for every existing tile and for
// none outside that rectangle (a set is not quite one: some tiles inside it are missing too).
interface OlympusSet {
  folder: string
  maxNativeZoom: number
  bounds: TileBounds
}
const MARIANAS: OlympusSet = { folder: 'alt-marianasislands', maxNativeZoom: 16, bounds: [[10.488, 137.11], [22.431, 152.226]] }
const OLYMPUS_MAPS: Record<string, OlympusSet> = {
  caucasus: { folder: 'alt-caucasus', maxNativeZoom: 13, bounds: [[40.045, 32.52], [46.437, 46.054]] },
  syria: { folder: 'alt-syria', maxNativeZoom: 16, bounds: [[31.354, 29.883], [37.857, 41.66]] },
  persiangulf: { folder: 'alt-persiangulf', maxNativeZoom: 16, bounds: [[22.269, 47.11], [32.99, 64.511]] },
  marianaislands: MARIANAS,
  marianas: MARIANAS,
  marianaislandswwii: {
    folder: 'alt-MarianaIslandsWWII',
    maxNativeZoom: 16,
    bounds: [[10.661, 137.022], [22.431, 152.314]],
  },
  nevada: { folder: 'alt-nevada', maxNativeZoom: 16, bounds: [[34.017, -119.355], [39.774, -111.446]] },
  normandy: { folder: 'alt-Normandy', maxNativeZoom: 16, bounds: [[48.167, -3.955], [52.16, 3.691]] },
  germanycw: { folder: 'alt-GermanyCW', maxNativeZoom: 16, bounds: [[47.873, 4.922], [56.072, 17.05]] },
}

// The Olympus base map of a theatre, or null when none is known (nothing is guessed)
export function olympusBasemap(theatre: string | null | undefined): Basemap | null {
  const entry = OLYMPUS_MAPS[(theatre ?? '').toLowerCase().replace(/[\s_-]/g, '')]
  if (!entry) return null
  return {
    // through the site's tile cache (deploy/nginx-tiles.conf), which fetches maps.dcsolympus.com/maps/<folder>/...
    url: `/tiles/olympus/${entry.folder}/{z}/{x}/{y}.png`,
    minNativeZoom: 1, // the sets have no zoom 0
    maxNativeZoom: entry.maxNativeZoom,
    bounds: entry.bounds,
    attribution: '&copy; DCS Olympus',
  }
}

// Profiles: a preset of capabilities. The server sends the view of the user's real role (`public`, `advanced`
// or `full`); a profile only FILTERS what was received, with the backend's own rules (`restrict_sitac` and the
// bot's advanced view), to see what that lower level shows. It can never show more than was received.
// Contrôleur is cut from the same view as Pilote (`advanced`): it shows the same data, and differs by its tools, its
// layers, real time and the radar (VMCT FEAT-SITAC-CONTROLLER-PROFILE).
export const PROFILES = ['public', 'advanced', 'controller', 'full'] as const
export type Profile = (typeof PROFILES)[number]

export const CAPABILITIES = {
  advanced: ['ownUnits', 'enemyDetectedUnits', 'ownSupply'],
  full: ['enemyHiddenUnits', 'enemySupply', 'enemyResources'],
} as const
export type Capability = (typeof CAPABILITIES)[keyof typeof CAPABILITIES][number]

/** The capabilities of a profile (each profile has those of the one below it); Public has none. */
export function profileCapabilities(profile: Profile): Capability[] {
  if (profile === 'public') return []
  return [...CAPABILITIES.advanced, ...(profile === 'full' ? CAPABILITIES.full : [])]
}

/** The profiles a user may pick, always the first ones of `PROFILES`: up to the level the server gave them, and
 * Contrôleur for a *controller* on the advanced view; a visitor (or an unknown level) none. */
export function allowedProfiles(view: string | null | undefined, controller = false): Profile[] {
  if (view === 'full') return [...PROFILES]
  if (view !== 'advanced') return []
  return controller ? ['public', 'advanced', 'controller'] : ['public', 'advanced']
}

/** Whether a profile carries the controller's tools: the contact cards, the control zones, the tactical notes and the
 * choice of the side. The user's role is checked apart, and again by the backend. */
export function hasControllerTools(profile: Profile): boolean {
  return profile === 'controller' || profile === 'full'
}

/** The profile a campaign's map starts on: Maître de jeu for a game master, whose tools are there, else Public. A
 * controller's, and a server's live map, start elsewhere (`useCampaignProfile`). */
export function defaultProfile(view?: string | null): Profile {
  return view === 'full' ? 'full' : 'public'
}

/** The units where `own` last saw them, as the bot cuts them for a side (VMCT FEAT-SITAC-GROUND-CONTACTS): only the game
 * master's view carries `contacts`. A lost one without a place is left out. */
function asLastSeen(units: CampaignUnit[], own: string): CampaignUnit[] {
  return units.flatMap((u) => {
    if (!u?.contacts) return [u]
    const { contacts, ...unit } = u
    const contact = unit.side === own ? null : contacts[own]
    if (!contact) return [unit]
    const { age, left, ...place } = contact
    if (age === 0) return [{ ...unit, contact: { age, left } }]
    const { lat, lon } = place
    if (!isNumber(lat) || !isNumber(lon)) return []
    const { mgrs: _mgrs, elevation: _elevation, heading: _heading, speed: _speed, ...rest } = unit
    return [{ ...rest, ...place, lat, lon, contact: { age, left } }]
  })
}

/** An enemy unit without its group's name (VMCT FEAT-SITAC-LIVE-FEEDBACK). */
function withoutEnemyName<T extends CampaignUnit>(unit: T, own: string): T {
  if (!unit || unit.side === own || unit.group === undefined) return unit
  // the group keeps a key, for the threat circles and the tracks; the map never writes it
  const { group, ...rest } = unit
  return { ...rest, group_id: group } as T
}

/** A pilot without what his own side alone is told of him: his fuel, his weapons and his transponder. */
function withoutOwnSideData(player: CampaignPlayer): CampaignPlayer {
  const { fuel: _fuel, weapons: _weapons, iff: _iff, ...rest } = player as CampaignLive['players'][number]
  return rest
}

/** A task for a visitor: a `free` one, or any with a text, without its order, its place, nor its title, made of the order. */
function withoutOrder(mission: CampaignMission): CampaignMission {
  if (!mission || typeof mission !== 'object' || (mission.kind !== 'free' && !('text' in mission))) return mission
  const { title: _title, text: _text, target: _target, ...rest } = mission
  return rest
}

/**
 * The block as the profile shows it, its unticked capabilities (`disabled`) taken out. Own = the players' side.
 * Public: no `units`, no `losses`, no `supply`, only the players' entry of `sides`. Below Maître de jeu, a side loses
 * its `priority_base` (VMCT FEAT-CAMPAIGN-AIR-ECONOMY), as the backend does; its `air` stock goes with its side. `losses` follow the capabilities
 * of `units` (FEAT-CAMPAIGN-SITAC-LOSSES). A capability the profile lacks is ignored.
 * Below Maître de jeu, the `impacts` go and the weapons in flight are the players' side's only, none in Public (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS), and a zone loses `wake_reason` and `bans`, and keeps the `assaults` of the players' side only, as the
 * bot's lower views do.
 * Below Maître de jeu too, the live fuel, weapons and transponder of a pilot are his own side's to read; Public, which
 * has no real time, has them of nobody.
 * What the players' side knows (FEAT-CAMPAIGN-SITAC-ENEMY-VISIBILITY): Public drops a zone's `intel` and `composition`
 * and a convoy's `informed` and `route`, as the bot's public view does; above it, an enemy zone keeps them with
 * `enemyDetectedUnits`, a zone of the players' side keeps its composition with `ownUnits`.
 * Below Maître de jeu, an enemy ground unit lost from sight stands where the players' side last saw it (`asLastSeen`).
 * Public drops the order of a game master's task (`withoutOrder`).
 */
export function applyProfile(
  sitac: CampaignSitac,
  profile: Profile,
  disabled: ReadonlySet<Capability>,
): CampaignSitac {
  const has = new Set(profileCapabilities(profile).filter((c) => !disabled.has(c)))
  const own = playerSide(sitac)
  const out: CampaignSitac = { ...sitac }

  if (Array.isArray(sitac.zones))
    out.zones = sitac.zones.map((z) => {
      if (!z || typeof z !== 'object') return z
      const zone = { ...z }
      if (profile !== 'full') {
        delete zone.wake_reason
        // a sortie the AI gave up is the game master's; an assault convoy announced, its side's (the bot's lower views)
        delete zone.bans
        if (Array.isArray(zone.assaults)) zone.assaults = zone.assaults.filter((a) => a?.side === own)
      }
      const known =
        profile !== 'public' && has.has(zone.owner === own ? 'ownUnits' : 'enemyDetectedUnits')
      if (!known) {
        delete zone.intel
        delete zone.composition
      }
      return zone
    })

  if (profile === 'public' && Array.isArray(sitac.convoys))
    out.convoys = sitac.convoys.map((c) => {
      if (!c || typeof c !== 'object') return c
      const { informed: _informed, route: _route, ...rest } = c
      return rest
    })

  if (profile === 'public' && Array.isArray(sitac.missions)) out.missions = sitac.missions.map(withoutOrder)

  const shown = (u: { side?: string; detected?: boolean } | null | undefined) => {
    if (u?.side === own) return has.has('ownUnits')
    return has.has(u?.detected === true ? 'enemyDetectedUnits' : 'enemyHiddenUnits')
  }
  if (profile === 'public') delete out.units
  else if (Array.isArray(sitac.units)) out.units = sitac.units.filter(shown)
  if (profile === 'public') delete out.losses
  else if (Array.isArray(sitac.losses)) out.losses = sitac.losses.filter(shown)
  // below Maître de jeu, an enemy's names are not told, as the bot does (VMCT FEAT-SITAC-LIVE-FEEDBACK)
  if (profile !== 'full') {
    if (Array.isArray(out.units)) out.units = asLastSeen(out.units, own).map((u) => withoutEnemyName(u, own))
    if (Array.isArray(out.losses)) out.losses = out.losses.map((u) => withoutEnemyName(u, own))
    // the airfields of the players' side only (VMCT FEAT-SITAC-ATC-OWN-SIDE)
    if (Array.isArray(sitac.airfields)) out.airfields = sitac.airfields.filter((a) => a?.side === own)
    if (Array.isArray(sitac.players))
      out.players = sitac.players.map((p) =>
        !p || (profile !== 'public' && p.coalition === own) ? p : withoutOwnSideData(p),
      )
  }
  // the impacts are the game master's, the weapons in flight those of the side that fired them, above Public (VMCT
  // FEAT-CAMPAIGN-SITAC-WEAPONS), as the backend
  if (profile !== 'full') {
    delete out.impacts
    if (profile === 'public') delete out.weapons
    else if (Array.isArray(sitac.weapons)) out.weapons = sitac.weapons.filter((w) => w?.side === own)
  }
  // on a server's map the enemy's bullseye is the game master's (VMCT FEAT-SITAC-LIVE-GAPS), as the bot does; a
  // campaign's block gives both to everyone
  if (profile !== 'full' && sitac.live_only && sitac.bullseye)
    out.bullseye = Object.fromEntries(Object.entries(sitac.bullseye).filter(([side]) => side === own))

  if (sitac.sides && typeof sitac.sides === 'object' && !Array.isArray(sitac.sides))
    out.sides = Object.fromEntries(
      Object.entries(sitac.sides)
        .filter(([side]) => side === own || has.has('enemyResources'))
        .map(([side, values]) => {
          if (profile === 'full' || !values || typeof values !== 'object') return [side, values]
          const { priority_base: _priority, ...rest } = values
          return [side, rest]
        }),
    )

  if (profile === 'public') delete out.supply
  else if (sitac.supply && typeof sitac.supply === 'object' && !Array.isArray(sitac.supply)) {
    const supply: NonNullable<CampaignSitac['supply']> = {}
    for (const [side, v] of Object.entries(sitac.supply)) {
      if (!v || typeof v !== 'object') continue
      if (side === own) {
        if (has.has('ownSupply')) supply[side] = v
        continue
      }
      const kept: CampaignSideSupply = {}
      if (has.has('enemySupply')) {
        if (v.factories !== undefined) kept.factories = v.factories
        if (v.routes !== undefined) kept.routes = v.routes
        if (v.deliveries !== undefined) kept.deliveries = v.deliveries
      }
      if (has.has('enemyResources')) {
        if (v.stock !== undefined) kept.stock = v.stock
        if (v.per_hour !== undefined) kept.per_hour = v.per_hour
        if (v.air_stock !== undefined) kept.air_stock = v.air_stock
        if (v.air_per_hour !== undefined) kept.air_per_hour = v.air_per_hour
      }
      if (Object.keys(kept).length) supply[side] = kept
    }
    out.supply = supply
  }
  return out
}

/** The key of a server's live map (VMCT FEAT-SITAC-LIVE-ANY-MISSION): the campaign map's routes serve it. */
export function serverLiveKey(serverName: string): string {
  return `server:${serverName}`
}

/** Whether a key is a server's live map rather than a campaign. */
export function isServerLiveKey(key: string): boolean {
  return key.startsWith('server:')
}

/** Whether a DCS server runs a mission whose live map can be opened: the bot's status of a running or paused one. */
export function hasLiveMap(status: string | null | undefined): boolean {
  return status === 'Running' || status === 'Paused'
}

export interface ServerMapLink {
  to: RouteLocationRaw
  title: string
}

// Where the campaign map icon of a server that runs a campaign (#356) leads: the map of the campaign its mission says it
// runs; else, not saved yet, the list of campaigns.
export function serverMapLink(key: string | null): ServerMapLink {
  return { to: key ? { name: 'campaign', params: { campaignKey: key } } : { name: 'campaigns' }, title: 'Carte de campagne' }
}

type Translate = (key: string, params?: Record<string, string | number>, fallback?: string) => string

/**
 * The lines a zone's popup shows of what the players' side knows (FEAT-CAMPAIGN-SITAC-ENEMY-VISIBILITY): the level on an
 * enemy zone, « Renseigné » (its garrison known) or « Détecté » (its units on the map), with the minutes left; then the
 * composition of a zone it knows, a line per type, an air defence type by its NATO name (VMCT FEAT-SITAC-NATO-NAMES).
 * Nothing when the view carries neither (the public one).
 */
export function zoneIntelLines(zone: CampaignZone, t: Translate, names: UnitNameFile | null = null): string[] {
  const lines: string[] = []
  const level = zone.intel?.level
  if (level === 'informed' || level === 'detected')
    lines.push(
      t(level === 'detected' ? 'intelDetected' : 'intelInformed', {
        min: Math.max(1, Math.ceil((zone.intel?.seconds ?? 0) / 60)),
      }),
    )
  for (const line of list<NonNullable<CampaignZone['composition']>[number]>(zone.composition))
    if (line?.type) lines.push(t('compositionLine', { type: typeText(line.type, names), n: line.count ?? 0 }))
  return lines
}

/** A height in feet and metres, as the coordinates panel shows it (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION): `1260 ft (384 m)`. */
export function formatHeight(meters: number): string {
  return `${Math.round(meters * 3.28084)} ft (${Math.round(meters)} m)`
}

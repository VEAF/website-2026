// The controller's scope on the real-time campaign map (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part B, LotATC's interface
// without its radar simulation): pure computations, drawn by `CampaignScopeLayer`. Headings are degrees TRUE (VMCT
// turns the DCS map's north into the true one), speeds are ground speeds in m/s, altitudes metres above sea level.
import type { CampaignSitac, CampaignTransponder, CampaignUnit, LatLon } from '@/types/campaign'
import { bearingDegrees, distanceMeters, type DistanceUnit } from '@/utils/mapTools'
import { playerSide } from '@/utils/campaign'

const EARTH_RADIUS = 6371000 // metres, as `mapTools`
export const NAUTICAL_MILE = 1852
const FEET = 3.28084
const KNOTS = 1.943844
const rad = (deg: number) => (deg * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** The point `meters` from `from` along the true `heading` (great circle). */
export function destination(from: LatLon, heading: number, meters: number): LatLon {
  const d = meters / EARTH_RADIUS
  const phi1 = rad(from[0])
  const lambda1 = rad(from[1])
  const theta = rad(heading)
  const phi2 = Math.asin(Math.sin(phi1) * Math.cos(d) + Math.cos(phi1) * Math.sin(d) * Math.cos(theta))
  const lambda2 =
    lambda1 + Math.atan2(Math.sin(theta) * Math.sin(d) * Math.cos(phi1), Math.cos(d) - Math.sin(phi1) * Math.sin(phi2))
  return [deg(phi2), ((deg(lambda2) + 540) % 360) - 180]
}

/** The speed vector's end: where the contact will be in `seconds` at its speed and heading; null without either. */
export function vectorEnd(pos: LatLon, heading: number | undefined, speed: number | undefined, seconds: number): LatLon | null {
  if (!isNumber(heading) || !isNumber(speed) || speed <= 0) return null
  return destination(pos, heading, speed * seconds)
}

/** The minute marks on a speed vector of `seconds`: one at each whole minute before its end. */
export function minuteMarks(pos: LatLon, heading: number | undefined, speed: number | undefined, seconds: number): LatLon[] {
  const marks: LatLon[] = []
  for (let s = 60; s < seconds; s += 60) {
    const mark = vectorEnd(pos, heading, speed, s)
    if (mark) marks.push(mark)
  }
  return marks
}

// --- contacts

export interface ScopeWeapon {
  name: string
  count: number
  kind: string // missile, rocket, bomb, torpedo
}

/** An aircraft of the live table, as the scope draws it. `id` the DCS unit name (the key of its trail and its choices). */
export interface ScopeContact {
  id: string
  name: string // the player's name, or the AI group's
  type: string
  side: string
  kind: 'aircraft' | 'helicopter'
  player: boolean
  group?: string // an enemy's group, the game master's: written in its sheet only
  detected?: boolean // false: an enemy aircraft no radar of the players' side sees (the game master's view)
  pos: LatLon
  mgrs: string | null
  altitude?: number
  pressureAltitude?: number // metres, what an altimeter set to 1013.25 hPa reads: its flight level only
  heading?: number
  speed?: number
  fuel?: number
  weapons?: ScopeWeapon[]
  // a pilot's (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part C): his contact card's callsign, shown in place of his name;
  // his slot's callsign and spawn time; his SRS transponder
  callsign?: string | null
  slotCallsign?: string
  spawnedAt?: number
  iff?: CampaignTransponder
}

// The DCS helicopter modules a player may fly: the players' list carries a type, no family
const HELICOPTER_TYPES = /^(UH-1H|Mi-8|Mi-24|Ka-50|AH-64|SA342|OH58|OH-58|CH-47|UH-60)/

function weaponsOf(value: unknown): ScopeWeapon[] | undefined {
  if (!Array.isArray(value)) return value && typeof value === 'object' ? [] : undefined // Lua's empty table as `{}`
  return value
    .filter((w) => w && typeof w.name === 'string' && isNumber(w.count))
    .map((w) => ({ name: w.name, count: w.count, kind: typeof w.kind === 'string' ? w.kind : '' }))
}

/** The aircraft of the block: the players' (their unit name the id) and the AI aircraft of `units`. */
export function scopeContacts(sitac: CampaignSitac | null | undefined): ScopeContact[] {
  const contacts: ScopeContact[] = []
  const own = playerSide(sitac)
  const players = Array.isArray(sitac?.players) ? sitac.players : []
  players.forEach((p, index) => {
    if (!p || !isNumber(p.latitude) || !isNumber(p.longitude)) return
    const live = p as typeof p & {
      name?: unknown
      heading?: unknown
      speed?: unknown
      fuel?: unknown
      weapons?: unknown
      iff?: unknown
    }
    const type = p.unitType ?? ''
    contacts.push({
      id: typeof live.name === 'string' && live.name ? live.name : `player:${p.playerName ?? index}`,
      name: p.playerName ?? '?',
      type,
      side: p.coalition ?? 'neutral',
      kind: HELICOPTER_TYPES.test(type) ? 'helicopter' : 'aircraft',
      player: true,
      pos: [p.latitude, p.longitude],
      mgrs: null,
      altitude: isNumber(p.altitude) ? p.altitude : undefined,
      pressureAltitude: isNumber(p.pressure_altitude) ? p.pressure_altitude : undefined,
      heading: isNumber(live.heading) ? live.heading : undefined,
      speed: isNumber(live.speed) ? live.speed : undefined,
      fuel: isNumber(live.fuel) ? live.fuel : undefined,
      weapons: weaponsOf(live.weapons),
      slotCallsign: typeof p.callsign === 'string' && p.callsign ? p.callsign : undefined,
      spawnedAt: isNumber(p.spawnedAt) ? p.spawnedAt : undefined,
      iff: live.iff && typeof live.iff === 'object' ? (live.iff as CampaignTransponder) : undefined,
    })
  })
  const units = Array.isArray(sitac?.units) ? sitac.units : []
  units.forEach((u: CampaignUnit & { name?: unknown }, index) => {
    if (!u || u.kind !== 'aircraft' || !isNumber(u.lat) || !isNumber(u.lon)) return
    contacts.push({
      id: typeof u.name === 'string' && u.name ? u.name : `${u.group ?? u.group_id ?? 'aircraft'}#${index}`,
      // an enemy is named by its type on the map and in the lists (VMCT FEAT-SITAC-LIVE-FEEDBACK); its group, which
      // the game master's view alone carries, is for its sheet
      name: (u.side === own ? u.group : undefined) ?? u.type ?? '?',
      group: u.side === own ? undefined : u.group,
      type: u.type ?? '',
      side: u.side ?? 'neutral',
      kind: u.role === 'helicopter' ? 'helicopter' : 'aircraft',
      player: false,
      detected: u.detected,
      pos: [u.lat, u.lon],
      mgrs: typeof u.mgrs === 'string' ? u.mgrs : null,
      altitude: isNumber(u.altitude) ? u.altitude : undefined,
      pressureAltitude: isNumber(u.pressure_altitude) ? u.pressure_altitude : undefined,
      heading: isNumber(u.heading) ? u.heading : undefined,
      speed: isNumber(u.speed) ? u.speed : undefined,
    })
  })
  return contacts
}

// --- trails

export interface TrailPoint {
  at: number // ms since the epoch
  pos: LatLon
}

/**
 * Keeps each contact's last positions (`trails`, by contact id), one every `intervalSeconds`, over `keepSeconds`;
 * a contact that left the feed loses its trail.
 */
export function updateTrails(
  trails: Map<string, TrailPoint[]>,
  contacts: Pick<ScopeContact, 'id' | 'pos'>[],
  now: number,
  keepSeconds: number,
  intervalSeconds: number,
): void {
  const present = new Set(contacts.map((c) => c.id))
  for (const id of [...trails.keys()]) if (!present.has(id)) trails.delete(id)
  for (const c of contacts) {
    const trail = trails.get(c.id) ?? []
    const last = trail[trail.length - 1]
    if (!last || now - last.at >= intervalSeconds * 1000) trail.push({ at: now, pos: c.pos })
    const kept = trail.filter((p) => now - p.at <= keepSeconds * 1000)
    trails.set(c.id, kept)
  }
}

/** In a replay, the clock moved by more than a play would (a seek, a step back): the trail kept no longer leads to
 * where the contacts are, and is built again from the recorded past (FEAT-SITAC-REPLAY-LIVE-TOOLS 01). */
export const TRAIL_JUMP_S = 10
export function trailJumped(last: number | null, now: number, intervalSeconds: number): boolean {
  return last === null || now < last || now - last > Math.max(TRAIL_JUMP_S, 2 * intervalSeconds) * 1000
}

/** The times (ms) a trail is sampled at before *now*, oldest first: one every `intervalSeconds` over `keepSeconds`. */
export function trailTimes(now: number, keepSeconds: number, intervalSeconds: number): number[] {
  if (keepSeconds <= 0 || intervalSeconds <= 0) return []
  const times: number[] = []
  for (let k = Math.floor(keepSeconds / intervalSeconds); k >= 1; k--) times.push(now - k * intervalSeconds * 1000)
  return times
}

/** The trails of the contacts seen at each sampled time (the pictures of the recorded past, oldest first). */
export function trailsFrom(samples: { at: number; contacts: Pick<ScopeContact, 'id' | 'pos'>[] }[]): Map<string, TrailPoint[]> {
  const trails = new Map<string, TrailPoint[]>()
  for (const { at, contacts } of samples)
    for (const c of contacts) {
      const trail = trails.get(c.id) ?? []
      trail.push({ at, pos: c.pos })
      trails.set(c.id, trail)
    }
  return trails
}

// --- the data block

export const BLOCK_FIELDS = ['name', 'type', 'altitude', 'speed', 'heading', 'transponder', 'fuel', 'weapons'] as const
export type BlockField = (typeof BLOCK_FIELDS)[number]
export type BlockLevel = 'short' | 'full'
export interface BlockChoice {
  short: BlockField[]
  full: BlockField[]
}
// David, 2026-12-11: every field but the type; as LotATC, a short block at rest (the name and the altitude)
export const DEFAULT_BLOCK: BlockChoice = {
  short: ['name', 'altitude'],
  full: ['name', 'altitude', 'speed', 'heading', 'transponder', 'fuel', 'weapons'],
}

/** A contact's own choice: absent, it follows the global one; `hidden` loses its block; `own` has its fields. */
export type ContactBlock = { mode: 'hidden' } | { mode: 'own'; short: BlockField[]; full: BlockField[] }

/** The fields a contact's block shows at a level; null when its block is hidden. */
export function blockFields(global: BlockChoice, own: ContactBlock | undefined, level: BlockLevel): BlockField[] | null {
  if (own?.mode === 'hidden') return null
  const choice = own?.mode === 'own' ? own : global
  return BLOCK_FIELDS.filter((f) => choice[level].includes(f))
}

// --- the sheet that opens on a click (VMCT FEAT-SITAC-CARD-CONTENT)

// What a user may hide on a sheet: the lines under the speed, the BRAA list, and the contact card's fields. The name,
// the callsign, the type and side, altitude, speed and heading, « non détecté », the buttons, the label's choice and
// the respawn question always stay.
export const SHEET_FIELDS = [
  'group',
  'fuel',
  'weapons',
  'bullseye',
  'braa',
  'transponder',
  'position',
  'mission',
  'zone',
  'report',
  'notes',
] as const
export type SheetField = (typeof SHEET_FIELDS)[number]
// those of a sheet without a contact card: what a pilot, or the public, can see
export const PLAIN_SHEET_FIELDS: readonly SheetField[] = ['group', 'fuel', 'weapons', 'bullseye', 'braa']

/** The fields among `fields` that `hidden` takes off a sheet. */
export function hiddenOn(hidden: readonly SheetField[], fields: readonly SheetField[]): SheetField[] {
  return fields.filter((f) => hidden.includes(f))
}

/** A BRAA's altitude in the settings' unit, as it is read on the radio: feet with nautical miles, metres with
 * kilometres; to 100 ft or 10 m. */
export function formatAltitude(meters: number, unit: DistanceUnit): string {
  return unit === 'nm' ? `${Math.round((meters * FEET) / 100) * 100} ft` : `${Math.round(meters / 10) * 10} m`
}

/**
 * An aircraft's altitude on its sheet, its block and the contacts' list: a flight level with nautical miles (`FL045`),
 * metres above sea level with kilometres. The level is `pressureMeters`, the altitude on 1013.25 hPa the mission sends
 * (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS 06); without it, an older mission, the altitude above sea level, uncorrected. The
 * feed does not say who is on the ground, so a parked aircraft reads a level too; below zero, `FL000`.
 */
export function formatFlightLevel(meters: number, unit: DistanceUnit, pressureMeters?: number): string {
  if (unit !== 'nm') return formatAltitude(meters, unit)
  return `FL${String(Math.max(0, Math.round(((pressureMeters ?? meters) * FEET) / 100))).padStart(3, '0')}`
}

/** Ground speed in the settings' unit: knots with nautical miles, km/h with kilometres. */
export function formatSpeed(mps: number, unit: DistanceUnit): string {
  return unit === 'nm' ? `${Math.round(mps * KNOTS)} kt` : `${Math.round(mps * 3.6)} km/h`
}

/** A heading on three digits, as a controller says it: 045, north as 360. */
export function formatHeading(heading: number): string {
  const whole = Math.round(((heading % 360) + 360) % 360)
  return String(whole === 0 ? 360 : whole).padStart(3, '0')
}

export function formatFuel(fuel: number): string {
  return `${Math.round(fuel * 100)} %`
}

/** `AIM-120C×4 AIM-9X×2`; « — » with nothing left. */
export function formatWeapons(weapons: ScopeWeapon[]): string {
  return weapons.length ? weapons.map((w) => `${w.name}×${w.count}`).join(' ') : '—'
}

/** The missiles a contact carries now, summed; undefined when its weapons are not known. */
export function missilesOf(contact: Pick<ScopeContact, 'weapons'>): number | undefined {
  return contact.weapons?.filter((w) => w.kind === 'missile').reduce((sum, w) => sum + w.count, 0)
}

/** Low fuel: below `percent` of a full internal tank. */
export function fuelLow(fuel: number | undefined, percent: number): boolean {
  return isNumber(fuel) && fuel * 100 < percent
}

/**
 * No missile left (« Winchester »): the contact carried missiles once in this page's feed and carries none now. A
 * bomb-only aircraft is not Winchester. `seen` keeps the contacts that carried missiles, by id.
 */
export function winchester(contact: Pick<ScopeContact, 'id' | 'weapons'>, seen: Set<string>): boolean {
  const missiles = missilesOf(contact)
  if (missiles === undefined) return false
  if (missiles > 0) seen.add(contact.id)
  return missiles === 0 && seen.has(contact.id)
}

// The lines of a block, each the fields it holds that the choice shows and the contact carries
const BLOCK_LINES: BlockField[][] = [['name', 'type'], ['altitude', 'speed', 'heading'], ['transponder'], ['fuel'], ['weapons']]

/** The text lines of a contact's block, a field the contact does not carry left out. */
export function blockLines(contact: ScopeContact, fields: BlockField[], unit: DistanceUnit): string[] {
  return blockRows(contact, fields, unit).map((row) => row.text)
}

/** The lines of a contact's block, each with the fields it shows (the fuel's or the weapons' alert colour). */
export function blockRows(
  contact: ScopeContact,
  fields: BlockField[],
  unit: DistanceUnit,
): { text: string; fields: BlockField[] }[] {
  const value = (field: BlockField): string => {
    switch (field) {
      case 'name':
        return contact.callsign || contact.name
      case 'type':
        return contact.type
      case 'altitude':
        return isNumber(contact.altitude) ? formatFlightLevel(contact.altitude, unit, contact.pressureAltitude) : ''
      case 'speed':
        return isNumber(contact.speed) ? formatSpeed(contact.speed, unit) : ''
      case 'heading':
        return isNumber(contact.heading) ? formatHeading(contact.heading) : ''
      case 'transponder':
        return contact.iff?.mode3 ? `M3 ${contact.iff.mode3}` : ''
      case 'fuel':
        return isNumber(contact.fuel) ? formatFuel(contact.fuel) : ''
      case 'weapons':
        return contact.weapons ? formatWeapons(contact.weapons) : ''
    }
  }
  return BLOCK_LINES.map((line) => {
    const shown = line.filter((f) => fields.includes(f) && value(f))
    // an enemy is named by its type: once is enough
    if (shown.includes('name') && shown.includes('type') && value('name') === value('type')) shown.splice(shown.indexOf('type'), 1)
    return { text: shown.map(value).join(' '), fields: shown }
  }).filter((row) => row.text)
}

// --- BRAA and the bullseye

/**
 * The magnetic variation of the theatre, in degrees east (true = magnetic + variation): what the ATIS of the
 * campaign's airfields gives (`wind_from_true` − `wind_from_mag`), averaged; the mission's weather when no airfield
 * has one; null when nothing tells it (no wind, a calm everywhere).
 */
export function magneticVariation(sitac: CampaignSitac | null | undefined): number | null {
  const diffs: number[] = []
  const add = (w: { wind_from_true?: number; wind_from_mag?: number; calm?: boolean } | undefined) => {
    if (!w || w.calm || !isNumber(w.wind_from_true) || !isNumber(w.wind_from_mag)) return
    diffs.push(((w.wind_from_true - w.wind_from_mag + 540) % 360) - 180)
  }
  for (const z of Array.isArray(sitac?.zones) ? sitac.zones : []) add(z?.weather)
  if (!diffs.length) add(sitac?.weather)
  return diffs.length ? diffs.reduce((s, d) => s + d, 0) / diffs.length : null
}

/** A true bearing as the user reads it: magnetic when asked and the variation is known. */
export function shownBearing(trueBearing: number, variation: number | null, magnetic: boolean): number {
  return magnetic && variation != null ? (((trueBearing - variation) % 360) + 360) % 360 : trueBearing
}

export interface Moving {
  pos: LatLon
  altitude?: number
  heading?: number
  speed?: number
  ground?: boolean // a symbol of the ground: no altitude, and it intercepts nothing
}

/**
 * Seconds for `from` to reach `to` at its own speed, `to` holding its heading and speed (a flat local frame: the
 * ranges are tens of miles); null when `from` does not move or never catches it.
 */
export function interceptSeconds(from: Moving, to: Moving): number | null {
  if (!isNumber(from.speed) || from.speed <= 0) return null
  const range = distanceMeters(from.pos, to.pos)
  if (range === 0) return 0
  const b = rad(bearingDegrees(from.pos, to.pos))
  const dx = range * Math.sin(b)
  const dy = range * Math.cos(b)
  const tv = isNumber(to.speed) && isNumber(to.heading) ? to.speed : 0
  const vx = tv * Math.sin(rad(to.heading ?? 0))
  const vy = tv * Math.cos(rad(to.heading ?? 0))
  const a = vx * vx + vy * vy - from.speed * from.speed
  const bb = 2 * (dx * vx + dy * vy)
  const c = dx * dx + dy * dy
  if (Math.abs(a) < 1e-9) {
    const t = -c / bb
    return bb < 0 && t > 0 ? t : null
  }
  const disc = bb * bb - 4 * a * c
  if (disc < 0) return null
  const roots = [(-bb - Math.sqrt(disc)) / (2 * a), (-bb + Math.sqrt(disc)) / (2 * a)].filter((t) => t > 0)
  return roots.length ? Math.min(...roots) : null
}

export interface Braa {
  bearing: number // degrees, true or magnetic as asked
  range: number // metres
  altitude?: number // the target's, metres
  intercept: number | null // seconds, only under an hour
}

/** Bearing, range, altitude of `to` seen from `from`, and the time to intercept when under one hour. */
export function braa(from: Moving, to: Moving, variation: number | null, magnetic: boolean): Braa {
  // a truck or a ship intercepts nothing
  const t = from.ground ? null : interceptSeconds(from, to)
  return {
    bearing: shownBearing(bearingDegrees(from.pos, to.pos), variation, magnetic),
    range: distanceMeters(from.pos, to.pos),
    altitude: to.altitude,
    intercept: t != null && t < 3600 ? t : null,
  }
}

/** A range in the settings' unit, whole: `42 NM`, `78 km`; `fine`, to a tenth under ten (`0.4 NM`): two symbols on the
 * ground are often less than a mile apart. */
export function formatRange(meters: number, unit: DistanceUnit, fine = false): string {
  const value = meters / (unit === 'nm' ? NAUTICAL_MILE : 1000)
  return `${fine && value < 9.95 ? value.toFixed(1) : Math.round(value)} ${unit === 'nm' ? 'NM' : 'km'}`
}

/** « B 037/42 NM »: the cursor from the side's bullseye; null without a bullseye or a cursor. */
export function bullseyeReadout(
  bullseye: LatLon | null | undefined,
  cursor: LatLon | null | undefined,
  unit: DistanceUnit,
  variation: number | null,
  magnetic: boolean,
): string | null {
  if (!bullseye || !cursor) return null
  const bearing = shownBearing(bearingDegrees(bullseye, cursor), variation, magnetic)
  const range = distanceMeters(bullseye, cursor)
  const digits = String(Math.round(bearing) % 360).padStart(3, '0')
  return `B ${digits}/${unit === 'nm' ? Math.round(range / NAUTICAL_MILE) : Math.round(range / 1000)}${unit === 'nm' ? ' NM' : ' km'}`
}

/** The players' side bullseye, as `[lat, lon]`; null when the block has none. */
export function ownBullseye(sitac: CampaignSitac | null | undefined): LatLon | null {
  const b = sitac?.bullseye?.[playerSide(sitac)]
  return b && isNumber(b.latitude) && isNumber(b.longitude) ? [b.latitude, b.longitude] : null
}

// A BRAA line's ends: an aircraft (`contact`), a symbol of the ground, or the players' side bullseye. A unit's `id` is
// its name in the view: an enemy's may be the one the mission maker gave it, so it is never shown.
export type PlaceKind = 'unit' | 'note' | 'markpoint' | 'zone' | 'airfield'
export type ScopeRef = { kind: 'contact' | PlaceKind; id: string } | { kind: 'bullseye' }

/** A symbol of the ground the map knows (`scope.places`, written by `CampaignMap`), for a BRAA line. */
export interface ScopePlace extends Moving {
  ref: ScopeRef
  label: string // what the reader may know of it: an enemy unit by its type, never by its group
  shown?: boolean // false: not drawn now (its layer off, a radar filter, the zoom); its lines stay, none can start there
}

/** Where a reference is now, and how it moves; null when it is gone (an aircraft or a unit no longer in the view). */
export function resolveRef(ref: ScopeRef, contacts: ScopeContact[], places: ScopePlace[]): Moving | null {
  if (ref.kind === 'contact') return contacts.find((c) => c.id === ref.id) ?? null
  return places.find((p) => sameRef(p.ref, ref)) ?? null
}

export function sameRef(a: ScopeRef, b: ScopeRef): boolean {
  if (a.kind === 'bullseye' || b.kind === 'bullseye') return a.kind === b.kind
  return a.kind === b.kind && a.id === b.id
}

// Which symbol a BRAA line takes when several stand at nearly the same place (`SAME_PLACE_PX`), the first kind first:
// what moves, then what the users placed, then the map's own places
const SNAP_ORDER: ScopeRef['kind'][] = ['contact', 'unit', 'note', 'markpoint', 'bullseye', 'zone', 'airfield']
const SAME_PLACE_PX = 8

/** The symbol a BRAA line takes among `candidates` (`distance` in pixels): the nearest within `reach`, or the first in
 * SNAP_ORDER of those as near as it, give or take SAME_PLACE_PX. */
export function nearestRef<T extends { ref: ScopeRef; distance: number }>(candidates: T[], reach: number): T | null {
  const near = candidates.filter((c) => c.distance <= reach)
  const nearest = Math.min(...near.map((c) => c.distance))
  const rank = (c: T) => SNAP_ORDER.indexOf(c.ref.kind)
  return (
    near
      .filter((c) => c.distance <= nearest + SAME_PLACE_PX)
      .sort((a, b) => rank(a) - rank(b) || a.distance - b.distance)[0] ?? null
  )
}

// A BRAA line goes a minute after an aircraft or a unit at one of its ends left the view
export const BRAA_LOST_MS = 60_000

export interface BraaLine {
  id: number
  from: ScopeRef
  to: ScopeRef
  lostAt: number | null // when an end left the feed (ms), the line then dashed
  names?: { from: string; to: string } // its ends' names when it was drawn, for an end since gone
}

/** The lines still kept at `now`, each with `lostAt` set (or cleared) by whether its ends are still there. A fixed
 * place gone (a note or a markpoint deleted, a field no longer held) takes its line with it at once. */
export function ageBraaLines(
  lines: BraaLine[],
  contacts: ScopeContact[],
  places: ScopePlace[],
  now: number,
): BraaLine[] {
  const moves = (ref: ScopeRef) => ref.kind === 'contact' || ref.kind === 'unit'
  const there = (ref: ScopeRef) => resolveRef(ref, contacts, places) !== null
  return lines
    .filter((line) => [line.from, line.to].every((ref) => moves(ref) || there(ref)))
    .map((line) => {
      const present = there(line.from) && there(line.to)
      return { ...line, lostAt: present ? null : (line.lostAt ?? now) }
    })
    .filter((line) => line.lostAt == null || now - line.lostAt < BRAA_LOST_MS)
}

/** A contact's BRAA lines (VMCT FEAT-SITAC-BRAA-ON-SHEET): those starting or ending on it, each with its other end
 * and whether the contact is the line's start. The same lines as the Radar panel's BRAA tab, never a copy. */
export interface ContactBraa {
  line: BraaLine
  other: ScopeRef
  outbound: boolean // the contact is the line's start
}

export function braaLinesOf(lines: BraaLine[], contactId: string): ContactBraa[] {
  const mine = (ref: ScopeRef) => ref.kind === 'contact' && ref.id === contactId
  return lines.flatMap((line): ContactBraa[] => {
    if (mine(line.from)) return [{ line, other: line.to, outbound: true }]
    if (mine(line.to)) return [{ line, other: line.from, outbound: false }]
    return []
  })
}

/** How a BRAA end is named: the bullseye, a place's label, a contact's callsign or name; once gone, the name it `had`,
 * never its id. */
export function refLabel(
  ref: ScopeRef,
  contacts: Pick<ScopeContact, 'id' | 'name' | 'callsign'>[],
  places: ScopePlace[],
  bullseye: string,
  had?: string,
): string {
  if (ref.kind === 'bullseye') return bullseye
  const contact = ref.kind === 'contact' ? contacts.find((c) => c.id === ref.id) : undefined
  const label = contact ? contact.callsign || contact.name : places.find((p) => sameRef(p.ref, ref))?.label
  return label || had || '?'
}

// --- filters

export interface ScopeFilters {
  altitudeMin: number | null // metres
  altitudeMax: number | null
  speedMin: number | null // m/s
  speedMax: number | null
  kinds: { aircraft: boolean; helicopter: boolean; ground: boolean }
  sides: { blue: boolean; red: boolean }
  mode: 'fade' | 'hidden'
  opacity: number // a faded contact's, 0 to 1
}

export const DEFAULT_FILTERS: ScopeFilters = {
  altitudeMin: null,
  altitudeMax: null,
  speedMin: null,
  speedMax: null,
  kinds: { aircraft: true, helicopter: true, ground: true },
  sides: { blue: true, red: true },
  mode: 'fade',
  opacity: 0.3,
}

export type FilterVerdict = 'show' | 'fade' | 'hide'

/**
 * Whether a contact passes the filters: its kind and side ticked, its altitude (an air contact's) and its speed inside
 * their bands. A value the contact does not carry passes its band. Left out: faded or hidden, as the setting says.
 */
export function filterVerdict(
  item: { kind: 'aircraft' | 'helicopter' | 'ground'; side: string; altitude?: number; speed?: number },
  filters: ScopeFilters,
): FilterVerdict {
  const inBand = (value: number | undefined, min: number | null, max: number | null) =>
    !isNumber(value) || ((min == null || value >= min) && (max == null || value <= max))
  const side = filters.sides[item.side as 'blue' | 'red']
  const passes =
    filters.kinds[item.kind] &&
    side !== false &&
    (item.kind === 'ground' || inBand(item.altitude, filters.altitudeMin, filters.altitudeMax)) &&
    inBand(item.speed, filters.speedMin, filters.speedMax)
  if (passes) return 'show'
  return filters.mode === 'hidden' ? 'hide' : 'fade'
}

// --- the track list

export const CONTACT_COLUMNS = ['name', 'type', 'altitude', 'speed', 'heading', 'bullseye'] as const
export type ContactColumn = (typeof CONTACT_COLUMNS)[number]

/** The contacts whose name or type holds `query` (case and accents ignored). */
export function searchContacts<T extends Pick<ScopeContact, 'name' | 'type'>>(contacts: T[], query: string): T[] {
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  const q = fold(query.trim())
  return q ? contacts.filter((c) => fold(`${c.name} ${c.type}`).includes(q)) : contacts
}

/** Sorted by a column (a contact without the value last), `bullseye` the range from the side's bullseye. */
export function sortContacts<T extends ScopeContact>(
  contacts: T[],
  column: ContactColumn,
  ascending: boolean,
  bullseye: LatLon | null,
): T[] {
  const key = (c: T): string | number | undefined => {
    if (column === 'name' || column === 'type') return c[column].toLowerCase()
    if (column === 'bullseye') return bullseye ? distanceMeters(bullseye, c.pos) : undefined
    return c[column]
  }
  return [...contacts].sort((a, b) => {
    const ka = key(a)
    const kb = key(b)
    if (ka === undefined || kb === undefined) return ka === kb ? 0 : ka === undefined ? 1 : -1
    const order = ka < kb ? -1 : ka > kb ? 1 : 0
    return ascending ? order : -order
  })
}

/** « Suivre »: follows the contact it is set on until the user pans the map, or the contact leaves the feed. */
export function followAfter(
  following: string | null,
  event: { kind: 'follow'; id: string } | { kind: 'unfollow' } | { kind: 'pan' } | { kind: 'feed'; ids: string[] },
): string | null {
  if (event.kind === 'follow') return event.id
  if (event.kind === 'feed') return following && event.ids.includes(following) ? following : null
  return null
}

// Range rings around a selected contact, in nautical miles
export const RANGE_RINGS_NM = [5, 10, 20]

// --- threat circles

export interface ThreatCircle {
  side: string
  group: string
  pos: LatLon
  radius: number // metres
  opacity: number // its unit's: under 1 once lost from sight
}

/** One circle per air defence site (its group): at its unit of widest reach, of that reach; of several, one seen now
 * rather than one lost from sight. */
export function threatCircles(
  units: { side: string; group: string; pos: LatLon; threat?: number; opacity?: number }[],
): ThreatCircle[] {
  const widest = new Map<string, ThreatCircle>()
  for (const u of units) {
    if (!isNumber(u.threat) || u.threat <= 0) continue
    const key = `${u.side}|${u.group}`
    const best = widest.get(key)
    const opacity = u.opacity ?? 1
    if (!best || u.threat > best.radius || (u.threat === best.radius && opacity > best.opacity))
      widest.set(key, { side: u.side, group: u.group, pos: u.pos, radius: u.threat, opacity })
  }
  return [...widest.values()]
}

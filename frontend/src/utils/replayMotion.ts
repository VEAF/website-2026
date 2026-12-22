// The aircraft of a replay between two recorded frames: the frames come every second or two, and a symbol that waited
// for the next one would jump. Each aircraft is placed on the line between its last recorded place and the next one,
// by the times they were true at: a frame's, less the age its tables had when it was read (`players_age_seconds`).
//
// The recorder reads about every second a feed sent about every second: the same feed may be read twice, or one never.
// By those times, the first is seen (nothing newer) and left out, and the second is only a longer line; by the times
// of the reads, the symbol would stop then leap.
//
// Nothing is made up where the recording does not say: across a hole or a pause, for an aircraft that appears, goes or
// spawns again, or a leap no aircraft flies, the symbol stays on its last recorded place, then takes the next one.
import type { LatLon } from '@/types/campaign'
import type { ReplayWindow } from '@/types/sitacReplay'

type Frame = Record<string, unknown>
type Row = Record<string, unknown>

/** Where an aircraft is at the moment shown. */
export interface Place {
  pos: LatLon
  heading?: number
  altitude?: number
}

interface Mover extends Place {
  life: string // another spawn, aircraft or side under the same name is another aircraft
}

interface Sample {
  at: number // s
  read: number // s, the time of its line
  frame: Frame
}

/** Two frames nearer than this carry the same feed: the mission sends one a second. */
export const SAME_FEED_S = 0.5
/** Over this between two frames (s), the recording has a hole. */
export const HOLE_S = 6
/** No aircraft flies this fast (m/s): a move over it is a leap. */
export const LEAP_MPS = 1000

/** An aircraft by where it was recorded: what the map draws comes from the same rows, whatever the profile left of
 * their names. */
export const placeKey = (pos: LatLon) => `${pos[0]},${pos[1]}`

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const numberOr = (v: unknown) => (isNumber(v) ? v : undefined)
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((r) => r && typeof r === 'object') : [])

const readMovers = new WeakMap<Frame, Map<string, Mover>>()
/** The aircraft of a frame, the players' and the AI's, by who they are. */
function moversOf(frame: Frame): Map<string, Mover> {
  const known = readMovers.get(frame)
  if (known) return known
  const movers = new Map<string, Mover>()
  const add = (name: string, lat: unknown, lon: unknown, row: Row, life: unknown[]) => {
    if (!isNumber(lat) || !isNumber(lon)) return
    let key = name
    for (let n = 2; movers.has(key); n++) key = `${name}#${n}`
    movers.set(key, { pos: [lat, lon], heading: numberOr(row.heading), altitude: numberOr(row.altitude), life: life.join('|') })
  }
  for (const p of rowsOf(frame.players))
    add(`player:${p.playerName ?? p.name}`, p.latitude, p.longitude, p, [p.name, p.spawnedAt, p.unitType, p.coalition])
  for (const a of rowsOf(frame.aircraft)) add(`ai:${a.name ?? `${a.side}|${a.group}|${a.type}`}`, a.lat, a.lon, a, [a.type, a.side])
  readMovers.set(frame, movers)
  return movers
}

function sampleOf(frame: Frame, t: number): Sample | null {
  if (!Array.isArray(frame.players) && !Array.isArray(frame.aircraft)) return null
  return { at: t - (numberOr(frame.players_age_seconds) ?? 0), read: t, frame }
}

const between = (a: number, b: number, f: number) => a + (b - a) * f

/** From one heading to another by the short way round, 0 to 360. */
export function headingBetween(a: number, b: number, f: number): number {
  const turn = ((((b - a) % 360) + 540) % 360) - 180
  return (((a + turn * f) % 360) + 360) % 360
}

function leaps(a: Mover, b: Mover, seconds: number): boolean {
  const north = (b.pos[0] - a.pos[0]) * 111_320
  const east = (b.pos[1] - a.pos[1]) * 111_320 * Math.cos((a.pos[0] * Math.PI) / 180)
  return Math.hypot(north, east) > LEAP_MPS * seconds
}

/** The aircraft's moves over windows that follow one another (the one shown, and its neighbours when they are read). */
export class ReplayMotion {
  private samples: Sample[] = []

  constructor(windows: ReplayWindow[]) {
    for (const w of windows) {
      const last = this.samples[this.samples.length - 1]
      // the frame a window opens on was the last one of the window before
      if (w.frame && (!last || w.since - last.at > HOLE_S)) this.add(sampleOf(w.frame, w.frame_t ?? w.since))
      for (const line of w.lines) if (line.type === 'frame' && line.data) this.add(sampleOf(line.data, line.t))
    }
  }

  private add(sample: Sample | null) {
    if (!sample) return
    // a copy's chunk opens on the frame before it, written again at the time of the next one: the next one is the true one
    if (this.samples[this.samples.length - 1]?.read === sample.read) this.samples.pop()
    const last = this.samples[this.samples.length - 1]
    if (!last || sample.at - last.at >= SAME_FEED_S) this.samples.push(sample)
  }

  /** The rank of the last sample at or before *t* (s), -1 before the first. */
  private rankAt(t: number): number {
    let low = 0
    let high = this.samples.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.samples[middle].at <= t) low = middle + 1
      else high = middle
    }
    return low - 1
  }

  /** Where the aircraft of *frame*, the one shown, are at *t* (s), by where the frame has them (`placeKey`). */
  places(frame: Frame, t: number): Map<string, Place> {
    const rank = this.rankAt(t)
    const before = this.samples[rank]
    const after = this.samples[rank + 1]
    const seconds = before && after ? after.at - before.at : 0
    const from = before && moversOf(before.frame)
    const to = after && moversOf(after.frame)
    const out = new Map<string, Place>()
    for (const [id, shown] of moversOf(frame)) {
      const a = from?.get(id)
      if (!a || a.life !== shown.life) continue // as recorded
      const b = to?.get(id)
      const moves = b && seconds <= HOLE_S && b.life === a.life && !leaps(a, b, seconds)
      out.set(placeKey(shown.pos), moves ? placeBetween(a, b, (t - before.at) / seconds) : a)
    }
    return out
  }
}

function placeBetween(a: Place, b: Place, f: number): Place {
  return {
    pos: [between(a.pos[0], b.pos[0], f), between(a.pos[1], b.pos[1], f)],
    heading: a.heading !== undefined && b.heading !== undefined ? headingBetween(a.heading, b.heading, f) : a.heading,
    altitude: a.altitude !== undefined && b.altitude !== undefined ? between(a.altitude, b.altitude, f) : a.altitude,
  }
}

/** A frame with its aircraft at these places. */
export function placedFrame(frame: Frame, places: Map<string, Place>): Frame {
  const move = (rows: unknown, lat: string, lon: string) =>
    Array.isArray(rows)
      ? rows.map((row: Row) => {
          const place = row && isNumber(row[lat]) && isNumber(row[lon]) ? places.get(placeKey([row[lat], row[lon]])) : undefined
          return place ? { ...row, [lat]: place.pos[0], [lon]: place.pos[1] } : row
        })
      : rows
  return { ...frame, players: move(frame.players, 'latitude', 'longitude'), aircraft: move(frame.aircraft, 'lat', 'lon') }
}

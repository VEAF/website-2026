// The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): what the map shows at a moment of a recording, laid from
// the window that holds it, the same way the backend lays a keyframe (`sitac_store._State`). Times in ms here, epoch
// seconds in the lines (`t`).
import type { ReplayLine, ReplayMission, ReplayObjects, ReplayWindow } from '@/types/sitacReplay'
import type { Span } from '@/utils/bufferTimeline'

const COLLECTIONS: Record<string, keyof ReplayObjects> = { zone: 'zones', note: 'notes', card: 'cards' }

/** One `change` line applied to the objects: a new copy, the objects given are not touched. */
export function applyChange(objects: ReplayObjects, line: ReplayLine): ReplayObjects {
  const collection = line.object ? COLLECTIONS[line.object] : undefined
  if (!collection) return objects
  const items = objects[collection] ?? []
  if (line.op === 'clear_before') {
    // a mission restart: the cards of the earlier runs go
    const started = (line.data as { started?: unknown } | undefined)?.started
    const kept = items.filter((c) => typeof started !== 'number' || Number(c.started ?? 0) >= started)
    return { ...objects, [collection]: kept }
  }
  const kept = items.filter((item) => item.id !== line.id)
  if ((line.op === 'create' || line.op === 'update') && line.data && typeof line.data === 'object') kept.push(line.data)
  return { ...objects, [collection]: kept }
}

/** A frame line on the view's last whole frame: a whole one replaces it, a moving part updates it. */
export function layFrame(frame: Record<string, unknown> | null, line: ReplayLine): Record<string, unknown> | null {
  if (!line.data) return frame
  if (line.full) return line.data
  return frame ? { ...frame, ...line.data } : null
}

export interface ReplayMoment {
  frame: Record<string, unknown> | null
  objects: ReplayObjects
  mission: ReplayMission | null
  // the time of the last line laid (s): the frame shown is this old
  at: number
}

/** A millisecond: how far ahead of the clock a line is still laid (see ReplayCursor.at). */
const SLACK_S = 0.001

/**
 * The moments of one window, laid in order and cached: asked for a time, it lays the lines up to it, from where it was
 * when the time goes forward, from the window's start when it goes back. The same moment is the same object, so the
 * map is not drawn again while no line passes.
 */
export class ReplayCursor {
  readonly window: ReplayWindow
  private index = 0 // the lines laid: 0..index-1
  private moment: ReplayMoment

  constructor(window: ReplayWindow) {
    this.window = window
    this.moment = this.start()
  }

  private start(): ReplayMoment {
    const w = this.window
    return { frame: w.frame, objects: w.objects, mission: w.mission, at: w.since }
  }

  /** Whether the window holds the time *t* (s). */
  holds(t: number): boolean {
    return t >= this.window.since && t <= this.window.until
  }

  /** What the map shows at *t* (s). The clock counts whole milliseconds and the lines carry finer times: a line up to
   * a millisecond after *t* is laid, or the keyframe a span opens on would wait for the next tick. */
  at(t: number): ReplayMoment {
    t += SLACK_S
    const lines = this.window.lines
    if (this.index > 0 && lines[this.index - 1].t > t) {
      this.index = 0
      this.moment = this.start()
    }
    let { frame, objects, mission, at } = this.moment
    let moved = false
    while (this.index < lines.length && lines[this.index].t <= t) {
      const line = lines[this.index++]
      moved = true
      at = line.t
      if (line.type === 'frame') frame = layFrame(frame, line)
      else if (line.type === 'change') objects = applyChange(objects, line)
      else if (line.type === 'objects' && line.data) objects = line.data as unknown as ReplayObjects
      else if (line.type === 'mission') mission = { name: line.name ?? null, theatre: line.theatre ?? null }
    }
    if (moved) this.moment = { frame, objects, mission, at }
    return this.moment
  }
}

/** The frame at each time (ms, ascending), laid from the windows read; null for a time none of them holds. Fresh
 * cursors: the one the map shows keeps its place. */
export function framesAt(windows: ReplayWindow[], times: number[]): (Record<string, unknown> | null)[] {
  const cursors = windows.map((w) => new ReplayCursor(w))
  return times.map((time) => {
    const s = time / 1000
    return cursors.find((c) => c.holds(s))?.at(s).frame ?? null
  })
}

/** The span that holds *time* (ms), or the next one when it falls in a pause; null past the last. */
export function spanAt(spans: Span[], time: number): Span | null {
  for (const s of spans) if (time < s.until || (time === s.until && s === spans[spans.length - 1])) return s
  return null
}

/** Where the clock goes from *time* (ms): itself inside a span, the start of the next span from a pause, the end of
 * the last past it, the start of the first before it. */
export function settle(spans: Span[], time: number): number {
  if (!spans.length) return time
  if (time <= spans[0].since) return spans[0].since
  const span = spanAt(spans, time)
  if (!span) return spans[spans.length - 1].until
  return Math.max(time, span.since)
}

/** The window to read for a moment (ms): from it, `length` ms long, never longer than its span (the pause after a
 * span holds nothing to read). Returned in seconds, as the backend reads them. */
export function windowFor(spans: Span[], time: number, length: number, lead = 0): { since: number; until: number } {
  const span = spanAt(spans, time)
  const end = span ? Math.min(span.until, time + length) : time + length
  // `lead` (ms): the window starts that much earlier, inside the span, so the radar's trail is there after a seek
  const since = span && lead > 0 ? Math.min(time, Math.max(span.since, time - lead)) : time
  return { since: since / 1000, until: Math.max(end, time + 1000) / 1000 }
}

/** The speeds of the time bar. */
export const SPEEDS = [1, 2, 4, 8] as const
export type Speed = (typeof SPEEDS)[number]

/** The radio plays at these speeds only: faster, the voices cannot be understood. */
export const RADIO_MAX_SPEED = 2

/** « 20:31:04 », the real time of a moment, in the visitor's zone. */
export function clockLabel(time: number, locale: string): string {
  return new Date(time).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** The cards, zones and notes of the map's control state, from the objects as recorded (`sitac_objects` of the
 * backend: `by` names the writer). The zones and notes of the side shown; all of them for the game master. */
export function controlObjects(objects: ReplayObjects, side: 'blue' | 'red' | null, started: number | null) {
  const ofSide = (o: Record<string, unknown>) => side === null || o.side === undefined || o.side === side
  return {
    zones: objects.zones.filter(ofSide).map((z) => ({ ...z, created_by_nickname: String(z.by ?? '') })),
    notes: objects.notes
      .filter(ofSide)
      .map((n) => ({ ...n, author_nickname: String(n.by ?? ''), updated_at: String(n.updated_at ?? '') })),
    cards: objects.cards.filter((c) => started === null || c.started === started),
  }
}

/** « −0:30 », « −12:05 », « −1:02:03 »: how far behind the real time the timeshift shows (ms). */
export function delayLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = String(seconds % 60).padStart(2, '0')
  return h ? `−${h}:${String(m).padStart(2, '0')}:${s}` : `−${m}:${s}`
}

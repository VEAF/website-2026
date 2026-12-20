import { describe, expect, it } from 'vitest'
import { applyChange, delayLabel, controlObjects, framesAt, layFrame, ReplayCursor, settle, spanAt, windowFor } from '@/utils/sitacReplay'
import type { ReplayLine, ReplayWindow } from '@/types/sitacReplay'

const MIN = 60_000
// 10 min of flight from 0, a pause, 5 min more from 30 min (ms)
const spans = [
  { since: 0, until: 10 * MIN },
  { since: 30 * MIN, until: 35 * MIN },
]
const EMPTY = { zones: [], notes: [], cards: [] }

function windowOf(lines: ReplayLine[], since = 100, until = 200): ReplayWindow {
  return { since, until, objects: EMPTY, frame: null, mission: null, lines }
}

describe('applyChange', () => {
  it('creates, updates and deletes an object, the objects given untouched', () => {
    const zone = { id: 1, name: 'CAP' }
    const created = applyChange(EMPTY, { t: 1, type: 'change', object: 'zone', op: 'create', id: 1, data: zone })
    expect(created.zones).toEqual([zone])
    expect(EMPTY.zones).toEqual([])
    const updated = applyChange(created, {
      t: 2,
      type: 'change',
      object: 'zone',
      op: 'update',
      id: 1,
      data: { id: 1, name: 'CAP Est' },
    })
    expect(updated.zones).toEqual([{ id: 1, name: 'CAP Est' }])
    expect(applyChange(updated, { t: 3, type: 'change', object: 'zone', op: 'delete', id: 1 }).zones).toEqual([])
  })

  it('drops the cards of the earlier runs of a mission restarted', () => {
    const objects = { ...EMPTY, cards: [{ id: 1, started: 100 }, { id: 2, started: 200 }] }
    const line = { t: 5, type: 'change', object: 'card', op: 'clear_before', data: { started: 200 } }
    expect(applyChange(objects, line).cards).toEqual([{ id: 2, started: 200 }])
  })
})

describe('layFrame', () => {
  it('replaces the frame with a whole one and lays a moving part on it', () => {
    const whole = layFrame(null, { t: 1, type: 'frame', full: true, data: { players: [1], units: [2] } })
    expect(whole).toEqual({ players: [1], units: [2] })
    expect(layFrame(whole, { t: 2, type: 'frame', full: false, data: { players: [3] } })).toEqual({
      players: [3],
      units: [2],
    })
    // a moving part with no whole frame before it has nothing to lie on
    expect(layFrame(null, { t: 2, type: 'frame', full: false, data: { players: [3] } })).toBeNull()
  })
})

describe('ReplayCursor', () => {
  const lines: ReplayLine[] = [
    { t: 100.0004, type: 'frame', view: 'blue', full: true, data: { players: ['a'] } },
    { t: 110, type: 'change', object: 'note', op: 'create', id: 2, data: { id: 2, text: 'SA-11' } },
    { t: 120, type: 'frame', view: 'blue', full: false, data: { players: ['b'] } },
    { t: 130, type: 'mission', name: 'Other', theatre: 'Syria' },
  ]

  it('lays the keyframe a window opens on, though its time is finer than the clock', () => {
    // the clock counts whole ms: 100.000 s is before the line's 100.0004 s
    expect(new ReplayCursor(windowOf(lines)).at(100).frame).toEqual({ players: ['a'] })
  })

  it('lays the lines up to a moment, forward and back', () => {
    const cursor = new ReplayCursor(windowOf(lines))
    const later = cursor.at(135)
    expect(later.frame).toEqual({ players: ['b'] })
    expect(later.objects.notes).toHaveLength(1)
    expect(later.mission).toEqual({ name: 'Other', theatre: 'Syria' })
    const earlier = cursor.at(105)
    expect(earlier.frame).toEqual({ players: ['a'] })
    expect(earlier.objects.notes).toHaveLength(0)
    expect(earlier.mission).toBeNull()
  })

  it('gives the same moment while no line passes, so the map is not drawn again', () => {
    const cursor = new ReplayCursor(windowOf(lines))
    expect(cursor.at(111)).toBe(cursor.at(115))
  })

  it('says which times it holds', () => {
    const cursor = new ReplayCursor(windowOf(lines))
    expect(cursor.holds(150)).toBe(true)
    expect(cursor.holds(250)).toBe(false)
  })
})

describe('the stretches of flight', () => {
  it('finds the stretch of a moment, the next one from a pause', () => {
    expect(spanAt(spans, 5 * MIN)).toBe(spans[0])
    expect(spanAt(spans, 20 * MIN)).toBe(spans[1])
    expect(spanAt(spans, 40 * MIN)).toBeNull()
  })

  it('settles a moment in a pause at the start of the next stretch, and keeps it inside the recording', () => {
    expect(settle(spans, 20 * MIN)).toBe(30 * MIN)
    expect(settle(spans, -MIN)).toBe(0)
    expect(settle(spans, 40 * MIN)).toBe(35 * MIN)
    expect(settle(spans, 5 * MIN)).toBe(5 * MIN)
  })

  it('reads a window no longer than its stretch, in seconds', () => {
    expect(windowFor(spans, 9 * MIN, 2 * MIN)).toEqual({ since: 540, until: 600 })
    expect(windowFor(spans, 0, 2 * MIN)).toEqual({ since: 0, until: 120 })
  })

  it("starts a window as far back as the radar's trail, never before its stretch (FEAT-SITAC-REPLAY-LIVE-TOOLS 01)", () => {
    expect(windowFor(spans, 5 * MIN, 2 * MIN, MIN)).toEqual({ since: 240, until: 420 })
    // the stretch began 30 s before: the window starts with it
    expect(windowFor(spans, 30.5 * MIN, 2 * MIN, MIN)).toEqual({ since: 1800, until: 1950 })
    // in a pause, the clock waits for the next stretch: nothing to read before it
    expect(windowFor(spans, 20 * MIN, 2 * MIN, MIN)).toEqual({ since: 1200, until: 1320 })
  })
})

describe('framesAt', () => {
  const frame = (lon: number) => ({ players: [], units: [], aircraft: [{ name: 'Magic', lon }] })
  const window = (since: number, until: number): ReplayWindow => ({
    since,
    until,
    objects: { zones: [], notes: [], cards: [] },
    frame: frame(since),
    mission: null,
    lines: [since + 5, since + 10].map((t) => ({ t, type: 'frame', full: true, data: frame(t) }) as ReplayLine),
  })

  it('lays the frame of each time from the window that holds it, null where none does', () => {
    const frames = framesAt([window(100, 110), window(110, 120)], [99_000, 104_000, 105_000, 112_000, 121_000])
    const lon = (f: Record<string, unknown> | null) => (f ? (f.aircraft as { lon: number }[])[0].lon : null)
    expect(frames.map(lon)).toEqual([null, 100, 105, 110, null])
  })
})

describe('controlObjects', () => {
  const objects = {
    zones: [
      { id: 1, side: 'blue', by: 'Zip' },
      { id: 2, side: 'red', by: 'Ivan' },
    ],
    notes: [{ id: 3, side: 'red', by: 'Ivan' }],
    cards: [
      { id: 4, started: 100 },
      { id: 5, started: 200 },
    ],
  }

  it("shows a side its own zones and notes, and the game master all of them", () => {
    const blue = controlObjects(objects, 'blue', 200)
    expect(blue.zones.map((z) => (z as Record<string, unknown>).id)).toEqual([1])
    expect(blue.zones[0].created_by_nickname).toBe('Zip')
    expect(blue.notes).toEqual([])
    expect(controlObjects(objects, null, 200).zones).toHaveLength(2)
  })

  it('keeps the cards of the run shown', () => {
    expect(controlObjects(objects, null, 200).cards.map((c) => c.id)).toEqual([5])
  })
})

describe('delayLabel', () => {
  it('says how far behind live the map is, hours only when needed', () => {
    expect(delayLabel(30_000)).toBe('−0:30')
    expect(delayLabel(12 * 60_000 + 5_000)).toBe('−12:05')
    expect(delayLabel(3_723_000)).toBe('−1:02:03')
  })
})

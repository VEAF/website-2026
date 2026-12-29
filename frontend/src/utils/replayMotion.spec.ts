import { describe, expect, it } from 'vitest'
import { headingBetween, HOLE_S, placedFrame, placeKey, ReplayMotion } from '@/utils/replayMotion'
import type { ReplayLine, ReplayWindow } from '@/types/sitacReplay'
import type { LatLon } from '@/types/campaign'

// Zip flies east at 0.002° of longitude a second (about 165 m/s): his longitude says the time he is shown at
const LAT = 42
const lonAt = (s: number) => 41 + s * 0.002
const zip = (s: number, extra: Record<string, unknown> = {}) => ({
  playerName: 'Zip', name: 'Enfield 1-1', unitType: 'F-16C_50', coalition: 'blue', spawnedAt: 100,
  latitude: LAT, longitude: lonAt(s), heading: 90, altitude: 1000 + s * 10, ...extra,
})
/** A frame read at *t* of a feed that was true at *s*. */
const frame = (t: number, s: number, extra: Record<string, unknown> = {}): ReplayLine =>
  ({ t, type: 'frame', view: 'blue', full: false, data: { players: [zip(s)], players_age_seconds: Math.round((t - s) * 10) / 10, aircraft: [], ...extra } }) as ReplayLine
const windowOf = (lines: ReplayLine[], extra: Partial<ReplayWindow> = {}): ReplayWindow => ({
  since: 0, until: 120, objects: { zones: [], notes: [], cards: [] }, frame: null, mission: null, lines, ...extra,
})
/** Where the only aircraft of the frame shown at *t* is: the last line read by then. */
function shown(w: ReplayWindow, t: number, motion = new ReplayMotion([w])) {
  const line = [...w.lines].reverse().find((l) => l.type === 'frame' && l.t <= t)!
  const data = line.data as Record<string, unknown>
  const [row] = [...(data.players as { latitude: number; longitude: number }[]), ...(data.aircraft as { lat: number; lon: number }[])]
  const pos: LatLon = 'latitude' in row ? [row.latitude, row.longitude] : [row.lat, row.lon]
  return motion.places(data, t).get(placeKey(pos)) ?? { pos, recorded: true }
}

describe('ReplayMotion', () => {
  it('places an aircraft between two frames, by the time of its feed', () => {
    const w = windowOf([frame(1, 0.6), frame(2, 1.6), frame(3, 2.6), frame(4, 3.6)])
    for (const t of [1, 1.3, 2, 2.59, 2.61, 3.5]) {
      const place = shown(w, t)
      expect(place.pos[1]).toBeCloseTo(lonAt(t), 6)
      expect((place as { altitude?: number }).altitude).toBeCloseTo(1000 + t * 10, 3)
    }
  })

  it('neither stops nor leaps when a feed is read twice, or one never', () => {
    // the feed of 2.0 read at 2.1 and at 2.9, the one of 5.0 never read
    const w = windowOf([frame(1.1, 1), frame(2.1, 2), frame(2.9, 2), frame(4.1, 4), frame(6.1, 6), frame(7.1, 7)])
    let last = shown(w, 1.1).pos[1]
    for (let t = 1.2; t <= 6.9; t += 0.1) {
      const lon = shown(w, t).pos[1]
      expect(lon - last, `at ${t.toFixed(1)} s`).toBeCloseTo(0.0002, 6)
      last = lon
    }
  })

  it('takes the true frame where a copy opens a chunk on the one before, written again at the same time', () => {
    const again: ReplayLine = { ...frame(1, 0.6), t: 2, full: true }
    const w = windowOf([frame(1, 0.6), again, frame(2, 1.6), frame(3, 2.6)])
    for (const t of [1, 1.5, 2, 2.5]) expect(shown(w, t).pos[1]).toBeCloseTo(lonAt(t), 6)
  })

  it('plays a recording made every two seconds', () => {
    const w = windowOf([frame(2, 1.5), frame(4.7, 4.2), frame(6.7, 6.2), frame(8.7, 8.2)])
    for (const t of [2, 3, 4, 5, 6, 7]) expect(shown(w, t).pos[1]).toBeCloseTo(lonAt(t), 6)
  })

  it('leaves an aircraft that does not move where it is, then follows it from when it leaves', () => {
    const parked = (t: number, s: number) => frame(t, t, { players: [zip(s)] })
    const w = windowOf([parked(1, 0), parked(2, 0), parked(3, 0), parked(4, 1), parked(5, 2)])
    expect(shown(w, 2.9).pos[1]).toBeCloseTo(lonAt(0), 9)
    expect(shown(w, 3.5).pos[1]).toBeCloseTo(lonAt(0.5), 6)
  })

  it('keeps the recorded place across a hole, a new spawn, a leap, and for who comes or goes', () => {
    const next = (extra: Record<string, unknown>, t = 2) => windowOf([frame(1, 1), frame(t, t, extra)])
    const stays = (w: ReplayWindow, t = 1.5) => expect(shown(w, t).pos[1]).toBe(lonAt(1))
    stays(next({}, 1 + HOLE_S + 0.1), 4)
    stays(next({ players: [zip(2, { spawnedAt: 200 })] }))
    stays(next({ players: [zip(2, { unitType: 'FA-18C_hornet' })] }))
    stays(next({ players: [zip(2, { longitude: lonAt(1) + 0.5 })] }))
    stays(next({ players: [] }))
    stays(windowOf([frame(1, 1)]))
    // the one who comes is where the first frame that has him says
    const w = windowOf([frame(1, 1, { players: [] }), frame(2.4, 2), frame(3.4, 3)])
    expect(shown(w, 2.4).pos[1]).toBeCloseTo(lonAt(2.4), 6)
  })

  it('follows the AI aircraft, two of a group without their names told apart', () => {
    const pair = (s: number) => [0, 0.05].map((d) => ({ side: 'red', group: 'CAP', type: 'Su-27', lat: LAT + d, lon: lonAt(s), heading: 90 }))
    const w = windowOf([1, 2, 3].map((t) => frame(t, t, { players: [], aircraft: pair(t) })))
    const places = new ReplayMotion([w]).places(w.lines[0].data!, 1.5)
    expect([...places.values()].map((p) => p.pos)).toEqual([[LAT, expect.closeTo(lonAt(1.5), 6)], [LAT + 0.05, expect.closeTo(lonAt(1.5), 6)]])
  })

  it('goes on from a window to the next, and from the frame a window opens on', () => {
    const first = windowOf([frame(118, 118), frame(119.3, 119)], { until: 120 })
    const second = windowOf([frame(121.3, 121)], { since: 120, until: 240, frame: frame(119.3, 119).data!, frame_t: 119.3 })
    expect(shown(first, 119.9, new ReplayMotion([first, second])).pos[1]).toBeCloseTo(lonAt(119.9), 6)
    // read alone, after a seek: the frame it opens on has its own time
    const place = new ReplayMotion([second]).places(second.frame!, 120).get(placeKey([LAT, lonAt(119)]))
    expect(place!.pos[1]).toBeCloseTo(lonAt(120), 6)
  })

  it('moves a frame, for the trail of the recorded past', () => {
    const w = windowOf([frame(1, 1), frame(2, 2)])
    const data = w.lines[0].data!
    const moved = placedFrame(data, new ReplayMotion([w]).places(data, 1.5)) as { players: { longitude: number; playerName: string }[] }
    expect(moved.players[0]).toMatchObject({ playerName: 'Zip', longitude: expect.closeTo(lonAt(1.5), 6) })
  })
})

describe('headingBetween', () => {
  it('turns by the short way round', () => {
    expect(headingBetween(350, 10, 0.25)).toBeCloseTo(355)
    expect(headingBetween(350, 10, 0.75)).toBeCloseTo(5)
    expect(headingBetween(10, 350, 0.5)).toBeCloseTo(0)
    expect(headingBetween(90, 180, 0.5)).toBeCloseTo(135)
  })
})

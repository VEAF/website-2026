import { describe, expect, it } from 'vitest'
import { flightOf, lengthLabel, offsetOf, spansOf, timeAt } from '@/utils/bufferTimeline'

// 10 min of flight from 0, a pause, 5 min more from 30 min
const MIN = 60_000
const spans = [
  { since: 0, until: 10 * MIN },
  { since: 30 * MIN, until: 35 * MIN },
]

describe('bufferTimeline', () => {
  it('counts the flight, the pauses left out', () => {
    expect(flightOf(spans)).toBe(15 * MIN)
  })

  it('goes from a time to the flight before it and back, a pause never reached', () => {
    expect(offsetOf(spans, 5 * MIN)).toBe(5 * MIN)
    expect(offsetOf(spans, 20 * MIN)).toBe(10 * MIN) // in the pause
    expect(offsetOf(spans, 32 * MIN)).toBe(12 * MIN)
    expect(timeAt(spans, 12 * MIN)).toBe(32 * MIN)
    expect(timeAt(spans, 99 * MIN)).toBe(35 * MIN)
  })

  it('reads the segments the backend gives, a broken one left out', () => {
    expect(
      spansOf([
        { since: '2026-12-21T18:00:00Z', until: '2026-12-21T18:10:00Z' },
        { since: 'nonsense', until: '2026-12-21T18:20:00Z' },
      ]),
    ).toHaveLength(1)
  })

  it('says a length as a pilot would', () => {
    expect(lengthLabel(40_000)).toBe('40 s')
    expect(lengthLabel(12 * MIN)).toBe('12 min')
    expect(lengthLabel(65 * MIN)).toBe('1 h 05')
  })
})

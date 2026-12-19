import { describe, expect, it } from 'vitest'
import { formatReplayPeriod } from '@/utils/replays'

// the expected texts are built in the test's own time zone, as the page shows them
const local = (iso: string) => new Date(`${iso}Z`)
const day = (iso: string) => local(iso).toLocaleDateString('fr-FR')
const time = (iso: string) => local(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

describe('formatReplayPeriod', () => {
  it('gives the start and the end of a mission run, the end alone the same day', () => {
    // GIVEN a run of 12:01 → 18:02 UTC, whose flight time (pauses out) is far shorter
    const start = '2026-12-19T12:01:00'
    const end = '2026-12-19T18:02:00'
    // WHEN shown
    const text = formatReplayPeriod(start, end)
    // THEN both ends are said
    expect(text).toBe(`${day(start)} ${time(start)} → ${day(end) === day(start) ? '' : `${day(end)} `}${time(end)}`)
    expect(text).toContain('→')
  })

  it("writes the end's date when the run went past midnight", () => {
    const start = '2026-12-18T12:00:00'
    const end = '2026-12-20T12:00:00'
    expect(formatReplayPeriod(start, end)).toBe(`${day(start)} ${time(start)} → ${day(end)} ${time(end)}`)
  })

  it('gives the start alone without an end, or with an end before it', () => {
    const start = '2026-12-19T12:01:00'
    const alone = `${day(start)} ${time(start)}`
    expect(formatReplayPeriod(start, undefined)).toBe(alone)
    expect(formatReplayPeriod(start, null)).toBe(alone)
    expect(formatReplayPeriod(start, '2026-12-19T11:00:00')).toBe(alone)
    expect(formatReplayPeriod(null, null)).toBe('-')
  })
})

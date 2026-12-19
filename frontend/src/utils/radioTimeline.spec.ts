import { describe, expect, it } from 'vitest'
import type { TimedTransmission } from '@/composables/useReplayRadio'
import { BEFORE_RADIO_MS, groupTransmissions, MERGE_GAP_MS, radioPart, radioSeekTime } from '@/utils/radioTimeline'

const T0 = Date.parse('2026-12-19T15:53:00Z')
const S = 1000

function tx(id: number, since: number, until: number, sender: string | null = 'Zip', frequency: number | null = 251): TimedTransmission {
  return { id, since: T0 + since * S, until: T0 + until * S, sender, frequency, modulation: 'AM', web: false }
}

describe('groupTransmissions', () => {
  it('draws a lone short transmission as a tick', () => {
    // GIVEN one 3 s call
    // WHEN grouped
    const [group, ...rest] = groupTransmissions([tx(1, 0, 3)])
    // THEN it is one tick of one message
    expect(rest).toEqual([])
    expect(group).toMatchObject({ since: T0, until: T0 + 3 * S, count: 1, band: false, senders: ['Zip'], frequencies: [251] })
  })

  it('draws a lone long transmission as a band', () => {
    // GIVEN a 12 s call
    // WHEN grouped
    const [group] = groupTransmissions([tx(1, 0, 12)])
    // THEN it is a band
    expect(group.band).toBe(true)
  })

  it('merges transmissions less than 15 s apart, end to start, and keeps apart those 15 s apart or more', () => {
    // GIVEN two calls 14 s apart, then one starting 15 s after the end of the second, given out of order
    const list = [tx(3, 34, 36, 'Rex', 305), tx(1, 0, 3, 'Zip', 251), tx(2, 17, 19, 'Rex', 251.0001)]
    // WHEN grouped
    const groups = groupTransmissions(list)
    // THEN the first two are one band: who and on which frequencies, the same frequency once
    expect(MERGE_GAP_MS).toBe(15_000)
    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({ since: T0, until: T0 + 19 * S, count: 2, band: true, senders: ['Zip', 'Rex'], frequencies: [251] })
    // and the third is a tick of its own
    expect(groups[1]).toMatchObject({ since: T0 + 34 * S, count: 1, band: false, senders: ['Rex'], frequencies: [305] })
  })

  it('keeps a long transmission that covers the next one in its stretch', () => {
    // GIVEN a 40 s call that covers a short one, then a call by nobody known on no known frequency
    // WHEN grouped
    const groups = groupTransmissions([tx(1, 0, 40), tx(2, 10, 12), tx(3, 60, 62, null, null)])
    // THEN the first two are one stretch, ending with the long one
    expect(groups).toHaveLength(2)
    expect(groups[0].until).toBe(T0 + 40 * S)
    // an unknown sender and frequency say nothing
    expect(groups[1]).toMatchObject({ senders: [], frequencies: [] })
  })
})

describe('radioPart and radioSeekTime', () => {
  const span = { since: T0, until: T0 + 100 * S }

  it('places a tick and a band in % of the stretch, a band cut at its ends', () => {
    // GIVEN a tick, and a band running past the end of the stretch
    const [tick] = groupTransmissions([tx(1, 25, 27)])
    const [band] = groupTransmissions([tx(1, 90, 95), tx(2, 100, 110)])
    // THEN the tick is placed, the band cut at the end, and nothing is drawn in a stretch it is not in
    expect(radioPart(span, tick)).toEqual({ left: '25%', width: null })
    expect(radioPart(span, band)).toEqual({ left: '90%', width: '10%' })
    expect(radioPart({ since: T0 + 200 * S, until: T0 + 300 * S }, band)).toBeNull()
  })

  it('a click goes 2 s before the start', () => {
    // GIVEN a call at 25 s
    const [group] = groupTransmissions([tx(1, 25, 27)])
    // THEN a click on it goes to 23 s
    expect(radioSeekTime(group)).toBe(T0 + 25 * S - BEFORE_RADIO_MS)
    expect(BEFORE_RADIO_MS).toBe(2000)
  })
})

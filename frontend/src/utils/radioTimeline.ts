// The radio traffic on the time bar of the SITAC's player and of the live map's timeshift (VMCT
// FEAT-SITAC-FLIGHT-RECORDING 11): the transmissions of the side heard, put together when they come close, so one sees at
// a glance where people spoke.
import type { TimedTransmission } from '@/composables/useReplayRadio'
import type { Span } from '@/utils/bufferTimeline'

/** Two transmissions less than this apart (the end of one to the start of the next) are one stretch of traffic. */
export const MERGE_GAP_MS = 15_000
/** A lone transmission at least this long is drawn as a band, not as a tick. */
export const LONG_MS = 10_000
/** A click on the traffic goes this long before its start: the first words are heard. */
export const BEFORE_RADIO_MS = 2_000

/** A stretch of radio traffic: one transmission or several close together. */
export interface RadioGroup {
  since: number // ms, the start of its first transmission
  until: number // ms, the end of its last one
  count: number
  senders: string[] // in the order they first spoke
  frequencies: number[] // MHz, in order
  // a band: several transmissions, or a long one; a tick else
  band: boolean
}

/** Put the transmissions together: a new stretch starts when one begins MERGE_GAP_MS or more after the end of the
 * stretch so far. */
export function groupTransmissions(list: readonly TimedTransmission[]): RadioGroup[] {
  const sorted = [...list].sort((a, b) => a.since - b.since)
  const groups: RadioGroup[] = []
  let current: RadioGroup | null = null
  for (const t of sorted) {
    const until = Math.max(t.since, t.until)
    if (!current || t.since - current.until >= MERGE_GAP_MS) {
      current = { since: t.since, until, count: 0, senders: [], frequencies: [], band: false }
      groups.push(current)
    }
    current.until = Math.max(current.until, until)
    current.count++
    const name = t.sender?.trim()
    if (name && !current.senders.includes(name)) current.senders.push(name)
    if (t.frequency !== null && !current.frequencies.some((f) => Math.abs(f - t.frequency!) < 0.0005)) {
      current.frequencies.push(t.frequency)
    }
  }
  for (const g of groups) {
    g.frequencies.sort((a, b) => a - b)
    g.band = g.count > 1 || g.until - g.since >= LONG_MS
  }
  return groups
}

/** Where a stretch of traffic falls in a stretch of flight, in % of it; null when it is outside. A band cut by a pause
 * is drawn on each side of it. */
export function radioPart(span: Span, group: RadioGroup): { left: string; width: string | null } | null {
  const length = span.until - span.since || 1
  if (!group.band) {
    if (group.since < span.since || group.since > span.until) return null
    return { left: `${((group.since - span.since) / length) * 100}%`, width: null }
  }
  const a = Math.max(group.since, span.since)
  const b = Math.min(group.until, span.until)
  if (b < a) return null
  return { left: `${((a - span.since) / length) * 100}%`, width: `${((b - a) / length) * 100}%` }
}

/** Where a click on a stretch of traffic goes. */
export function radioSeekTime(group: RadioGroup): number {
  return group.since - BEFORE_RADIO_MS
}

// The buffer of the SITAC's recording as a timeline of flight (VMCT FEAT-SITAC-FLIGHT-RECORDING D2, D4): the
// stretches of flight laid end to end, the pauses between them left out, so that a point on the timeline is always a
// moment where something was recorded. Times in ms, offsets in ms of flight from the buffer's start.

export interface Span {
  since: number
  until: number
}

export function spansOf(segments: { since: string; until: string }[]): Span[] {
  return segments
    .map((s) => ({ since: Date.parse(s.since), until: Date.parse(s.until) }))
    .filter((s) => Number.isFinite(s.since) && Number.isFinite(s.until) && s.until >= s.since)
}

export function flightOf(spans: Span[]): number {
  return spans.reduce((sum, s) => sum + (s.until - s.since), 0)
}

/** The flight recorded before *time*; a time in a pause counts as the end of the stretch before it. */
export function offsetOf(spans: Span[], time: number): number {
  let offset = 0
  for (const s of spans) {
    if (time <= s.since) return offset
    if (time < s.until) return offset + (time - s.since)
    offset += s.until - s.since
  }
  return offset
}

/** The time at *offset* of flight from the start. */
export function timeAt(spans: Span[], offset: number): number {
  let left = Math.max(0, offset)
  for (const s of spans) {
    const length = s.until - s.since
    if (left <= length) return s.since + left
    left -= length
  }
  return spans.length ? spans[spans.length - 1].until : 0
}

/** « 1 h 05 », « 12 min », « 40 s ». */
export function lengthLabel(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`
}

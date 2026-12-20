/** A file size in bytes as "12,3 Mo" (or "850 Ko"). */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(Math.round(bytes / 1024), 1).toLocaleString('fr-FR')} Ko`
  return `${(bytes / (1024 * 1024)).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`
}

/** An offset in seconds from the start of the recording, as "1:05:09" (or "5:09"). */
export function formatOffset(seconds: number): string {
  const total = Math.max(Math.floor(seconds), 0)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = (total % 60).toString().padStart(2, '0')
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** A bot timestamp (naive ISO, in UTC) as a Date; null when it cannot be read. */
export function botDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const date = new Date(/(Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value}Z`)
  return Number.isNaN(date.getTime()) ? null : date
}

/** When a recording ran, local time: "18/12/2026 20:30 → 23:45", the end's date written when it is another day; the
 * start alone while the bot does not give the end. Tacview's duration leaves the pauses out: only the end says when
 * the mission run stopped. */
export function formatReplayPeriod(start: string | null, end: string | null | undefined): string {
  const from = botDate(start)
  if (!from) return start ?? '-'
  const day = (d: Date) => d.toLocaleDateString('fr-FR')
  const time = (d: Date) => d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  const startText = `${day(from)} ${time(from)}`
  const to = botDate(end)
  if (!to || to < from) return startText
  return `${startText} → ${day(to) === day(from) ? '' : `${day(to)} `}${time(to)}`
}

import type { LeaderboardMetric, StatsPeriod } from '@/types/dcsStats'

export const METRIC_LABELS: Record<LeaderboardMetric, string> = {
  playtime: 'Temps de vol',
  air_targets: 'Cibles aériennes',
  ground_targets: 'Cibles au sol',
  air_defence: 'Défense sol-air',
  ships: 'Navires',
  kd_ratio: 'Ratio V/M',
  pvp_kd_ratio: 'Ratio V/M PvP',
}

// The bot's periods are rolling windows ending now, not calendar periods.
export const PERIOD_LABELS: Record<StatsPeriod, string> = {
  all: 'Depuis toujours',
  year: '12 derniers mois',
  halfyear: '6 derniers mois',
  quarter: '3 derniers mois',
  month: '30 derniers jours',
  week: '7 derniers jours',
}

export const WEEKDAY_LABELS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim']

/** A duration in seconds as whole hours ("1 234 h"), or minutes under one hour. */
export function formatFlightHours(seconds: number): string {
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  return `${Math.round(seconds / 3600).toLocaleString('fr-FR')} h`
}

/** A duration in seconds as "2 h 05" (or "45 min"). */
export function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return hours > 0 ? `${hours} h ${minutes.toString().padStart(2, '0')}` : `${minutes} min`
}

/** The ranked figure of a leaderboard row, in the metric's own unit. */
export function formatMetricValue(metric: LeaderboardMetric, value: number): string {
  if (metric === 'playtime') return formatFlightHours(value)
  if (metric === 'kd_ratio' || metric === 'pvp_kd_ratio') return value.toFixed(2)
  return Math.round(value).toLocaleString('fr-FR')
}

/** "2026-W48" as "S48" (the year is dropped: the chart spans a few months). */
export function shortWeekLabel(week: string): string {
  const match = /W(\d+)$/.exec(week)
  return match ? `S${match[1]}` : week
}

/** A DCS slot name as shown to players: underscores become spaces. */
export function aircraftLabel(slot: string): string {
  return slot.replace(/_/g, ' ')
}

/** A bot timestamp (naive ISO, in UTC) as a local date and time, "01/12/2026 21:00". */
export function formatBotDateTime(value: string | null): string {
  if (!value) return '-'
  const iso = /(Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value}Z`
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
}

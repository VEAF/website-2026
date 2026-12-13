// The campaign's timers on a zone (FEAT-CAMPAIGN-REX-FEEDBACK-2026-12-12 08): VMCT writes the mission time each one
// ends at, on the clock of the block's `updated`; the zone popup tells the time left, in the mission's own words.
import type { CampaignZone } from '@/types/campaign'

type Translate = (key: string, params?: Record<string, string | number>, fallback?: string) => string

/** What the page knows of the mission's clock: the age of the block when it arrived, when, and whether it runs. */
export interface MissionClock {
  ageSeconds?: number | null // the age of the save when the page read it (the bot's `age_seconds`)
  fetchedAt?: number // when the page read it (ms)
  running?: boolean // the server runs the mission: its clock went on since the save (stopped or paused, it did not)
}

/**
 * The mission time now, as far as the page can tell: the block's `updated`, plus the time since the save while the
 * mission runs (its age when read, and the time since). Null when the block has no `updated`.
 */
export function missionNow(updated: number | undefined, clock: MissionClock, nowMs: number): number | null {
  if (typeof updated !== 'number' || !Number.isFinite(updated)) return null
  if (!clock.running) return updated
  const sinceRead = clock.fetchedAt == null ? 0 : Math.max(0, nowMs - clock.fetchedAt) / 1000
  return updated + Math.max(0, clock.ageSeconds ?? 0) + sinceRead
}

/** A time left as the mission writes it (VMCT `veafCampaign.timeLeftText`): `4 min 30 s`, `8 min`, `45 s`, never below 0. */
export function timeLeftText(left: number): string {
  const total = Math.max(0, Math.ceil(left))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes === 0) return `${seconds} s`
  return seconds === 0 ? `${minutes} min` : `${minutes} min ${seconds} s`
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Whether a zone carries any timer the popup tells (the popup is then rewritten while it is open). */
export function hasTimers(zone: CampaignZone): boolean {
  return (
    isTime(zone.capture_ends) ||
    isTime(zone.rebuilt_at) ||
    (Array.isArray(zone.assaults) && zone.assaults.length > 0) ||
    (Array.isArray(zone.bans) && zone.bans.length > 0)
  )
}

/**
 * The lines of a zone's running timers, each with its time left at mission time `now`: the capture, the depot or
 * factory building rebuilt, each assault convoy announced, each sortie given up. The view decides what the zone
 * carries (the bot's whitelists, and `applyProfile` below the game master): this tells all of it.
 */
export function zoneTimerLines(zone: CampaignZone, now: number, t: Translate): string[] {
  const lines: string[] = []
  const side = (value: unknown) => {
    const name = typeof value === 'string' ? t(`side.${value}`, {}, value) : ''
    return { side: name, sideLower: name.toLowerCase() }
  }
  if (isTime(zone.capture_ends)) lines.push(t('timerCapture', { time: timeLeftText(zone.capture_ends - now) }))
  if (isTime(zone.rebuilt_at) && (zone.rebuild_kind === 'depot' || zone.rebuild_kind === 'factory'))
    lines.push(
      t(zone.rebuild_kind === 'depot' ? 'timerRebuildDepot' : 'timerRebuildFactory', {
        time: timeLeftText(zone.rebuilt_at - now),
      }),
    )
  for (const assault of Array.isArray(zone.assaults) ? zone.assaults : [])
    if (assault && isTime(assault.at))
      lines.push(
        t('timerAssault', { ...side(assault.side), from: assault.from ?? '', time: timeLeftText(assault.at - now) }),
      )
  for (const ban of Array.isArray(zone.bans) ? zone.bans : [])
    if (ban && isTime(ban.ends)) {
      const params = { ...side(ban.side), kind: ban.kind ?? '', time: timeLeftText(ban.ends - now) }
      lines.push(t(`timerBan.${ban.kind}`, params, t('timerBan', params)))
    }
  return lines
}

// What the campaign map remembers in the browser (never on the account): one `localStorage` key, one JSON value,
// for every campaign, read by the page and by the full-screen tab alike. Anything unreadable gives the default.
import { PROFILES, type Capability, type Profile } from '@/utils/campaign'

export const PREFS_KEY = 'campaign-map-prefs'

export interface MapPrefs {
  profile?: Profile // the profile previewed
  off?: Capability[] // capabilities unticked in the Personnalisation menu
  base?: string // the base map (key, not label)
  hidden?: string[] // data layers switched off
}

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined

export function readPrefs(): MapPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null')
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: MapPrefs = {}
    if (PROFILES.includes(raw.profile)) out.profile = raw.profile
    if (strings(raw.off)) out.off = strings(raw.off) as Capability[]
    if (typeof raw.base === 'string') out.base = raw.base
    if (strings(raw.hidden)) out.hidden = strings(raw.hidden)
    return out
  } catch {
    return {}
  }
}

/** Merges `patch` into what is stored; a storage that refuses (private mode) is ignored. */
export function writePrefs(patch: MapPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...patch }))
  } catch {
    // the choice lasts for this page only
  }
}

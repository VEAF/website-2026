// What the campaign map remembers in the browser (never on the account), read by the page and by the full-screen
// tab alike. One `localStorage` key, one JSON value, for every campaign: the base map, the data layers switched
// off, the opacity of each layer, the tool settings (coordinate format, cruise speed, distance unit) and the
// language. The markpoints have a key of their own, by campaign.
// The profile and the unticked capabilities are NOT kept, but for a controller (`controller`): the profile he picked, and
// the layers and the radar of Contrôleur, apart from those of the other profiles (VMCT FEAT-SITAC-CONTROLLER-PROFILE).
// Anything unreadable gives the default.
import { PROFILES, type Profile } from '@/utils/campaign'
import { COORD_FORMATS, DISTANCE_UNITS, type CoordFormat, type DistanceUnit } from '@/utils/mapTools'

export const PREFS_KEY = 'campaign-map-prefs'
export const MARKPOINTS_KEY = 'campaign-map-markpoints'

export type PrefsLocale = 'fr' | 'en'

// The steps of the losses timeline's slider, in minutes back from now: from « aucune » to « toujours » (every loss and
// impact the save still carries, the default)
export const LOSS_WINDOWS = [0, 15, 30, 60, 120, 360, 1440, 'always'] as const
export type LossWindow = (typeof LOSS_WINDOWS)[number]
const LOCALES: PrefsLocale[] = ['fr', 'en']

/** The data layers switched off, and the two layers of the theatre's files switched on or off. */
export interface LayerPrefs {
  hidden?: string[]
  airfields?: boolean
  airspaces?: boolean
}
export interface ControllerPrefs extends LayerPrefs {
  profile?: Profile // the one a controller picked himself; his map opens on it
  radar?: boolean // the « Radar » switch under Contrôleur, on unless switched off
}
// What Contrôleur leaves off at first: the logistics and the ground won, which hide what he controls
export const CONTROLLER_HIDDEN = ['territory', 'connections', 'supply']

export interface MapPrefs {
  base?: string // the base map (key, not label)
  hidden?: string[] // data layers switched off
  coordFormat?: CoordFormat
  speed?: number // cruise speed of the ruler, knots
  unit?: DistanceUnit // the distance unit shown first
  locale?: PrefsLocale
  lossesSince?: LossWindow // the slider of the losses and the impacts
  airfields?: boolean // the airfield diagrams' layer, off unless switched on (VMCT FEAT-SITAC-AIRFIELD-DIAGRAMS)
  airspaces?: boolean // the real airspaces' layer, off unless switched on (VMCT FEAT-SITAC-AIRSPACES)
  controller?: ControllerPrefs
  opacity?: Record<string, number> // each data layer's opacity factor, by its key (not its label), from 0.1 to 2
}

// the lowest opacity the slider of a layer goes down to: a layer never vanishes by mistake (unticking it does that)
export const MIN_LAYER_OPACITY = 0.1
// the highest: twice the layer's own opacity, to make faint fills (zones, airspaces, territory) stand out
export const MAX_LAYER_OPACITY = 2

/** `value` as a layer opacity factor, between MIN_LAYER_OPACITY and MAX_LAYER_OPACITY; anything that is not a number
 * gives undefined. */
export function layerOpacity(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(MAX_LAYER_OPACITY, Math.max(MIN_LAYER_OPACITY, value))
}

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  allowed.includes(value as T) ? (value as T) : undefined

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function readController(raw: Record<string, unknown>): ControllerPrefs {
  const out: ControllerPrefs = {}
  const profile = oneOf(raw.profile, PROFILES)
  if (profile) out.profile = profile
  if (strings(raw.hidden)) out.hidden = strings(raw.hidden)
  if (typeof raw.airfields === 'boolean') out.airfields = raw.airfields
  if (typeof raw.airspaces === 'boolean') out.airspaces = raw.airspaces
  if (typeof raw.radar === 'boolean') out.radar = raw.radar
  return out
}

export function readPrefs(): MapPrefs {
  const raw = readJson(PREFS_KEY)
  if (!isObject(raw)) return {}
  const out: MapPrefs = {}
  if (typeof raw.base === 'string') out.base = raw.base
  if (strings(raw.hidden)) out.hidden = strings(raw.hidden)
  const format = oneOf(raw.coordFormat, COORD_FORMATS)
  if (format) out.coordFormat = format
  if (typeof raw.speed === 'number' && Number.isFinite(raw.speed) && raw.speed > 0) out.speed = raw.speed
  const unit = oneOf(raw.unit, DISTANCE_UNITS)
  if (unit) out.unit = unit
  const locale = oneOf(raw.locale, LOCALES)
  if (locale) out.locale = locale
  if ((LOSS_WINDOWS as readonly unknown[]).includes(raw.lossesSince)) out.lossesSince = raw.lossesSince as LossWindow
  if (typeof raw.airfields === 'boolean') out.airfields = raw.airfields
  if (typeof raw.airspaces === 'boolean') out.airspaces = raw.airspaces
  if (isObject(raw.controller)) out.controller = readController(raw.controller)
  if (isObject(raw.opacity)) {
    const opacity: Record<string, number> = {}
    for (const [key, value] of Object.entries(raw.opacity)) {
      const kept = layerOpacity(value)
      if (kept !== undefined) opacity[key] = kept
    }
    out.opacity = opacity
  }
  return out
}

/** Merges `patch` into what is stored; a storage that refuses (private mode) is ignored. */
export function writePrefs(patch: MapPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...patch }))
  } catch {
    // the choice lasts for this page only
  }
}

export function writeControllerPrefs(patch: ControllerPrefs): void {
  writePrefs({ controller: { ...readPrefs().controller, ...patch } })
}

/** The layers of Contrôleur (*controller*), with its first ones where the user chose nothing, or those every other
 * profile shares. */
export function readLayerPrefs(controller: boolean): LayerPrefs & { hidden: string[] } {
  const { hidden, airfields, airspaces } = (controller ? readPrefs().controller : readPrefs()) ?? {}
  return {
    hidden: hidden ?? (controller ? [...CONTROLLER_HIDDEN] : []),
    ...(airfields !== undefined || controller ? { airfields: airfields ?? true } : {}),
    ...(airspaces !== undefined ? { airspaces } : {}),
  }
}

export function writeLayerPrefs(controller: boolean, patch: LayerPrefs): void {
  if (controller) writeControllerPrefs(patch)
  else writePrefs(patch)
}

export interface ToolSettings {
  coordFormat: CoordFormat
  speed: number
  unit: DistanceUnit
}

/** The tool settings of `prefs`, with the old SITAC's defaults: DMS, 250 kt, nautical miles. */
export function toolSettings(prefs: MapPrefs): ToolSettings {
  return { coordFormat: prefs.coordFormat ?? 'dms', speed: prefs.speed ?? 250, unit: prefs.unit ?? 'nm' }
}

// A markpoint asks DCS for its point once placed (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION): `source` is `dcs` when the
// campaign's server answered (`lat`/`lon` are then DCS's, with its `elevation` in metres and its `mgrs`), `site` when
// it could not (the site's own coordinates, no elevation); absent while the answer is awaited, and on a markpoint kept
// from before
export interface Markpoint {
  lat: number
  lon: number
  label: string
  source?: 'dcs' | 'site'
  elevation?: number
  mgrs?: string
}

const isMarkpoint = (m: unknown): m is Markpoint =>
  isObject(m) &&
  typeof m.lat === 'number' &&
  Number.isFinite(m.lat) &&
  typeof m.lon === 'number' &&
  Number.isFinite(m.lon) &&
  typeof m.label === 'string'

/** A stored markpoint with its known fields only; DCS's answer is kept only whole (a number elevation). */
function markpointOf(m: Markpoint): Markpoint {
  const out: Markpoint = { lat: m.lat, lon: m.lon, label: m.label }
  if (m.source === 'dcs' && typeof m.elevation === 'number' && Number.isFinite(m.elevation)) {
    out.source = 'dcs'
    out.elevation = m.elevation
    if (typeof m.mgrs === 'string' && m.mgrs) out.mgrs = m.mgrs
  } else if (m.source === 'site') out.source = 'site'
  return out
}

/** The user's markpoints on one campaign (its key), malformed entries skipped. */
export function readMarkpoints(campaignKey: string): Markpoint[] {
  const raw = readJson(MARKPOINTS_KEY)
  const list = isObject(raw) ? raw[campaignKey] : null
  return Array.isArray(list) ? list.filter(isMarkpoint).map(markpointOf) : []
}

export function writeMarkpoints(campaignKey: string, markpoints: Markpoint[]): void {
  try {
    const raw = readJson(MARKPOINTS_KEY)
    const all: Record<string, unknown> = isObject(raw) ? raw : {}
    if (markpoints.length) all[campaignKey] = markpoints
    else delete all[campaignKey]
    localStorage.setItem(MARKPOINTS_KEY, JSON.stringify(all))
  } catch {
    // kept for this page only
  }
}

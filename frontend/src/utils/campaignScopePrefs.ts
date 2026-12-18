// What the controller's scope remembers in the browser (never on the account), for every campaign: its settings
// under one key, each contact's own data block choice under another (by DCS unit name). Anything unreadable gives the
// default, field by field.
import {
  BLOCK_FIELDS,
  DEFAULT_BLOCK,
  DEFAULT_FILTERS,
  SHEET_FIELDS,
  type BlockChoice,
  type BlockField,
  type ContactBlock,
  type ScopeFilters,
  type SheetField,
} from '@/utils/campaignScope'
import { MAX_REPORT_DISTANCE, NO_COMMON_SETTINGS, type CommonCardSettings } from '@/utils/campaignControl'
import { COORD_FORMATS } from '@/types/campaignControl'

export const SCOPE_PREFS_KEY = 'campaign-scope-prefs'
export const SCOPE_BLOCKS_KEY = 'campaign-scope-blocks'

export const VECTOR_SECONDS = [30, 60, 120] as const
export const TRAIL_SECONDS = [0, 30, 60, 120, 180, 300] as const
export const TRAIL_INTERVALS = [1, 2, 5, 10] as const

export interface ScopeSettings {
  radar: boolean // the « Radar » switch, off by default
  vectorSeconds: number
  minuteMarks: boolean
  trailSeconds: number // 0: no trail
  trailInterval: number // seconds between two points of a trail
  block: BlockChoice
  magnetic: boolean // bearings magnetic (BRAA, bullseye) rather than true
  fuelPercent: number // below it, the fuel line turns to the low fuel colour
  rings: boolean // range rings around a selected contact
  filters: ScopeFilters
  cards: CommonCardSettings // a controller's, for all the contact cards he opens
  // the fields taken off the sheets (FEAT-SITAC-CARD-CONTENT): kept as those hidden, so that a field added later shows
  sheetHidden: SheetField[]
}

export const DEFAULT_SCOPE: ScopeSettings = {
  radar: false,
  vectorSeconds: 60,
  minuteMarks: true,
  trailSeconds: 60,
  trailInterval: 5,
  block: DEFAULT_BLOCK,
  magnetic: true,
  fuelPercent: 20,
  rings: false,
  filters: DEFAULT_FILTERS,
  cards: NO_COMMON_SETTINGS,
  sheetHidden: [],
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
const among = (value: unknown, allowed: readonly number[], fallback: number) =>
  allowed.includes(value as number) ? (value as number) : fallback
const band = (value: unknown) => (isNumber(value) && value >= 0 ? value : null)

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

function fields(value: unknown, fallback: BlockField[]): BlockField[] {
  return Array.isArray(value) ? BLOCK_FIELDS.filter((f) => value.includes(f)) : fallback
}

function readSheetHidden(value: unknown): SheetField[] {
  return Array.isArray(value) ? SHEET_FIELDS.filter((f) => value.includes(f)) : []
}

function readBlock(value: unknown, fallback: BlockChoice): BlockChoice {
  const raw = isObject(value) ? value : {}
  return { short: fields(raw.short, fallback.short), full: fields(raw.full, fallback.full) }
}

function readFilters(value: unknown): ScopeFilters {
  const raw = isObject(value) ? value : {}
  const kinds = isObject(raw.kinds) ? raw.kinds : {}
  const sides = isObject(raw.sides) ? raw.sides : {}
  return {
    altitudeMin: band(raw.altitudeMin),
    altitudeMax: band(raw.altitudeMax),
    speedMin: band(raw.speedMin),
    speedMax: band(raw.speedMax),
    kinds: {
      aircraft: bool(kinds.aircraft, true),
      helicopter: bool(kinds.helicopter, true),
      ground: bool(kinds.ground, true),
    },
    sides: { blue: bool(sides.blue, true), red: bool(sides.red, true) },
    mode: raw.mode === 'hidden' ? 'hidden' : 'fade',
    opacity: isNumber(raw.opacity) && raw.opacity >= 0 && raw.opacity <= 1 ? raw.opacity : DEFAULT_FILTERS.opacity,
  }
}

function readCards(value: unknown): CommonCardSettings {
  const raw = isObject(value) ? value : {}
  const distance = raw.reportDistance
  return {
    reportDistance:
      isNumber(distance) && Number.isInteger(distance) && distance >= 1 && distance <= MAX_REPORT_DISTANCE ? distance : null,
    coordFormat: COORD_FORMATS.find((f) => f === raw.coordFormat) ?? null,
    showCircle: raw.showCircle === true,
  }
}

export function readScopeSettings(): ScopeSettings {
  const raw = readJson(SCOPE_PREFS_KEY)
  const r = isObject(raw) ? raw : {}
  return {
    radar: bool(r.radar, DEFAULT_SCOPE.radar),
    vectorSeconds: among(r.vectorSeconds, VECTOR_SECONDS, DEFAULT_SCOPE.vectorSeconds),
    minuteMarks: bool(r.minuteMarks, DEFAULT_SCOPE.minuteMarks),
    trailSeconds: among(r.trailSeconds, TRAIL_SECONDS, DEFAULT_SCOPE.trailSeconds),
    trailInterval: among(r.trailInterval, TRAIL_INTERVALS, DEFAULT_SCOPE.trailInterval),
    block: readBlock(r.block, DEFAULT_SCOPE.block),
    magnetic: bool(r.magnetic, DEFAULT_SCOPE.magnetic),
    fuelPercent:
      isNumber(r.fuelPercent) && r.fuelPercent > 0 && r.fuelPercent < 100 ? r.fuelPercent : DEFAULT_SCOPE.fuelPercent,
    rings: bool(r.rings, DEFAULT_SCOPE.rings),
    filters: readFilters(r.filters),
    cards: readCards(r.cards),
    sheetHidden: readSheetHidden(r.sheetHidden),
  }
}

/** Stores the whole settings; a storage that refuses (private mode) keeps them for this page only. */
export function writeScopeSettings(settings: ScopeSettings): void {
  try {
    localStorage.setItem(SCOPE_PREFS_KEY, JSON.stringify(settings))
  } catch {
    // kept for this page only
  }
}

/** Each contact's own block choice, by DCS unit name; a malformed entry is dropped (the contact follows the global). */
export function readContactBlocks(): Record<string, ContactBlock> {
  const raw = readJson(SCOPE_BLOCKS_KEY)
  const out: Record<string, ContactBlock> = {}
  if (!isObject(raw)) return out
  for (const [name, value] of Object.entries(raw)) {
    if (!isObject(value)) continue
    if (value.mode === 'hidden') out[name] = { mode: 'hidden' }
    else if (value.mode === 'own') out[name] = { mode: 'own', ...readBlock(value, { short: [], full: [] }) }
  }
  return out
}

export function writeContactBlocks(blocks: Record<string, ContactBlock>): void {
  try {
    localStorage.setItem(SCOPE_BLOCKS_KEY, JSON.stringify(blocks))
  } catch {
    // kept for this page only
  }
}

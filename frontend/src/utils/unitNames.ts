// NATO names of the air defence types (VMCT FEAT-SITAC-NATO-NAMES): the file `veaf-build nato-names` writes from
// VMCT's sourced table, served from `public/units/`. The map names an air defence unit the way it is said on the
// radio (« SA-11 Gadfly ») and shows its DCS type after it, smaller. A type the file does not know (an aircraft, a
// tank, a type DCS added since) keeps its DCS type alone.

export type UnitRole =
  | 'search-radar'
  | 'track-radar'
  | 'search-track-radar'
  | 'early-warning'
  | 'launcher'
  | 'command-post'
  | 'gun'
  | 'manpads'
  | 'rangefinder'
  | 'searchlight'
  | 'generator'

export interface UnitName {
  name: string // the NATO number and reporting name, or the system's usual name when it has none
  nato: boolean
  role?: UnitRole
  radar?: string // the NATO name of the unit's own radar
}

export interface UnitNameFile {
  units: Record<string, UnitName>
}

type Translate = (key: string, params?: Record<string, string | number>, fallback?: string) => string

let pending: Promise<UnitNameFile | null> | null = null

/** The NATO name file, fetched once per page; null when the site has none (or it cannot be read). */
export function loadUnitNames(fetcher: typeof fetch = fetch): Promise<UnitNameFile | null> {
  if (!pending)
    pending = fetcher('/units/nato-names.json')
      .then((response) => (response.ok ? (response.json() as Promise<UnitNameFile>) : null))
      .then((file) => (file && file.units && typeof file.units === 'object' ? file : null))
      .catch(() => null)
  return pending
}

/** Forgets the fetched file (tests). */
export function clearUnitNameCache() {
  pending = null
}

/** The entry of a DCS type; null for a type the file does not know, or with no file. */
export function unitName(type: string | null | undefined, file: UnitNameFile | null | undefined): UnitName | null {
  if (!type || !file) return null
  const entry = Object.prototype.hasOwnProperty.call(file.units, type) ? file.units[type] : undefined
  return entry && typeof entry.name === 'string' && entry.name ? entry : null
}

/**
 * How the map names a unit: `name` first, then `note`, smaller — the unit's role, its radar's NATO name and its DCS
 * type. A type the file does not know is named by its DCS type, with no note.
 */
export function typeLabel(
  type: string | null | undefined,
  file: UnitNameFile | null | undefined,
  t: Translate,
): { name: string; note: string } {
  const entry = unitName(type, file)
  if (!entry) return { name: type ?? '', note: '' }
  const role = entry.role ? t(`unitRole.${entry.role}`, {}, entry.role) : ''
  return { name: entry.name, note: [role, entry.radar ?? '', type ?? ''].filter(Boolean).join(' · ') }
}

/** The same in one line of plain text, for a sentence (a weapon's shooter, a hit target): « SA-11 Gadfly (SA-11 Buk LN 9A310M1) ». */
export function typeText(type: string | null | undefined, file: UnitNameFile | null | undefined): string {
  const entry = unitName(type, file)
  return entry ? `${entry.name} (${type})` : (type ?? '')
}

// The controller's own side on the airfield and airspace layers (VMCT FEAT-SITAC-ATC-OWN-SIDE): below the game
// master's full view, the « Aérodromes » layer keeps the airfields the side holds, and the « Espaces aériens » layer
// the airspaces of those airfields. A restricted, prohibited or danger area (R, P, D) is a hazard, not an ownership:
// it stays for everyone. Any other airspace tied to no held airfield is hidden.
import type { CampaignZone, LiveAirfield } from '@/types/campaign'
import { airfieldAt, type Airfield, type AirfieldFile } from './airfields'
import { insidePolygon, type Airspace, type AirspaceFile } from './airspaces'

// the airspaces an airfield's controllers own: its control zone, its traffic zone, its terminal and control areas
const AIRPORT_TYPES = new Set(['CTR', 'MCTR', 'ATZ', 'MATZ', 'TMA', 'CTA'])
// the hazards every side sees
const HAZARD_TYPES = new Set(['R', 'P', 'D'])
// words of an airspace's name that name no place
const GENERIC_WORDS = new Set(['CTR', 'MCTR', 'ATZ', 'MATZ', 'TMA', 'MTMA', 'CTA', 'SECTOR', 'NORTH', 'SOUTH', 'EAST', 'WEST', 'WEEKEND', 'FROM'])

/** The words of a name, upper case and without accents, four letters or more: « Tbilisi-Lochini » → TBILISI, LOCHINI. */
export function nameWords(name: string): string[] {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter((word) => word.length >= 4 && !GENERIC_WORDS.has(word))
}

/** The airfields an airport airspace serves: those inside it; when none is, those whose name it bears
 * (« KUTAISI TMA 2 » → Kutaisi). Empty for any other airspace, or one tied to no airfield. */
export function airspaceAirfields(airspace: Airspace, airfields: Airfield[]): Airfield[] {
  if (!AIRPORT_TYPES.has(airspace.type)) return []
  const inside = airfields.filter((a) => insidePolygon([a.lat, a.lon], airspace.polygon))
  if (inside.length) return inside
  const words = new Set(nameWords(airspace.name))
  if (!words.size) return []
  return airfields.filter((a) => nameWords(a.name).some((word) => words.has(word)))
}

/** The ids of the airfields `side` holds: those a campaign airfield zone of that side stands on. */
export function heldAirfieldIds(airfields: Airfield[], zones: CampaignZone[], side: string): Set<number> {
  const held = new Set<number>()
  for (const zone of zones) {
    if (zone.kind !== 'airfield' || zone.owner !== side) continue
    const field = airfieldAt(airfields, [zone.lat, zone.lon])
    if (field) held.add(field.id)
  }
  return held
}

/** The side of each airfield as the mission says it (VMCT FEAT-SITAC-LIVE-FEEDBACK), by id; null when it did not. */
export function airfieldSides(airfields: LiveAirfield[] | undefined): Map<number, string> | null {
  if (!Array.isArray(airfields)) return null
  return new Map(airfields.filter((a) => typeof a?.id === 'number').map((a) => [a.id, a.side]))
}

/** The airfield file cut to the airfields in `held`. */
export function ownSideAirfields(file: AirfieldFile, held: ReadonlySet<number>): AirfieldFile {
  return { ...file, airfields: file.airfields.filter((a) => held.has(a.id)) }
}

/** The airspace file cut to the hazards and the airspaces of the airfields in `held`. `airfields` is the theatre's
 * whole list (a TMA tied to a field the side does not hold stays hidden). */
export function ownSideAirspaces(file: AirspaceFile, airfields: Airfield[], held: ReadonlySet<number>): AirspaceFile {
  return {
    ...file,
    airspaces: file.airspaces.filter(
      (airspace) => HAZARD_TYPES.has(airspace.type) || airspaceAirfields(airspace, airfields).some((a) => held.has(a.id)),
    ),
  }
}

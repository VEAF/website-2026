// What the controllers keep about a campaign (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part C): the VEAF flights list, the
// campaign's zones and the contact cards of the pilots.

export interface VeafFlight {
  id: number
  name: string
  position: number
  aircraft_types: string[]
}

export interface VeafFlightIn {
  name: string
  aircraft_types: string[]
}

export interface CircleGeometry {
  center: [number, number]
  radius_m: number
}

export interface PolygonGeometry {
  points: [number, number][]
}

export interface CampaignZone {
  id: number
  name: string
  shape: 'circle' | 'polygon'
  geometry: CircleGeometry | PolygonGeometry
  created_by_nickname: string
}

/** The side a controller or a game master works for on a server's map; a campaign's is its players' side. */
export type Side = 'blue' | 'red'

export const NOTE_KINDS = ['attack', 'capture', 'resupply', 'defend', 'free'] as const
export type NoteKind = (typeof NOTE_KINDS)[number]

/** A tactical note on a server's map (VMCT FEAT-SITAC-LIVE-FEEDBACK), for the human players of its side. */
export interface MapNote {
  id: number
  side: Side
  kind: NoteKind
  lat: number
  lon: number
  text: string
  author_nickname: string
  updated_at: string
}

export interface MapNoteIn {
  key: string
  theatre: string
  side: Side
  kind: NoteKind
  lat: number
  lon: number
  text: string
}

/** A side's notes; `drawn`, after a write, tells whether the running mission got them for its F10 map. */
export interface MapNoteList {
  notes: MapNote[]
  drawn: boolean | null
}

export interface CampaignZoneIn {
  key: string
  side?: Side
  name: string
  shape: 'circle' | 'polygon'
  geometry: Partial<CircleGeometry & PolygonGeometry>
}

export const COORD_FORMATS = ['mgrs', 'ddm', 'dms'] as const
export type CoordFormat = (typeof COORD_FORMATS)[number]

export interface ContactCardKey {
  key: string
  started: number
  player_name: string
  spawned_at: number
}

/** A card in the reader's view: the callsign for everyone, the rest for the controllers, `note` for its writer. */
export interface ContactCard {
  player_name: string
  spawned_at: number
  callsign: string | null
  superseded: boolean
  mission?: string | null
  zone?: string | null
  report_distance?: number | null
  coord_format?: CoordFormat | null
  show_circle?: boolean | null
  note?: string | null
}

/** The three settings: null for « not set by hand », left out to keep the card's. */
// a field left out keeps the card's (FEAT-SITAC-CARD-CONTENT: a field hidden on the sheet is not written)
export interface ContactCardIn extends ContactCardKey {
  callsign: string | null
  mission?: string | null
  zone?: string | null
  report_distance?: number | null
  coord_format?: CoordFormat | null
  show_circle?: boolean | null
}

export interface ContactRespawnIn {
  key: string
  started: number
  player_name: string
  from_spawned_at: number
  to_spawned_at: number
  keep: boolean
}

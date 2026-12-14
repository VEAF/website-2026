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

export interface CampaignZoneIn {
  key: string
  name: string
  shape: 'circle' | 'polygon'
  geometry: Partial<CircleGeometry & PolygonGeometry>
}

export type CoordFormat = 'mgrs' | 'ddm' | 'dms'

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

export interface ContactCardIn extends ContactCardKey {
  callsign: string | null
  mission: string | null
  zone: string | null
  report_distance: number | null
  coord_format: CoordFormat | null
  show_circle: boolean
}

export interface ContactRespawnIn {
  key: string
  started: number
  player_name: string
  from_spawned_at: number
  to_spawned_at: number
  keep: boolean
}

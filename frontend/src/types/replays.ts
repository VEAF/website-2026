/** A Tacview recording of a VEAF server, as the site relays it from the bot. */
export interface ReplayRecording {
  id: number
  server_name: string | null
  title: string | null
  size: number
  duration: number
  /** when the recording was made, naive ISO in UTC */
  recorded_at: string | null
  aircraft: number
}

export interface ReplayList {
  rows: ReplayRecording[]
  total: number
  offset: number
  limit: number
  /** false while the bot has no replay index at all */
  indexed: boolean
}

export interface ReplayPilot {
  name: string
  hits: number
}

export interface ReplayAircraft {
  object_id: number
  type: string
  name: string
  pilot: string
  group_name: string
  created_offset: number
  deleted_offset: number
  /** flown under one of the visitor's pilot names */
  mine: boolean
}

export interface ReplayDetail {
  recording: ReplayRecording
  aircraft: ReplayAircraft[]
}

export interface ReplayContext {
  servers: string[]
  has_player: boolean
  /** the name « Mes vols » searches for */
  pilot_name: string | null
}

export interface ReplayFilters {
  server_name?: string
  date_from?: string
  date_to?: string
  pilot?: string
  mine?: boolean
  offset?: number
  limit?: number
}

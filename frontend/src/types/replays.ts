/** A Tacview recording of a VEAF server, as the site relays it from the bot. */
export interface ReplayRecording {
  id: number
  server_name: string | null
  title: string | null
  size: number
  /** Tacview's flight time, in seconds: the pauses are left out */
  duration: number
  /** when the recording was made, naive ISO in UTC */
  recorded_at: string | null
  /** when the file was last written, naive ISO in UTC: the end of the mission run, pauses included; null while the
   * bot does not send it */
  ended_at?: string | null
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
  /** flown by the visitor's linked DCS player (matched on its UCID by the backend) */
  mine: boolean
}

export interface ReplayDetail {
  recording: ReplayRecording
  aircraft: ReplayAircraft[]
}

export interface ReplayContext {
  servers: string[]
  /** a linked DCS player: without one, a member sees no replay */
  has_player: boolean
  /** ROLE_REPLAYS_ALL or admin: every recording and aircraft, the whole file, the pilot filter */
  can_see_all: boolean
}

export interface ReplayFilters {
  server_name?: string
  date_from?: string
  date_to?: string
  pilot?: string
  mine?: boolean
  /** ROLE_REPLAYS_ALL only: also the recordings nobody flew in (under 2 min, or no player) */
  show_empty?: boolean
  offset?: number
  limit?: number
}

/** One radio track of a download: every frequency of one side, mixed. */
export interface ReplayRadioTrack {
  side: 'blue' | 'red'
  transmissions: number
}

/** The recorded SRS radio a download carries: with tracks, the download is a zip; without, `reason` says why. */
export interface ReplayRadio {
  tracks: ReplayRadioTrack[]
  reason: string | null
}

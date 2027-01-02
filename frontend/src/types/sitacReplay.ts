// The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03), as /api/sitac-replay gives it. Times are ISO strings in
// the answers, epoch seconds in a window's lines (`t`), as the recording stores them.

export type ReplayView = 'blue' | 'red' | 'game_master'
export const REPLAY_VIEWS: readonly ReplayView[] = ['blue', 'red', 'game_master']

export interface ReplaySegment {
  since: string
  until: string
}

export interface ReplayItem {
  id: number
  server_name: string
  mission: string | null
  theatre: string | null
  origin: string
  status: string
  started_at: string
  ended_at: string | null
  by: string | null
  radio_status: string | null
  size_bytes: number
  // kept past the retention by the recordings admin
  keep: boolean
}

export interface ReplayBuffer {
  server_id: number
  server_name: string
  mission: string | null
  theatre: string | null
  since: string | null
  until: string | null
  segments: ReplaySegment[]
}

export interface ReplayList {
  items: ReplayItem[]
  total: number
  servers: string[] // the choices of the filter
  buffers: ReplayBuffer[]
  see_all: boolean
  has_player: boolean
  can_watch_buffer: boolean
  // ROLE_SITAC_RECORDINGS_ADMIN: export, import, delete, keep
  can_manage: boolean
}

export interface ReplayInfo {
  kind: 'recording' | 'buffer'
  id: number
  server_name: string
  key: string | null
  mission: string | null
  theatre: string | null
  status: string | null
  origin: string | null
  by: string | null
  since: string | null
  until: string | null
  segments: ReplaySegment[]
  views: ReplayView[]
  // `saved` (its own copy), `gateway` (a buffer, straight from the SRS gateway), `pending`, `none`, `failed`
  radio: string | null
  radio_note: string | null
  can_save: boolean
  // ticket 09: « Marquer » at the moment shown (absent from an older backend and from a file opened from the PC)
  can_mark?: boolean
  // ticket 07: the marks dropped on the timeline, in time order (absent from an older backend)
  marks?: ReplayMark[]
  window_s: number
}

/** A mark of the timeline (ticket 07): when (ISO), what, and who dropped it. */
export interface ReplayMark {
  t: string
  text: string
  by: string | null
}

export interface ReplayObjects {
  zones: Record<string, unknown>[]
  notes: Record<string, unknown>[]
  cards: Record<string, unknown>[]
}

export interface ReplayMission {
  name: string | null
  theatre: string | null
}

/** One line of a recording (`sitac_store` of the backend); only the fields of its type are present. */
export interface ReplayLine {
  t: number
  type: 'frame' | 'objects' | 'change' | 'gap' | 'mission' | string
  view?: string
  full?: boolean
  data?: Record<string, unknown>
  object?: 'zone' | 'note' | 'card' | string
  op?: 'create' | 'update' | 'delete' | 'clear_before' | string
  id?: number | null
  by?: string | null
  since?: number
  name?: string | null
  theatre?: string | null
  text?: string
}

/** A period of a recording for one view: the state at `since`, then its lines up to `until` (epoch seconds). */
export interface ReplayWindow {
  since: number
  until: number
  objects: ReplayObjects
  frame: Record<string, unknown> | null
  // when that frame was read (absent from an older backend)
  frame_t?: number | null
  mission: ReplayMission | null
  lines: ReplayLine[]
}

export interface ReplayTransmission {
  id: number
  started_at: string
  ended_at: string
  coalition: number | null
  sender: string | null
  unit: string | null
  frequency_mhz: number | null
  // AM or FM; absent from an older backend
  modulation?: string | null
  kind: string | null
}

export interface ReplayRadioTrack {
  side: string
  since: string
  until: string
  url: string
}

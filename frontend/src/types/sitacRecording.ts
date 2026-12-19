// The SITAC's recording of a server (VMCT FEAT-SITAC-FLIGHT-RECORDING 02), as GET /sitac-recording/status gives it

export interface RecordingRun {
  id: number
  started_at: string | null
  by: string | null
  // the recorder stops by itself `auto_stop_minutes` after this time (the starter last held a slot, or the start)
  auto_stop_from: string | null
}

export interface RecordingSchedule {
  id: number
  // 0 = Monday … 6 = Sunday
  days: number[]
  // HH:MM, Paris time; an end at or before the start ends the next day
  start: string
  end: string
  label: string | null
  created_by: string
}

export interface RecordingStatus {
  available: boolean
  off: boolean
  // the red dot: the recorder or a schedule records now
  recording: boolean
  can_record: boolean
  can_watch_buffer: boolean
  // the server's id, for the roles: opens its buffer in the player (ticket 03)
  server_id?: number | null
  buffering: boolean | null
  // D2: the last `buffer_minutes` of recorded flight, the pauses not counted; its stretches of flight, the gaps between
  // two being pauses (nobody on the server, a restart)
  buffer: { since: string; until: string; segments: { since: string; until: string }[] } | null
  buffer_minutes: number | null
  auto_stop_minutes: number | null
  recorder: RecordingRun | null
  schedule: RecordingRun | null
  schedules: RecordingSchedule[] | null
}

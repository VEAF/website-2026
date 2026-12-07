export type Modulation = 'AM' | 'FM'

export interface RadioFrequency {
  mhz: number
  modulation: Modulation
}

export interface RadioServer {
  // DCSServerBot name: what the backend expects
  name: string
  label: string
  srs_port: number
}

export interface RadioVoice {
  // Piper voice name on the gateway
  id: string
  label: string
}

export interface RadioMessageIn {
  server_name: string
  frequencies: RadioFrequency[]
  coalition: 0 | 1 | 2
  text: string
  voice: string | null
  // Admins only: also send on 243.0 AM (uhf), 121.5 AM (vhf) or both
  guard?: GuardChoice | null
}

export type GuardChoice = 'uhf' | 'vhf' | 'both'

export interface RadioSent {
  id: number
  gateway_id: string | null
  queued: number | null
}

export interface RadioMessageLog {
  id: number
  created_at: string
  user_id: number | null
  author_nickname: string
  server_name: string
  srs_port: number
  frequencies: string
  // One of the frequencies is a guard frequency (243.0 or 121.5 MHz)
  on_guard: boolean
  coalition: number
  text: string
  voice: string | null
  // null: the gateway could not be reached
  status_code: number | null
  gateway_id: string | null
  error: string | null
  // The author today: no "Bannir" button for an admin or someone already banned
  author_is_admin: boolean
  author_banned: boolean
}

export interface RadioBanIn {
  user_id: number
  reason: string
  // null: for good
  ends_at: string | null
}

export interface RadioBan {
  id: number
  user_id: number
  user_nickname: string
  reason: string
  created_at: string
  created_by_nickname: string
  ends_at: string | null
  lifted_at: string | null
  lifted_by_nickname: string | null
  active: boolean
}

// Live radio (listen and talk from the browser through the SRS gateway)
export interface RadioLiveTicket {
  // Single use, about 60 s: open the WebSocket right away
  ticket: string
  expires_in: number
  // Path of the WebSocket on the site's origin
  ws_path: string
  callsign: string
  srs_port: number
  transmit: boolean
  guard: boolean
  tx_per_minute: number
}

export interface LiveRadioSetting {
  freq_mhz: number
  modulation: Modulation
  // Guard watch as the gateway applied it (missing from older gateways)
  guard_mhz?: number | null
}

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
  // The DCS server has a password: cadets and members only, as in game (VMCT FEAT-CAMPAIGN-SITAC-ACCESS)
  private?: boolean
  // The user may speak there (the server's rule or ROLE_RADIO, and no radio ban); listed means they may listen
  transmit?: boolean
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

// A radio of a pilot connected to SRS, as the gateway lists it (protocol 3): AM or FM, tuned
export interface RadioPilotRadio {
  // 1 to 10 in SRS (0 is the intercom, never listed)
  index: number
  freq_mhz: number
  modulation: string
  // Guard watch (SRS's `secFreq`), null without
  guard_mhz: number | null
  encrypted: boolean
  // Name of the radio in the aircraft, often empty
  name: string
}

// A human pilot in an aircraft, whose radios a web user may follow
export interface RadioPilot {
  // SRS GUID
  id: string
  name: string
  // 0 neutral, 1 red, 2 blue
  coalition: number
  // Aircraft type, DCS's name ("F-16C_50")
  unit: string
  radios: RadioPilotRadio[]
}

// A named channel of the running mission's radio plan (VEAF scripts, through DCSServerBot)
export interface RadioChannel {
  // blue, red, neutral, or all (both sides)
  side: string
  // airfield, support, carrier, jtac, flight, beacon, other
  kind: string
  name: string
  // The kneeboard's title (TACAN included)
  title: string
  freq_mhz: number
  modulation: Modulation
}

export interface RadioChannelList {
  server_name: string
  theatre: string | null
  // The mission's counter, +1 at each list it sends; null when it sent none
  seq: number | null
  channels: RadioChannel[]
}

// An airfield of the running mission with its VHF frequencies (AM), DCS's ATC defaults
export interface RadioAirbase {
  name: string
  code: string | null
  coalition: number | null
  vhf_mhz: number[]
}

export interface LiveRadioSetting {
  freq_mhz: number
  modulation: Modulation
  // Guard watch as the gateway applied it (missing from older gateways)
  guard_mhz?: number | null
}

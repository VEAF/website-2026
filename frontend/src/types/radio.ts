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

export interface RadioMessageIn {
  server_name: string
  frequencies: RadioFrequency[]
  coalition: 0 | 1 | 2
  text: string
  voice: string | null
}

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
  coalition: number
  text: string
  voice: string | null
  // null: the gateway could not be reached
  status_code: number | null
  gateway_id: string | null
  error: string | null
}

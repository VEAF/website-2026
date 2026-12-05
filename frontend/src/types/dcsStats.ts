// Statistics DCSServerBot computes for its public site, as the backend serves them.

export type ActivityWindow = '30d' | '90d' | '1y' | 'all'
export type LeaderboardMetric =
  | 'playtime'
  | 'air_targets'
  | 'ships'
  | 'air_defence'
  | 'ground_targets'
  | 'kd_ratio'
  | 'pvp_kd_ratio'
export type StatsPeriod = 'all' | 'week' | 'month' | 'quarter' | 'halfyear' | 'year'

// --- Server page ---

export interface ActivityWeek {
  week: string
  playtime: number
  pilots: number
  sorties: number
}

export interface Activity {
  window: string
  weeks: ActivityWeek[]
  air_starts: boolean
}

export interface HourBucket {
  hour: number
  seconds: number
  sessions: number
}

export interface WeekdayBucket {
  dow: number
  seconds: number
  sessions: number
}

export interface Hours {
  hours: HourBucket[]
  weekdays: WeekdayBucket[]
}

export interface AircraftRow {
  slot: string
  playtime: number
  sessions: number
}

export interface ServerSiteStats {
  activity: Activity | null
  hours: Hours | null
  aircraft: { rows: AircraftRow[] } | null
}

// --- Leaderboard ---

export interface LeaderboardRow {
  rank: number
  name: string
  nickname: string | null
  value: number
  aircraft: string
  playtime: number
  sorties: number
  landings: number
  kills: number
  pvp: number
  crashes: number
  ejections: number
}

export interface Leaderboard {
  available: boolean
  metric: LeaderboardMetric
  period: StatsPeriod
  offset: number
  limit: number
  has_next: boolean
  rows: LeaderboardRow[]
}

// --- Pilot profile ---

export interface PilotTotals {
  playtime: number
  sessions: number
  sorties: number
  kills: number
  deaths: number
  landings: number
}

export interface PilotAircraft {
  aircraft: string
  playtime: number
  sessions: number
}

export interface PilotSession {
  hop_on: string | null
  hop_off: string | null
  slot: string | null
  server_name: string | null
  mission_name: string | null
  playtime: number | null
}

export interface PilotStanding {
  period: string
  floor: number
  size: number
  place: number | null
  value: number | null
  sorties: number
  cuts: { top10: number | null; quarter: number | null; half: number | null }
}

export interface CarrierTrap {
  time: string | null
  unit_type: string
  grade: string
  points: number
  wire: number | null
  night: boolean
}

export interface CarrierAchievement {
  id: string
  mark: string
  earned: boolean
  have: number
  need: number
}

export interface PilotCarrier {
  totals: { traps: number; perfect: number; night: number; average_points: number | null; last_trap: string | null }
  traps: CarrierTrap[]
  achievements: CarrierAchievement[]
}

export interface UserSiteStats {
  has_player: boolean
  totals: PilotTotals | null
  per_aircraft: PilotAircraft[]
  recent: PilotSession[]
  standing: PilotStanding | null
  carrier: PilotCarrier | null
}

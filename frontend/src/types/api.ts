export interface TokenResponse {
  access_token: string
  token_type: string
}

/** Discord OAuth callback: "login" carries a token, "link" attaches Discord to the logged-in account. */
export interface DiscordCallbackResponse {
  intent: 'login' | 'link'
  access_token: string | null
  /** Set instead of access_token when no account matches: ask whether the person already has one. */
  signup_token: string | null
  token_type: string
  created: boolean
  password_removed: boolean
  discord: string | null
}

export interface MenuItem {
  id: number
  label: string | null
  type: number
  type_as_string: string | null
  icon: string | null
  theme_classes: string | null
  enabled: boolean
  position: number | null
  link: string | null
  restriction: number
  url_slug: string | null
  page_path: string | null
  items: MenuItem[]
}

// --- Admin MenuItem types ---

export interface AdminMenuItem {
  id: number
  label: string | null
  type: number
  type_as_string: string | null
  icon: string | null
  theme_classes: string | null
  enabled: boolean
  position: number | null
  link: string | null
  restriction: number
  menu_id: number | null
  menu_label: string | null
  url_id: number | null
  url_slug: string | null
  page_id: number | null
  page_title: string | null
}

export interface AdminMenuItemListResponse {
  items: AdminMenuItem[]
  total: number
}

export interface AdminMenuItemTree {
  id: number
  label: string | null
  type: number
  type_as_string: string | null
  icon: string | null
  theme_classes: string | null
  enabled: boolean
  position: number | null
  link: string | null
  restriction: number
  menu_id: number | null
  url_id: number | null
  url_slug: string | null
  page_id: number | null
  page_title: string | null
  items: AdminMenuItemTree[]
}

export interface MenuItemCreate {
  label: string | null
  type: number
  icon: string | null
  theme_classes: string | null
  enabled: boolean
  position: number | null
  link: string | null
  restriction: number
  menu_id: number | null
  url_id: number | null
  page_id: number | null
}

export interface MenuItemUpdate {
  label: string | null
  type: number
  icon: string | null
  theme_classes: string | null
  enabled: boolean
  position: number | null
  link: string | null
  restriction: number
  menu_id: number | null
  url_id: number | null
  page_id: number | null
}

export interface MenuItemReorderEntry {
  id: number
  menu_id: number | null
  position: number
}

export interface Page {
  id: number
  route: string
  path: string
  title: string
  enabled: boolean
  restriction: number
  discord_roles: string[]
  created_at: string | null
  updated_at: string | null
  blocks: PageBlock[]
}

export interface PageBlock {
  id: number
  type: number
  content: string
  number: number
  enabled: boolean
}

// --- Admin page types ---

export interface PageCreate {
  title: string
  route: string
  path: string
  enabled: boolean
  restriction: number
  discord_roles: string[]
}

export interface PageUpdate {
  title: string
  route: string
  path: string
  enabled: boolean
  restriction: number
  discord_roles: string[]
}

export interface AdminPageListResponse {
  items: Page[]
  total: number
}

export interface PageBlockCreate {
  content: string
  number: number
  enabled: boolean
}

export interface PageBlockUpdate {
  content: string
  number: number
  enabled: boolean
}

export interface Server {
  id: number
  name: string
  code: string
  dcsbot_name: string | null
  // the SITAC records this server (VMCT FEAT-SITAC-FLIGHT-RECORDING D1)
  sitac_recording: boolean
  // the mission upload page offers this server
  mission_upload: boolean
}

export interface ServerCreate {
  name: string
  code: string
  dcsbot_name: string | null
  sitac_recording: boolean
  mission_upload: boolean
}

export type ServerUpdate = ServerCreate

export interface AdminServerListResponse {
  items: Server[]
  total: number
}

// DCS players (database entity — not to be confused with PlayerEntry, the live
// player list coming from DCSServerBot)

export interface Player {
  id: number
  ucid: string
  nickname: string | null
  join_at: string | null
  last_join_at: string | null
  user_id: number | null
  user_nickname: string | null
}

export interface PlayerCreate {
  ucid: string
  nickname: string | null
  user_id: number | null
}

export interface PlayerUpdate {
  ucid: string
  nickname: string | null
  user_id: number | null
}

export interface AdminPlayerListResponse {
  items: Player[]
  total: number
}

// DCSServerBot types

export interface SunState {
  state: string
  icon: string
  color: string
  tooltip: string
}

export interface MissionInfo {
  name: string
  uptime: number
  date_time: string | null
  theatre: string
  blue_slots: number | null
  blue_slots_used: number | null
  red_slots: number | null
  red_slots_used: number | null
  sun_state: SunState | null
  mission_time: string | null
  mission_date_time: string | null
}

export interface PlayerEntry {
  nick: string
  side: string | null
  unit_type: string | null
  callsign: string | null
}

export interface DcsBotServer {
  name: string
  status: string
  num_players: number
  // the running mission says it is a persistent campaign (#356)
  campaign_server: boolean
  // the key of its map, null while it has no save
  campaign_key: string | null
  mission: MissionInfo | null
  players: PlayerEntry[]
}

export interface DcsBotStats {
  total_players: number
  active_players: number
  total_sorties: number
  avg_playtime: number
  total_kills: number
  total_deaths: number
  total_pvp_kills: number
  total_pvp_deaths: number
}

export interface DcsBotPage {
  servers: DcsBotServer[]
  stats: DcsBotStats | null
}

// DCSServerBot server detail types

export interface WeatherInfo {
  temperature: number | null
  wind_speed: number | null
  wind_direction: number | null
  pressure: number | null
  visibility: number | null
  clouds_base: number | null
  clouds_density: number | null
  precipitation: number | null
  fog_enabled: boolean | null
  fog_visibility: number | null
  dust_enabled: boolean | null
  dust_visibility: number | null
}

export interface DcsBotServerDetail {
  name: string
  status: string
  num_players: number
  campaign_server: boolean
  campaign_key: string | null
  address: string | null
  password: string | null
  restart_time: string | null
  mission: MissionInfo | null
  players: PlayerEntry[]
  weather: WeatherInfo | null
}

export interface TopTheatre {
  theatre: string
  playtime_hours: number
}

export interface TopMission {
  mission_name: string
  playtime_hours: number
}

export interface TopModule {
  module: string
  playtime_hours: number
}

export interface DcsBotAttendance {
  current_players: number
  unique_players_24h: number
  total_playtime_hours_24h: number
  discord_members_24h: number
  unique_players_7d: number
  total_playtime_hours_7d: number
  discord_members_7d: number
  unique_players_30d: number
  total_playtime_hours_30d: number
  discord_members_30d: number
  total_sorties: number | null
  total_kills: number | null
  total_deaths: number | null
  total_pvp_kills: number | null
  total_pvp_deaths: number | null
  top_theatres: TopTheatre[]
  top_missions: TopMission[]
  top_modules: TopModule[]
}

export interface DcsBotServerDetailPage {
  server: DcsBotServerDetail
  stats: DcsBotStats | null
  attendance: DcsBotAttendance | null
}

// --- URL types ---

export interface Url {
  id: number
  slug: string
  target: string
  delay: number
  status: boolean
  created_at: string | null
  updated_at: string | null
}

export interface UrlCreate {
  slug: string
  target: string
  delay: number
  status: boolean
}

export interface UrlUpdate {
  slug: string
  target: string
  delay: number
  status: boolean
}

export interface AdminUrlListResponse {
  items: Url[]
  total: number
}

export interface HeaderData {
  connected_players: number
  next_events_count: number
  discord_voice_count: number
  next_events: {
    id: number
    title: string
    start_date: string
    type: number
    type_color: string
  }[]
}

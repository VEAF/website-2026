export interface UserModule {
  id: number
  module_id: number
  module_name: string | null
  module_code: string | null
  module_long_name: string | null
  module_type: number | null
  module_type_as_string: string | null
  module_period: number | null
  module_period_as_string: string | null
  active: boolean
  level: number
  level_as_string: string | null
}

export interface UserPublic {
  id: number
  nickname: string
  status: number
  status_as_string: string | null
  sim_dcs: boolean
  sim_bms: boolean
  discord: string | null
  forum: string | null
  created_at: string | null
}

export interface UserProfile extends UserPublic {
  modules: UserModule[]
  need_presentation?: boolean | null
  cadet_flights?: number | null
}

export interface UserMe extends UserPublic {
  email: string
  roles: string[]
  need_presentation: boolean
  cadet_flights: number
  modules: UserModule[]
  discord_linked: boolean
  // May speak on a public server (logged in, no active radio ban); a server's own right comes with /radio/servers
  can_send_radio?: boolean
  // May listen on a public server (logged in, ban or not); the campaign map says it for its server (`radio`)
  can_listen_radio?: boolean
}

export interface UserModuleUpdateResponse {
  module_id: number
  active: boolean
  level: number
  level_as_string: string | null
  deleted: boolean
}

export interface UserUpdate {
  discord?: string
  forum?: string
  sim_dcs?: boolean
  sim_bms?: boolean
}

// --- Admin types ---

export interface AdminUser {
  id: number
  email: string
  nickname: string
  roles: string[]
  status: number
  status_as_string: string | null
  sim_dcs: boolean
  sim_bms: boolean
  discord: string | null
  /** false: `discord` is only a name typed by hand */
  discord_linked: boolean
  forum: string | null
  need_presentation: boolean
  cadet_flights: number
  is_ready_to_promote: boolean
  admin_comment: string | null
  disabled: boolean
  created_at: string | null
  updated_at: string | null
}

export interface AdminUserUpdate {
  email: string
  nickname: string
  roles: string[]
  status: number
  discord: string | null
  forum: string | null
  sim_dcs: boolean
  sim_bms: boolean
  need_presentation: boolean
  admin_comment: string | null
}

export interface AdminUserListResponse {
  items: AdminUser[]
  total: number
}

export interface DcsPlayerModuleKills {
  module: string
  kills: number | null
}

export interface DcsPlayerStats {
  playtime: number
  kills: number
  deaths: number
  kdr: number
  kills_pvp: number
  deaths_pvp: number
  kills_planes: number
  kills_helicopters: number
  kills_ships: number
  kills_sams: number
  kills_ground: number
  takeoffs: number
  landings: number
  ejections: number
  crashes: number
  teamkills: number
  kills_by_module: DcsPlayerModuleKills[]
}

export interface UserDcsStats {
  has_player: boolean
  stats: DcsPlayerStats | null
}

/** What merging two accounts would do: everything goes to `keep`, and `close` is disabled. */
export interface UserMergeResult {
  keep: AdminUser
  close: AdminUser
  status_after: string
  discord_moves: boolean
  player_moves: boolean
  roles_added: string[]
  /** given or taken back by the read of the Discord roles that follows the merge */
  roles_gained: string[]
  roles_lost: string[]
  /** Discord did not answer: what it would change is unknown */
  discord_unread: boolean
  modules_raised: number
  /** table -> rows that move to the kept account */
  moved: Record<string, number>
  /** table -> rows that stay on the closed account, the kept one having its own */
  left: Record<string, number>
}

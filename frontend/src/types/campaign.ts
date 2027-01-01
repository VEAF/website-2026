// The campaign map (SITAC): the bot's `sitac` block as the backend forwards it.
// Every key but the public ones is absent from the `public` view, so everything is optional.

export type CampaignView = 'public' | 'advanced' | 'full'
export type CampaignSide = 'blue' | 'red' | 'neutral'
export type LatLon = [number, number]

export interface CampaignListItem {
  key: string
  server_name: string
  campaign: string
  theatre: string | null
  kind: string | null
  updated_at: string | null
  server_status: string | null
  server_label: string | null
}

export interface CampaignZone {
  name: string
  mgrs?: string
  kind?: string
  lat: number
  lon: number
  owner?: string
  waypoint?: number
  awake?: boolean
  wake_reason?: string // why it is kept awake (VMCT): the game master's view only
  capture?: { side?: string; seconds?: number }
  garrison?: { alive?: number; total?: number }
  // FEAT-CAMPAIGN-SITAC-ENEMY-VISIBILITY: what the players' side knows of an enemy zone, « informed » (its garrison) or
  // « detected » (each unit on the map), and for how many seconds more; the composition of a zone it knows (its own, or
  // an enemy one under intelligence). Advanced pilot and above.
  intel?: { level?: 'informed' | 'detected'; seconds?: number }
  composition?: { type?: string; count?: number }[]
  structures?: { standing?: number; total?: number }
  weather?: CampaignZoneWeather // an airfield's weather, as its ATIS gives it (VMCT)
  // FEAT-CAMPAIGN-REX-FEEDBACK-2026-12-12 08: the mission time each running timer ends at, on the clock of `updated`.
  // A capture and a depot or factory building rebuilt: every view. An assault convoy announced: the players' side's
  // below the game master, every side's for him. A sortie given up after failures (`bans`): the game master's only.
  capture_ends?: number
  rebuilt_at?: number
  rebuild_kind?: 'depot' | 'factory'
  assaults?: { side?: string; from?: string; at?: number }[]
  bans?: { kind?: string; side?: string; ends?: number }[]
  elevation?: number // the terrain elevation at its centre, metres (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION)
}

// An airfield's weather (VMCT, `veafWeather.sitacWeather`), rounded the way the ATIS prints it: the surface wind
// 10 m above the ground, where it blows FROM, in degrees true and magnetic; QNH (at sea level) and QFE (on the
// ground) in whole hPa and in inHg to two decimals; the temperature in whole °C, read at sea level like the ATIS's.
export interface CampaignZoneWeather {
  qnh_hpa?: number
  qnh_inhg?: number
  qfe_hpa?: number
  qfe_inhg?: number
  temperature_c?: number
  wind_from_true?: number
  wind_from_mag?: number
  wind_kt?: number
  wind_mps?: number
  calm?: boolean // the ATIS says "calm": 0.5 m/s or less
  runway?: string // the runway in service as the ATIS recommends it ("09"); absent when the ATIS gives none
  clouds?: CampaignZoneClouds // the clouds as the ATIS gives them; absent with no clouds
}

// An airfield's clouds, as the ATIS's cloud line gives them: the coverage (FEW, SCT, BKN, OVC) and the base in feet
// ABOVE THE GROUND, rounded to 500 ft; `{ coverage: 'CAVOK' }` when the ATIS says CAVOK instead (no base).
export interface CampaignZoneClouds {
  coverage?: string
  base_ft?: number
}

// The mission's weather (VMCT, `veafWeather.sitacMissionWeather`): what the ATIS would give at a point at sea level,
// rounded as an airfield's weather is. The visibility in metres, 10 000 meaning 10 km or more; the clouds' base in feet
// ABOVE SEA LEVEL (an airfield's is above the ground).
export interface CampaignMissionWeather {
  qnh_hpa?: number
  qnh_inhg?: number
  temperature_c?: number
  wind_from_true?: number
  wind_from_mag?: number
  wind_kt?: number
  wind_mps?: number
  calm?: boolean
  visibility_m?: number
  clouds?: CampaignZoneClouds
}

export interface CampaignConvoy {
  side?: string
  from: string
  to: string
  units?: number
  group?: string // the group its vehicles name in `units` (when VMCT writes it)
  informed?: boolean // the players' side knows of it: its own, or an enemy one reported (advanced pilot and above)
  route?: [number, number][] // its axis, when informed
}

export interface CampaignTerritoryCell {
  zone?: string
  owner?: string
  polygon: LatLon[]
}

export interface CampaignPlayer {
  coalition?: string
  unitType?: string
  playerName?: string
  latitude: number
  longitude: number
  altitude?: number
  pressure_altitude?: number // metres on 1013.25 hPa (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS 06)
  // VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 16: the slot's callsign (« Enfield11 ») and the mission time the pilot spawned
  // at, which keys his contact card
  callsign?: string
  spawnedAt?: number
}

export interface CampaignEjectedPilot {
  playerName?: string
  latitude: number
  longitude: number
  altitude?: number
  elevation?: number // the terrain under him, metres (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION)
  lostCredits?: number
}

export interface CampaignMission {
  title?: string
  isRunning?: boolean
  kind?: string
  zone?: string
  reward?: number
  description?: string // progress of an air superiority task, `kills/needed`
  // a task the game master posted (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): its number, who posted it, its text (a
  // `free` task's order), the place of a `free` task's target, and the mission time a `defend` task ends at
  id?: number
  by?: string
  text?: string
  target?: LatLon
  ends?: number
}

// The players' campaign menu (VMCT `veafCampaignEconomy.sitacShop`), advanced pilot and above: the shop's items with
// their price and the places they go, the zone upgrades, and the assault orders blue may give
export interface CampaignShopTarget {
  name: string
  title?: string
}

export interface CampaignShopItem {
  id: string
  title?: string
  price?: number
  targets?: CampaignShopTarget[]
}

export interface CampaignShop {
  items?: CampaignShopItem[]
  upgrades?: { id: string; title?: string; price?: number }[]
  upgrade_zones?: CampaignShopTarget[]
  assaults?: { price?: number; orders?: { from: string; to: string }[] }
}

// The answer of a website user's action in the mission (POST .../action): `ok`, else why not (`reason`) and the
// message the mission told the side
export interface CampaignActionResult {
  key: string
  id: string
  ok: boolean
  reason?: string | null
  message?: string | null
}

export interface CampaignSupport {
  name: string
  kind?: string
  side?: string
  latitude?: number
  longitude?: number
  altitude?: number
  frequency?: number
  tacan?: string
  alive?: boolean
  // planned route: Mission Editor waypoints; orbit: its Orbit task (VMCT FEAT-CAMPAIGN-SITAC-ROUTES)
  route?: CampaignPosition[]
  orbit?: { pattern?: string; altitude?: number; speed?: number; points?: CampaignPosition[] }
}

export interface CampaignPosition {
  latitude: number
  longitude: number
  altitude?: number
  speed?: number
}

export type CampaignBullseye = CampaignPosition

// `units` (advanced pilot and above) as VMCT writes them; every key may be absent
export interface CampaignUnit {
  side?: string
  kind?: string
  role?: string // the unit's family (VMCT `unitRole`): sam, aaa, heavy_armor, light_vehicle, infantry, other
  type?: string
  group?: string
  // an enemy unit below the game master's view: its group under a neutral name, the bot keeps the real one
  // (VMCT FEAT-SITAC-LIVE-FEEDBACK)
  group_id?: string
  lat: number
  lon: number
  mgrs?: string
  zone?: string
  detected?: boolean
  route?: LatLon[] // convoys
  name?: string // the DCS unit's name, when the view carries it (the live table)
  // an enemy AI aircraft (`kind = 'aircraft'`): metres above sea level; heading in degrees true and ground speed in
  // m/s, an aircraft's and a ground unit's (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER)
  altitude?: number
  pressure_altitude?: number // an aircraft's, metres on 1013.25 hPa (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS 06)
  heading?: number
  speed?: number
  threat?: number // an air defence unit's engagement range, metres
  elevation?: number // a ground unit's (and a wreck's) terrain elevation, metres (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION)
  // an enemy ground unit the reader's side detected (VMCT FEAT-SITAC-GROUND-CONTACTS); above `age` 0 it is lost from
  // sight, and the unit's place is the last one known
  contact?: CampaignGroundContact
  // the game master's view alone: the same by side, each with its last known place, the unit's own being the true one
  contacts?: Record<string, (CampaignGroundContact & Partial<Pick<CampaignUnit, 'lat' | 'lon' | 'mgrs' | 'elevation' | 'heading'>>) | null>
}

// Seconds since the side saw the unit (0: it sees it now), and before the contact leaves the map
export interface CampaignGroundContact {
  age?: number
  left?: number
}

// `losses` (advanced pilot and above, FEAT-CAMPAIGN-SITAC-LOSSES): a destroyed unit, where its wreck is; `at` the
// simulation time of the loss (seconds, as `updated`), `by` the player who destroyed it or `ai`, each when known
export interface CampaignLoss extends CampaignUnit {
  at?: number
  time?: number // the real time of the loss, seconds since 1970 (UTC), for the timeline; absent when DCS gave no clock
  by?: string
}

// VMCT FEAT-CAMPAIGN-SITAC-WEAPONS: a missile, a bomb or a rocket salvo (`count` its rockets).
// `shooter` the player's name, else the unit's; `side` the shooter's
export interface CampaignWeaponShot {
  type?: string // DCS's type, `AGM_88`
  name?: string // its display name, `AGM-88C HARM`
  category?: string // `missile`, `bomb` or `rocket`; `unknown` for the impact of a weapon DCS could not name (no type, no name)
  shooter?: string
  shooterType?: string
  side?: string
  count?: number
}

// One in flight, in the live feed: `id` the same through its flight; `heading` degrees true, `speed` m/s
export interface CampaignWeapon extends CampaignWeaponShot {
  id: number
  latitude: number
  longitude: number
  altitude?: number
  heading?: number
  speed?: number
}

// Where one ended in the running mission (`impacts` of the block): `at` and `firedAt` in simulation time (as
// `updated`), `time` the real time; `target` what it hit when DCS said so
export interface CampaignImpact extends CampaignWeaponShot {
  lat: number
  lon: number
  mgrs?: string
  altitude?: number
  elevation?: number
  at?: number
  time?: number
  firedAt?: number
  target?: { type?: string; side?: string; player?: string }
}

// A zone no source reaches comes as `{ zone, cut_off: true }`, with no source, kind or delay
export interface CampaignSupplyRoute {
  zone?: string
  source?: string
  kind?: string
  delay?: number // seconds
  cut_off?: boolean
}

// `how`: convoy, staged, helicopter or timer; `phase`: waiting_calm, waiting_delay, staged, on_road, in_the_air, landed
export interface CampaignSupplyDelivery {
  zone?: string
  source?: string
  how?: string
  phase?: string
  eta?: number // seconds
  cost?: number // resource points paid for the delivery
  route?: unknown // its path as [lat, lon] pairs (one point for a staged convoy)
}

export interface CampaignSideSupply {
  stock?: number
  per_hour?: number
  // the air stock and what the side's airbases make of it an hour (VMCT FEAT-CAMPAIGN-AIR-ECONOMY)
  air_stock?: number
  air_per_hour?: number
  factories?: { zone?: string; standing?: number; total?: number }[]
  routes?: CampaignSupplyRoute[]
  deliveries?: CampaignSupplyDelivery[]
}

export interface CampaignSideValues {
  credits?: number
  resources?: number
  air?: number
  priority_base?: string
}

export interface CampaignSitac {
  theatre?: string
  campaign?: string
  updated?: number
  // when the mission run started (real time, seconds since the epoch, VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 16): a new
  // value is a mission restart, which leaves the contact cards of the run before
  started?: number
  player_side?: string // the side the players fly, `blue` or `red` (blue when absent)
  // a server's live map (VMCT FEAT-SITAC-LIVE-ANY-MISSION): the real time alone, no zone, no front, no economy
  live_only?: boolean
  // the side of each airfield, from the live table (`mergeLive`)
  airfields?: LiveAirfield[]
  // each airfield's weather on a server's live map, from the live table (`mergeLive`, VMCT FEAT-SITAC-LIVE-WEATHER); a
  // campaign's is in its zones
  airfields_weather?: LiveAirfieldWeather[]
  zones?: CampaignZone[]
  weather?: CampaignMissionWeather // the mission's weather, the ATIS at sea level (VMCT): the weather panel's one source
  connections?: [string, string][]
  convoys?: CampaignConvoy[]
  front?: [LatLon, LatLon][]
  territory?: CampaignTerritoryCell[]
  // `resources` the ground stock, `air` the air stock (VMCT FEAT-CAMPAIGN-AIR-ECONOMY), `priority_base` the airbase
  // a side short of aircraft concentrates its defence on: the game master's view only
  sides?: Record<string, CampaignSideValues>
  units?: CampaignUnit[]
  losses?: CampaignLoss[]
  impacts?: CampaignImpact[] // the game master's view only (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS)
  // the weapons in flight: never in a save, only put here from the live feed (`mergeLive`)
  weapons?: CampaignWeapon[]
  supply?: Record<string, CampaignSideSupply>
  players?: CampaignPlayer[]
  playerStats?: Record<string, Record<string, number>>
  ejectedPilots?: CampaignEjectedPilot[]
  missions?: CampaignMission[]
  shop?: CampaignShop
  support?: CampaignSupport[]
  bullseye?: Record<string, CampaignBullseye>
}

export interface CampaignData {
  key: string
  server_name: string | null
  campaign: string | null
  theatre: string | null
  kind: string | null
  view: CampaignView
  realtime?: boolean // the user may switch real time on: the game master (`full`), the controller and the base pilots
  // VMCT FEAT-CAMPAIGN-SITAC-ACCESS: the campaign's DCS server has a password; the role the user acts for; why a
  // visitor acts on nothing (`register`: anonymous, `join`: a guest on a private campaign); the server's live radio
  private?: boolean
  action_role?: string | null
  join?: 'register' | 'join' | null
  radio?: boolean
  updated_at: string | null
  age_seconds: number | null
  stale: boolean
  server_status: string | null
  sitac: CampaignSitac
}

// The bot's live tables (`GET /dcsbot/campaigns/{key}/live`, the game master's whole, the controller's cut to his side
// and the detected enemy aircraft): empty lists and null ages while
// no lease runs, or for a table older than the lease
export interface CampaignLive {
  key: string
  // the side the bot cut the tables for: the one asked, or the players' when the server runs a campaign
  side?: 'blue' | 'red'
  lease_seconds_left: number
  // `fuel` (fraction of internal fuel) and `weapons` (count per weapon, guns left out): the players' side only
  players: (CampaignPlayer & {
    name?: string
    heading?: number
    speed?: number
    fuel?: number
    weapons?: { name: string; count: number; kind: string }[]
    // the pilot's SRS transponder (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 17): codes as strings (« 4201 »), null when off
    iff?: CampaignTransponder
  })[]
  players_age_seconds: number | null
  // the enemy AI aircraft in flight (same shape as a `units` entry of `kind = 'aircraft'`), served with the players
  aircraft?: (CampaignUnit & { name?: string })[]
  // the missiles, bombs and rocket salvos in flight, served with the players: all for the game master, else
  // those the reader's side fired
  weapons?: CampaignWeapon[]
  units: (CampaignUnit & { name?: string })[]
  units_age_seconds: number | null
  units_pass: number | null
  // counts the captures the mission pushed since the bot started: the page reads the SITAC again when it moves
  refresh: { seq: number; age_seconds: number | null; captures: { zone?: string; side?: string }[] }
  // when the mission run started, as the mission says, else when the bot saw it load (VMCT FEAT-SITAC-LIVE-ANY-MISSION)
  started?: number | null
  // whether the mission sent a feed since it loaded: a mission without VMCT's live feed never does
  received?: boolean
  // the side of each airfield (VMCT FEAT-SITAC-LIVE-FEEDBACK), the own side's only below the game master's view; null
  // until the mission sends them, and from one whose scripts do not
  airfields?: LiveAirfield[] | null
  // each side's bullseye, from a mission outside a campaign (VMCT FEAT-SITAC-LIVE-GAPS): both for the game master, else
  // the reader's side's; absent from a campaign's, whose save has them, and from scripts or a bot that do not send it
  bullseye?: Record<string, CampaignBullseye>
  // the mission's weather and each airfield's, from a mission outside a campaign (VMCT FEAT-SITAC-LIVE-WEATHER), every
  // airfield's whatever its side; null until the mission sends them, and from scripts or a bot that do not
  weather?: CampaignMissionWeather | null
  airfields_weather?: LiveAirfieldWeather[] | null
}

export interface LiveAirfieldWeather {
  id: number // DCS's airdrome id, the same as in the airfield files
  weather: CampaignZoneWeather
}

export interface LiveAirfield {
  id: number // DCS's airdrome id, the same as in the airfield files
  name?: string
  side: string
}

export interface CampaignTransponder {
  mode1?: string | null
  mode2?: string | null
  mode3?: string | null
  mode4?: boolean
  ident?: boolean
}

export interface DiscordRoleMapping {
  id: number
  discord_role_id: string
  label: string
  role: string
}

// The two Discord roles the site status follows (/admin/discord-roles/status)
export interface DiscordStatusRoles {
  cadet_role_id: string
  member_role_id: string
}

// What following the two roles would change
export interface DiscordStatusPreview {
  changes: { user_id: number; nickname: string; from_status: string; to_status: string }[]
  unlinked: { user_id: number; nickname: string; status: string }[] // no linked Discord: the status stays
  unread: number // accounts Discord did not answer for
}

// A role of the VEAF Discord server (GET /admin/discord-roles/guild), ＠everyone left out
export interface DiscordGuildRole {
  id: string
  name: string
  color: number // 0xRRGGBB, 0 = no colour
  position: number
  managed: boolean // handed out by Discord itself (a bot's role, « Server Booster »): named in the table, not offered
}

// DCS's answer for a point of the map (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION, the bot's `/campaign/point`): the terrain
// elevation in whole metres, DCS's MGRS and the latitude and longitude DCS gives back for it
export interface CampaignPoint {
  elevation: number
  mgrs?: string | null
  latitude: number
  longitude: number
  theatre?: string
}

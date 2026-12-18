import type { CampaignLive, CampaignSitac, CampaignWeapon, LatLon } from '@/types/campaign'

// The game master's real-time view: the bot's live tables (VEAF/DCSServerBot `campaign` plugin, `GET /live`) take
// the place of the saved `players` and `units` of the block. A table the bot does not serve as fresh (its age is
// null: no lease, or nothing arrived during it) leaves the saved one on the map.

/** Whether the bot served at least one table that arrived during the current lease. */
export function isLiveFresh(live: CampaignLive): boolean {
  return live.players_age_seconds !== null || live.units_age_seconds !== null
}

/** A copy of the block with the fresh live tables in place of the saved ones; the block itself when none. */
export function mergeLive(sitac: CampaignSitac, live: CampaignLive | null): CampaignSitac {
  if (!live || !isLiveFresh(live)) return sitac
  const out: CampaignSitac = { ...sitac }
  // a server's map has no save to say when its mission run started: the live table says it (the contact cards key on it)
  if (typeof sitac.started !== 'number' && typeof live.started === 'number') out.started = live.started
  if (Array.isArray(live.airfields)) out.airfields = live.airfields
  // a campaign's block has its own bullseyes (VMCT FEAT-SITAC-LIVE-GAPS)
  if (!sitac.bullseye && live.bullseye) out.bullseye = live.bullseye
  // the weather of a server's live map (VMCT FEAT-SITAC-LIVE-WEATHER); a campaign's is in its save
  if (sitac.live_only) {
    if (live.weather) out.weather = live.weather
    if (Array.isArray(live.airfields_weather)) out.airfields_weather = live.airfields_weather
  }
  if (live.players_age_seconds !== null) out.players = live.players
  // the weapons in flight travel with the players (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS); a bot that does not send them
  // leaves none
  if (live.players_age_seconds !== null && Array.isArray(live.weapons)) out.weapons = live.weapons
  // the units of the sitac are the ground ones and the enemy aircraft: each part comes from its own live table (the
  // aircraft travel with the players); the part whose table is not fresh keeps its saved entries. A bot that does
  // not serve `aircraft` yet leaves the saved ones.
  const liveGround = live.units_age_seconds !== null
  const liveAircraft = live.players_age_seconds !== null && Array.isArray(live.aircraft)
  if (liveGround || liveAircraft) {
    const saved = Array.isArray(sitac.units) ? sitac.units : []
    const isAircraft = (u: { kind?: string }) => u?.kind === 'aircraft'
    out.units = [
      ...(liveGround ? live.units : saved.filter((u) => !isAircraft(u))),
      ...(liveAircraft ? live.aircraft! : saved.filter(isAircraft)),
    ]
  }
  return out
}

/** The positions a weapon's trail keeps: a few seconds of flight at one read a second. */
export const TRAIL_POINTS = 6

/**
 * The trails of the weapons in flight after one more live read: each weapon's last positions, oldest first, the new one
 * added when it moved; a weapon no longer in the list is forgotten. The map keeps the result for the next read.
 */
export function followTrails(previous: Map<number, LatLon[]>, weapons: CampaignWeapon[]): Map<number, LatLon[]> {
  const next = new Map<number, LatLon[]>()
  for (const w of weapons) {
    if (typeof w?.latitude !== 'number' || typeof w?.longitude !== 'number') continue
    const trail = [...(previous.get(w.id) ?? [])]
    const last = trail.at(-1)
    if (!last || last[0] !== w.latitude || last[1] !== w.longitude) trail.push([w.latitude, w.longitude])
    next.set(w.id, trail.slice(-TRAIL_POINTS))
  }
  return next
}

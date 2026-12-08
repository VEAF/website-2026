import type { CampaignLive, CampaignSitac } from '@/types/campaign'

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
  if (live.players_age_seconds !== null) out.players = live.players
  if (live.units_age_seconds !== null) out.units = live.units
  return out
}

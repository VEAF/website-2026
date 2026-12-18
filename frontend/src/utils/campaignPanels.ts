// The side panels of the full-screen campaign page: which ones a view offers, and the data they list.
// A panel the view's data cannot fill is not offered at all (no empty shell for a visitor).
import type { CampaignSitac, CampaignView } from '@/types/campaign'

// `weather`: the mission's weather of the campaign's server, for every view (the weather is no secret)
// `scope`: the radar's track list, filters and BRAA lines, while real time and the radar are on
// `campaign`: the players' campaign menu (`shop`), advanced pilot and above (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER)
export const PANELS = ['objectives', 'missions', 'campaign', 'pilots', 'ejected', 'supply', 'notes', 'markpoints', 'weather', 'tables', 'scope'] as const
export type PanelId = (typeof PANELS)[number]
// the panels of a server's live map: the pilots in flight, the side's tactical notes (VMCT FEAT-SITAC-LIVE-FEEDBACK),
// the user's markpoints, the mission's weather (VMCT FEAT-SITAC-LIVE-WEATHER) and the radar
const LIVE_ONLY_PANELS: PanelId[] = ['pilots', 'notes', 'markpoints', 'weather', 'scope']

export const PANEL_ICONS: Record<PanelId, string> = {
  objectives: 'fa-flag',
  missions: 'fa-bullseye',
  campaign: 'fa-store',
  pilots: 'fa-trophy',
  ejected: 'fa-parachute-box',
  supply: 'fa-truck-ramp-box',
  notes: 'fa-note-sticky',
  markpoints: 'fa-location-pin',
  weather: 'fa-cloud-sun',
  tables: 'fa-table',
  scope: 'fa-satellite-dish',
}

/**
 * The panels offered for the `view` the server granted. The supply panel needs the `supply` block, which the
 * backend sends to advanced pilots and game masters only: a visitor never gets it, whatever the profile. The radar's
 * panel comes with the radar (`scopeOn`).
 */
export function panelsFor(
  view: CampaignView | string | null | undefined,
  sitac: CampaignSitac | null,
  scopeOn = false,
): PanelId[] {
  // an empty block (an advanced pilot who unticked his own supply) has nothing to fill the panel with
  const supply = sitac?.supply
  const hasSupply =
    view !== 'public' && !!supply && typeof supply === 'object' && !Array.isArray(supply) && Object.keys(supply).length > 0
  // the campaign menu needs its `shop`, which the backend drops from the public view
  const shop = sitac?.shop
  const hasShop = view !== 'public' && !!shop && typeof shop === 'object' && !Array.isArray(shop)
  // a server's live map (VMCT FEAT-SITAC-LIVE-ANY-MISSION) has no zone, mission nor supply to show; its weather comes
  // with real time, which a visitor does not get
  if (sitac?.live_only)
    return PANELS.filter(
      (p) => LIVE_ONLY_PANELS.includes(p) && (p !== 'scope' || scopeOn) && ((p !== 'notes' && p !== 'weather') || view !== 'public'),
    )
  return PANELS.filter((p) => p !== 'notes' && (p !== 'supply' || hasSupply) && (p !== 'campaign' || hasShop) && (p !== 'scope' || scopeOn))
}

// The kill columns of `playerStats`, in the order the old SITAC showed them; any other numeric key the bot
// adds goes after them, as written
export const STAT_COLUMNS = ['Air', 'Helo', 'SAM', 'Ground Units', 'Infantry', 'Ship', 'Structure', 'Warehouse delivery'] as const

export interface RankedPlayer {
  rank: number
  name: string
  points: number
  deaths: number
  kills: number
  stats: Record<string, number>
}

/**
 * Players of `playerStats` ranked by points, as VMCT ranks them (equal points share a rank); within a rank, by
 * kills then by name.
 */
export function rankPlayers(stats: CampaignSitac['playerStats']): RankedPlayer[] {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) return []
  const rows = Object.entries(stats)
    .filter(([, s]) => s && typeof s === 'object')
    .map(([name, s]) => {
      const numbers: Record<string, number> = {}
      for (const [k, v] of Object.entries(s)) if (typeof v === 'number' && Number.isFinite(v)) numbers[k] = v
      const kills = Object.entries(numbers)
        .filter(([k]) => k !== 'Points' && k !== 'Deaths')
        .reduce((sum, [, v]) => sum + v, 0)
      return { rank: 0, name, points: numbers.Points ?? 0, deaths: numbers.Deaths ?? 0, kills, stats: numbers }
    })
    .sort((a, b) => b.points - a.points || b.kills - a.kills || a.name.localeCompare(b.name))
  rows.forEach((row, i) => {
    const previous = rows[i - 1]
    row.rank = previous && previous.points === row.points ? previous.rank : i + 1
  })
  return rows
}

/** The kill columns present in `stats`: the known ones first, in their order, then the others by name. */
export function statColumns(rows: RankedPlayer[]): string[] {
  const present = new Set(rows.flatMap((r) => Object.keys(r.stats)))
  present.delete('Points')
  present.delete('Deaths')
  const known = STAT_COLUMNS.filter((c) => present.has(c))
  const others = [...present].filter((c) => !(STAT_COLUMNS as readonly string[]).includes(c)).sort()
  return [...known, ...others]
}

// The success board of the old SITAC, for the figures VMCT writes (`EARNINGS_STATS`): its other categories
// (CAS, CAP, recon, runway, flight time...) are Foothold's and never in a VMCT campaign's `playerStats`
export const AWARDS: { key: string; stat: string; icon: string }[] = [
  { key: 'points', stat: 'Points', icon: 'fa-star' },
  { key: 'air', stat: 'Air', icon: 'fa-jet-fighter' },
  { key: 'helo', stat: 'Helo', icon: 'fa-helicopter' },
  { key: 'SAM', stat: 'SAM', icon: 'fa-explosion' },
  { key: 'ground', stat: 'Ground Units', icon: 'fa-crosshairs' },
  { key: 'infantry', stat: 'Infantry', icon: 'fa-person-rifle' },
  { key: 'structure', stat: 'Structure', icon: 'fa-building' },
  { key: 'warehouse', stat: 'Warehouse delivery', icon: 'fa-warehouse' },
]

export interface Award {
  key: string
  icon: string
  player: string
  value: number
}

/**
 * The best pilot of each category (the first in ranking order on a tie), a category nobody scored in left out;
 * then the survivor: the fewest deaths among the pilots who scored a point, as the old SITAC.
 */
export function awards(ranked: RankedPlayer[]): Award[] {
  const board: Award[] = []
  for (const { key, stat, icon } of AWARDS) {
    const value = (r: RankedPlayer) => (stat === 'Points' ? r.points : (r.stats[stat] ?? 0))
    const best = ranked.reduce<RankedPlayer | null>((top, r) => (!top || value(r) > value(top) ? r : top), null)
    if (best && value(best) > 0) board.push({ key, icon, player: best.name, value: value(best) })
  }
  const active = ranked.filter((r) => r.points >= 1)
  const survivor = active.reduce<RankedPlayer | null>((top, r) => (!top || r.deaths < top.deaths ? r : top), null)
  if (survivor) board.push({ key: 'deaths', icon: 'fa-heart', player: survivor.name, value: survivor.deaths })
  return board
}

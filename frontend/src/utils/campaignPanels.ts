// The side panels of the full-screen campaign page: which ones a view offers, and the data they list.
// A panel the view's data cannot fill is not offered at all (no empty shell for a visitor).
import type { CampaignSitac, CampaignView } from '@/types/campaign'

export const PANELS = ['objectives', 'missions', 'pilots', 'ejected', 'supply', 'tables'] as const
export type PanelId = (typeof PANELS)[number]

export const PANEL_ICONS: Record<PanelId, string> = {
  objectives: 'fa-flag',
  missions: 'fa-bullseye',
  pilots: 'fa-trophy',
  ejected: 'fa-parachute-box',
  supply: 'fa-truck-ramp-box',
  tables: 'fa-table',
}

/**
 * The panels offered for the `view` the server granted. The supply panel needs the `supply` block, which the
 * backend sends to advanced pilots and game masters only: a visitor never gets it, whatever the profile.
 */
export function panelsFor(view: CampaignView | string | null | undefined, sitac: CampaignSitac | null): PanelId[] {
  const hasSupply = view !== 'public' && !!sitac?.supply && !Array.isArray(sitac.supply)
  return PANELS.filter((p) => p !== 'supply' || hasSupply)
}

// The kill columns of `playerStats`, in the order the old SITAC showed them; any other numeric key the bot
// adds goes after them, as written
export const STAT_COLUMNS = ['Air', 'Helo', 'SAM', 'Ground Units', 'Infantry', 'Ship', 'Structure'] as const

export interface RankedPlayer {
  rank: number
  name: string
  points: number
  deaths: number
  kills: number
  stats: Record<string, number>
}

/** Players of `playerStats` ranked by points (then by kills, then by name); ranks are shared on a tie. */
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
    row.rank = previous && previous.points === row.points && previous.kills === row.kills ? previous.rank : i + 1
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

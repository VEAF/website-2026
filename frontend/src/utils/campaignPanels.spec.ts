import { describe, expect, it } from 'vitest'
import { awards, panelsFor, rankPlayers, statColumns } from '@/utils/campaignPanels'
import type { CampaignSitac } from '@/types/campaign'
import realFull from './fixtures/northern-syria-full.json'

const stats = (realFull.sitac as unknown as CampaignSitac).playerStats

describe('rankPlayers', () => {
  it('ranks the fixture by points, the top three as the live campaign', () => {
    const ranked = rankPlayers(stats)
    expect(ranked.slice(0, 3).map((r) => [r.rank, r.name, r.points])).toEqual([
      [1, 'RexAttaque', 1915],
      [2, 'Paluche', 700],
      [3, 'griffin', 630],
    ])
    expect(ranked).toHaveLength(Object.keys(stats!).length)
  })

  it('shares a rank between equal points, as VMCT ranks its pilots, and orders them by kills', () => {
    const ranked = rankPlayers({
      A: { Points: 100, Air: 1 },
      B: { Points: 100, Air: 3 },
      C: { Points: 50 },
    })
    expect(ranked.map((r) => [r.rank, r.name])).toEqual([
      [1, 'B'],
      [1, 'A'],
      [3, 'C'],
    ])
  })

  it('counts kills without points and deaths, and reads a missing figure as zero', () => {
    const [row] = rankPlayers({ X: { Points: 10, Deaths: 2, Air: 1, SAM: 2 } })
    expect(row).toMatchObject({ points: 10, deaths: 2, kills: 3 })
    expect(rankPlayers({ Y: {} })[0]).toMatchObject({ points: 0, deaths: 0, kills: 0 })
  })

  it('reads an absent or malformed block as no ranking', () => {
    expect(rankPlayers(undefined)).toEqual([])
    expect(rankPlayers([] as unknown as CampaignSitac['playerStats'])).toEqual([])
  })
})

describe('statColumns', () => {
  it('lists the kill columns present, in the old SITAC order, any unknown one after', () => {
    const rows = rankPlayers({ A: { Points: 1, SAM: 1, Air: 1, Zzz: 2, Deaths: 1 } })
    expect(statColumns(rows)).toEqual(['Air', 'SAM', 'Zzz'])
  })
})

describe('awards (the success board)', () => {
  it('gives each category to its best pilot, from what playerStats carries', () => {
    const board = awards(rankPlayers(stats))
    const byKey = Object.fromEntries(board.map((a) => [a.key, [a.player, a.value]]))
    expect(byKey.points).toEqual(['RexAttaque', 1915])
    expect(byKey.SAM).toEqual(['RexAttaque', 46])
  })

  it('leaves out a category nobody scored in', () => {
    const board = awards(rankPlayers({ A: { Points: 10, Air: 0 } }))
    expect(board.map((a) => a.key)).toEqual(['points', 'deaths'])
  })

  it('gives the survivor award to the fewest deaths among pilots who scored', () => {
    const board = awards(rankPlayers({ A: { Points: 10, Deaths: 3 }, B: { Points: 5, Deaths: 1 }, C: { Deaths: 0 } }))
    expect(board.find((a) => a.key === 'deaths')).toMatchObject({ player: 'B', value: 1 })
  })

  it('has nothing without scores', () => {
    expect(awards([])).toEqual([])
  })
})

describe('panelsFor', () => {
  const supply = { supply: { blue: { stock: 1 } } } as CampaignSitac

  it("gives a server's live map the pilots, the tactical notes, the markpoints, the weather and the radar alone", () => {
    const live = { live_only: true, zones: [] } as CampaignSitac
    expect(panelsFor('full', live)).toEqual(['pilots', 'notes', 'markpoints', 'weather'])
    expect(panelsFor('advanced', live, true)).toEqual(['pilots', 'notes', 'markpoints', 'weather', 'scope'])
    // a visitor has no real time, so no weather (VMCT FEAT-SITAC-LIVE-WEATHER)
    expect(panelsFor('public', live)).toEqual(['pilots', 'markpoints'])
  })

  it('never gives a visitor the supply panel', () => {
    expect(panelsFor('public', supply)).not.toContain('supply')
  })

  it('gives the supply panel to an advanced pilot or a game master who received it', () => {
    expect(panelsFor('advanced', supply)).toContain('supply')
    expect(panelsFor('full', supply)).toContain('supply')
    expect(panelsFor('full', {} as CampaignSitac)).not.toContain('supply')
  })

  it('offers no supply panel for an empty block (an advanced pilot who unticked his own supply)', () => {
    expect(panelsFor('advanced', { supply: {} } as CampaignSitac)).not.toContain('supply')
  })

  it('always gives the panels every view can fill', () => {
    expect(panelsFor('public', {})).toEqual(['objectives', 'missions', 'pilots', 'ejected', 'markpoints', 'weather', 'tables'])
  })

  it('offers the campaign menu to an advanced pilot or a game master whose block carries the shop, never to a visitor', () => {
    const shop = { shop: { items: [] } } as CampaignSitac
    expect(panelsFor('advanced', shop)).toContain('campaign')
    expect(panelsFor('full', shop)).toContain('campaign')
    expect(panelsFor('public', shop)).not.toContain('campaign')
    expect(panelsFor('full', {})).not.toContain('campaign')
  })

  it('offers the radar panel only while the radar is on', () => {
    expect(panelsFor('advanced', {})).not.toContain('scope')
    expect(panelsFor('advanced', {}, true)).toContain('scope')
  })
})

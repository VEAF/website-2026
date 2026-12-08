import { describe, expect, it } from 'vitest'
import { isLiveFresh, mergeLive } from '@/utils/campaignLive'
import type { CampaignLive, CampaignSitac } from '@/types/campaign'

const SITAC: CampaignSitac = {
  theatre: 'Syria',
  campaign: 'Test',
  zones: [],
  players: [{ playerName: 'Saved', coalition: 'blue', latitude: 36, longitude: 37 }],
  units: [{ side: 'red', kind: 'garrison', lat: 36, lon: 37 }],
} as CampaignSitac

function live(over: Partial<CampaignLive> = {}): CampaignLive {
  return {
    key: 'k',
    lease_seconds_left: 50,
    players: [{ name: 'Viper 1-1', playerName: 'Live', coalition: 'blue', latitude: 36.5, longitude: 37.5 }],
    players_age_seconds: 0.3,
    units: [{ name: 'u1', side: 'red', kind: 'garrison', lat: 36.1, lon: 37.1 }],
    units_age_seconds: 1.5,
    units_pass: 4,
    refresh: { seq: 0, age_seconds: null, captures: [] },
    ...over,
  }
}

describe('mergeLive', () => {
  it('replaces the saved players and units with the live ones', () => {
    const out = mergeLive(SITAC, live())
    expect(out.players?.map((p) => p.playerName)).toEqual(['Live'])
    expect(out.units?.map((u) => u.lat)).toEqual([36.1])
    expect(out.zones).toBe(SITAC.zones)
  })

  it('keeps the saved table the live feed has nothing fresh for', () => {
    const out = mergeLive(SITAC, live({ units: [], units_age_seconds: null }))
    expect(out.players?.map((p) => p.playerName)).toEqual(['Live'])
    expect(out.units).toBe(SITAC.units)
    expect(mergeLive(SITAC, live({ players: [], players_age_seconds: null })).players).toBe(SITAC.players)
  })

  it('shows nobody in flight when the fresh live table is empty', () => {
    expect(mergeLive(SITAC, live({ players: [] })).players).toEqual([])
  })

  it('does not change the block it was given', () => {
    mergeLive(SITAC, live())
    expect(SITAC.players?.[0].playerName).toBe('Saved')
  })

  it('returns the block itself without live data', () => {
    expect(mergeLive(SITAC, null)).toBe(SITAC)
  })
})

describe('isLiveFresh', () => {
  it('is fresh when either table is', () => {
    expect(isLiveFresh(live())).toBe(true)
    expect(isLiveFresh(live({ players_age_seconds: null }))).toBe(true)
    expect(isLiveFresh(live({ players_age_seconds: null, units_age_seconds: null }))).toBe(false)
  })
})

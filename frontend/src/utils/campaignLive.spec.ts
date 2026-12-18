import { describe, expect, it } from 'vitest'
import { followTrails, isLiveFresh, mergeLive, TRAIL_POINTS } from '@/utils/campaignLive'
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
  it("takes the run's start from the live table when the block has none (a server's live map)", () => {
    expect(mergeLive(SITAC, live({ started: 1765000000 })).started).toBe(1765000000)
    expect(mergeLive({ ...SITAC, started: 1 }, live({ started: 1765000000 })).started).toBe(1)
    expect(mergeLive(SITAC, live({ started: null })).started).toBeUndefined()
  })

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

  describe('the weather (VMCT FEAT-SITAC-LIVE-WEATHER)', () => {
    const WEATHER = { qnh_hpa: 1013, qnh_inhg: 29.92, clouds: { coverage: 'BKN', base_ft: 7500 } }
    const FIELDS = [{ id: 22, weather: { qnh_hpa: 1013, runway: '31' } }]
    const SERVER = { ...SITAC, live_only: true } as CampaignSitac

    it("puts the live weather in a server's live map", () => {
      const out = mergeLive(SERVER, live({ weather: WEATHER, airfields_weather: FIELDS }))
      expect(out.weather).toEqual(WEATHER)
      expect(out.airfields_weather).toEqual(FIELDS)
    })

    it("leaves a server's live map without weather while the mission sent none", () => {
      const out = mergeLive(SERVER, live({ weather: null, airfields_weather: null }))
      expect(out.weather).toBeUndefined()
      expect(out.airfields_weather).toBeUndefined()
      expect(mergeLive(SERVER, live()).weather).toBeUndefined()
    })

    it("leaves a campaign's weather as its save gives it", () => {
      const saved = { ...SITAC, weather: { qnh_hpa: 1020 } } as CampaignSitac
      const out = mergeLive(saved, live({ weather: WEATHER, airfields_weather: FIELDS }))
      expect(out.weather).toEqual({ qnh_hpa: 1020 })
      expect(out.airfields_weather).toBeUndefined()
    })
  })

  it('returns the block itself without live data', () => {
    expect(mergeLive(SITAC, null)).toBe(SITAC)
  })
})

describe('mergeLive, enemy aircraft', () => {
  const plane = (name: string) => ({ name, side: 'red', kind: 'aircraft', type: 'MiG-29A', lat: 36, lon: 37 })
  const ground = { side: 'red', kind: 'garrison', type: 'T-72B', lat: 36, lon: 37 }

  it('puts the live aircraft with the live ground units', () => {
    const out = mergeLive(SITAC, live({ aircraft: [plane('CAP-1')], units: [ground as never] }))
    expect(out.units?.map((u) => u.kind)).toEqual(['garrison', 'aircraft'])
  })

  it('keeps the saved aircraft when the players table is not fresh, and the saved ground units when theirs is not', () => {
    const saved = { ...SITAC, units: [ground, plane('Saved')] }
    const a = mergeLive(saved, live({ aircraft: [plane('Live')], units: [], units_age_seconds: null }))
    expect(a.units?.map((u) => (u as { name?: string }).name ?? u.kind)).toEqual(['garrison', 'Live'])
    const b = mergeLive(saved, live({ players_age_seconds: null, aircraft: [plane('Live')], units: [] }))
    expect(b.units?.map((u) => u.kind)).toEqual(['aircraft'])
    expect((b.units?.[0] as { name?: string }).name).toBe('Saved')
  })

  it('leaves the saved aircraft when the bot serves no aircraft table', () => {
    const saved = { ...SITAC, units: [ground, plane('Saved')] }
    expect(mergeLive(saved, live({ units: [], units_age_seconds: null })).units).toBe(saved.units)
  })
})

describe('isLiveFresh', () => {
  it('is fresh when either table is', () => {
    expect(isLiveFresh(live())).toBe(true)
    expect(isLiveFresh(live({ players_age_seconds: null }))).toBe(true)
    expect(isLiveFresh(live({ players_age_seconds: null, units_age_seconds: null }))).toBe(false)
  })
})


// VMCT FEAT-CAMPAIGN-SITAC-WEAPONS: the missiles, bombs and rocket salvos in flight, as the reader's view gives them
describe('the weapons in flight', () => {
  const weapon = (id: number, latitude = 36.5) => ({
    id, type: 'AGM_88', name: 'AGM-88C HARM', category: 'missile', side: 'blue', latitude, longitude: 37,
  })
  const live = (weapons: unknown, playersAge: number | null = 0.4) =>
    ({
      key: 'k', lease_seconds_left: 50, players: [], players_age_seconds: playersAge, units: [],
      units_age_seconds: null, units_pass: null, refresh: { seq: 0, age_seconds: null, captures: [] }, weapons,
    }) as unknown as CampaignLive

  it('go on the block with the fresh players', () => {
    expect(mergeLive(SITAC, live([weapon(1)])).weapons).toEqual([weapon(1)])
  })

  it('are none without a fresh table, or from a bot that does not send them', () => {
    expect(mergeLive(SITAC, live([weapon(1)], null)).weapons).toBeUndefined()
    expect(mergeLive(SITAC, live(undefined)).weapons).toBeUndefined()
    expect(mergeLive(SITAC, null).weapons).toBeUndefined()
  })

  it('leave a trail of their last positions, forgotten once gone', () => {
    let trails = followTrails(new Map(), [weapon(1, 36.5), weapon(2, 36.0)])
    trails = followTrails(trails, [weapon(1, 36.6), weapon(2, 36.0)]) // the second one has not moved
    expect(trails.get(1)).toEqual([[36.5, 37], [36.6, 37]])
    expect(trails.get(2)).toEqual([[36.0, 37]])
    trails = followTrails(trails, [weapon(2, 36.1)])
    expect(trails.has(1)).toBe(false)
  })

  it('keep a short trail', () => {
    let trails = new Map<number, [number, number][]>()
    for (let i = 0; i < TRAIL_POINTS + 4; i++) trails = followTrails(trails, [weapon(1, 36 + i / 10)])
    expect(trails.get(1)).toHaveLength(TRAIL_POINTS)
    expect(trails.get(1)!.at(-1)).toEqual([36 + (TRAIL_POINTS + 3) / 10, 37])
  })
})

// VMCT FEAT-SITAC-LIVE-GAPS: a mission outside a campaign says where each side's bullseye is
describe("a server's bullseye", () => {
  const bullseye = { blue: { latitude: 36.5, longitude: 37 } }

  it('goes on the block that has none', () => {
    expect(mergeLive(SITAC, live({ bullseye })).bullseye).toEqual(bullseye)
  })

  it("leaves a campaign's alone", () => {
    const saved = { blue: { latitude: 1, longitude: 2 }, red: { latitude: 3, longitude: 4 } }
    expect(mergeLive({ ...SITAC, bullseye: saved }, live({ bullseye })).bullseye).toBe(saved)
  })

  it('is none without a fresh table, or from a mission that does not send it', () => {
    expect(mergeLive(SITAC, live({ bullseye, players_age_seconds: null, units_age_seconds: null })).bullseye).toBeUndefined()
    expect('bullseye' in mergeLive(SITAC, live())).toBe(false)
  })
})

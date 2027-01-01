import { describe, expect, it } from 'vitest'
import {
  DELIVERY_ICONS,
  SIDE_COLORS,
  UNIT_ROLES,
  unitGlyph,
  buildMapModel,
  lostContact,
  etaIsEstimate,
  formatDuration,
  formatHeight,
  freshnessState,
  isCutOff,
  serverMapLink,
  serverLiveKey,
  isServerLiveKey,
  hasLiveMap,
  olympusBasemap,
  playerSide,
  PROFILES,
  allowedProfiles,
  applyProfile,
  defaultProfile,
  profileCapabilities,
  lossAge,
  lossAgeOf,
  withinLossWindow,
  lossGlyph,
  freshnessLevel,
  labelLevel,
  missionAuthor,
  missionsOnMap,
  zoneIntelLines,
} from '@/utils/campaign'
import type { CampaignSitac, CampaignUnit } from '@/types/campaign'
import type { Capability } from '@/utils/campaign'
import realPublic from './fixtures/northern-syria-public.json'
import realFull from './fixtures/northern-syria-full.json'

// What the bot sends in the `public` view: no players, support, convoys, sides or missions at all
const PUBLIC_SITAC: CampaignSitac = {
  theatre: 'Syria',
  campaign: 'Bouclier de l\'Oronte',
  zones: [
    { name: 'Minakh', kind: 'airfield', lat: 36.5, lon: 36.9, owner: 'blue', waypoint: 2, awake: false },
    { name: 'Kafr Naya', kind: 'factory', lat: 36.3, lon: 36.8, owner: 'red' },
  ],
  connections: [['Minakh', 'Kafr Naya']],
  front: [[[36.4, 36.7], [36.4, 37.1]]],
  territory: [{ zone: 'Minakh', owner: 'blue', polygon: [[36.6, 36.7], [36.6, 37.1], [36.4, 37.1]] }],
  bullseye: { blue: { latitude: 36.0, longitude: 36.0 } },
}

describe('lostContact (VEAF/website-2026#362)', () => {
  it('fades by steps with the share of its time a lost contact has left', () => {
    const opacity = (age: number, left: number) => lostContact({ age, left })?.opacity
    expect([opacity(10, 590), opacity(149, 451), opacity(150, 450), opacity(300, 300), opacity(450, 150), opacity(600, 0)]).toEqual([
      0.7, 0.7, 0.6, 0.5, 0.4, 0.4,
    ])
    // an active zone's contact lasts an hour
    expect(opacity(600, 3000)).toBe(0.7)
  })

  it('leaves alone a target seen now, and one the mission says nothing of', () => {
    for (const contact of [{ age: 0, left: 600 }, undefined, null, 'x', {}, { left: 5 }]) expect(lostContact(contact)).toBeUndefined()
    expect(lostContact({ age: 30 })).toEqual({ age: 30, opacity: 0.7 })
  })
})

describe('buildMapModel', () => {
  it('draws a public payload without any member-only key', () => {
    const model = buildMapModel(PUBLIC_SITAC)

    expect(model.zones).toHaveLength(2)
    expect(model.connections).toHaveLength(1)
    expect(model.front).toHaveLength(1)
    expect(model.territory[0].color).toBe('#3b82f6')
    expect(model.bullseyes).toEqual([{ side: 'blue', pos: [36.0, 36.0] }])
    expect(model.players).toEqual([])
    expect(model.support).toEqual([])
    expect(model.convoys).toEqual([])
    expect(model.ejected).toEqual([])
    expect(model.center).not.toBeNull()
  })

  it('survives an empty block, a missing block and Lua empty tables sent as objects', () => {
    expect(buildMapModel({}).zones).toEqual([])
    expect(buildMapModel(undefined).center).toBeNull()
    const odd = { zones: {}, front: {}, players: {}, support: {}, bullseye: [] } as unknown as CampaignSitac
    expect(buildMapModel(odd).zones).toEqual([])
  })

  it('skips malformed entries and unknown zone names', () => {
    const model = buildMapModel({
      zones: [{ name: 'A', lat: 1, lon: 2 }, { name: 'B', lat: 'x' as unknown as number, lon: 2 }],
      connections: [['A', 'B'], ['A', 'Nowhere']],
      front: [[[1, 2]]] as unknown as CampaignSitac['front'],
      territory: [{ owner: 'blue', polygon: [[1, 2], [3, 4]] }],
    })

    expect(model.zones.map((z) => z.name)).toEqual(['A'])
    expect(model.connections).toEqual([])
    expect(model.front).toEqual([])
    expect(model.territory).toEqual([])
  })

  it('reads the full view: players, convoys, support tracks; a destroyed tanker is not drawn', () => {
    const model = buildMapModel({
      ...PUBLIC_SITAC,
      players: [{ playerName: 'Zip', coalition: 'blue', unitType: 'A-10C_2', latitude: 36.5, longitude: 36.9 }],
      convoys: [{ side: 'red', from: 'Kafr Naya', to: 'Minakh', units: 3 }],
      support: [
        { name: 'Arco', kind: 'tanker_boom', side: 'blue', latitude: 36.2, longitude: 36.6, alive: true,
          route: [{ latitude: 36.2, longitude: 36.0, altitude: 7000, speed: 150 }, { latitude: 36.2, longitude: 36.6 }],
          orbit: { pattern: 'Race-Track', points: [{ latitude: 36.2, longitude: 36.6 }, { latitude: 36.3, longitude: 36.7 }] } },
        { name: 'Texaco', alive: false },
      ],
    })

    expect(model.players[0]).toMatchObject({ name: 'Zip', color: '#3b82f6' })
    expect(model.convoys[0]).toMatchObject({ units: 3, side: 'red' })
    expect(model.support.map((s) => s.name)).toEqual(['Arco'])
    expect(model.support[0].route).toHaveLength(2)
    expect(model.support[0].orbit).toEqual([[36.2, 36.6], [36.3, 36.7]])
    expect(model.support[0].orbitPattern).toBe('Race-Track')
  })
})

describe('freshnessState', () => {
  it('is quiet for a fresh save on a running server', () => {
    expect(freshnessState({ stale: false, server_status: 'Running' })).toBeNull()
  })
  it('says the server is stopped, whatever the staleness', () => {
    expect(freshnessState({ stale: true, server_status: 'Shutdown' })).toBe('stopped')
  })
  it('flags stale data on a running server as frozen', () => {
    expect(freshnessState({ stale: true, server_status: 'Running' })).toBe('stale')
  })
  it('says a paused server is paused (time stands still, nothing is saved: nothing is broken)', () => {
    expect(freshnessState({ stale: true, server_status: 'Paused' })).toBe('paused')
  })
  it('stays quiet for a paused server whose save is still fresh', () => {
    expect(freshnessState({ stale: false, server_status: 'Paused' })).toBeNull()
  })
})

// The bot's real answers (production, 2026-12-05, "Northern Syria", before VMCT #1404: no bullseye, no route/orbit)
describe('real bot answers', () => {
  it('draws the public answer: every zone, link, border and cell, nothing member-only', () => {
    const sitac = realPublic.sitac as unknown as CampaignSitac
    const model = buildMapModel(sitac)

    expect(model.zones).toHaveLength(sitac.zones!.length)
    expect(model.connections).toHaveLength(sitac.connections!.length)
    expect(model.front).toHaveLength(sitac.front!.length)
    expect(model.territory).toHaveLength(sitac.territory!.length)
    expect(model.players).toEqual([])
    expect(model.support).toEqual([])
    expect(model.convoys).toEqual([])
    expect(model.bullseyes).toEqual([])
    expect(freshnessState(realPublic as { stale: boolean; server_status: string })).toBeNull()
  })

  it('draws the full answer: convoy, the three support aircraft, none dropped', () => {
    const sitac = realFull.sitac as unknown as CampaignSitac
    const model = buildMapModel(sitac)

    expect(model.zones).toHaveLength(sitac.zones!.length)
    expect(model.connections).toHaveLength(sitac.connections!.length)
    expect(model.convoys).toHaveLength(1)
    expect(model.support.map((s) => s.name)).toEqual(['AWACS Magic', 'Tanker Texaco', 'Tanker Arco'])
    expect(model.support.every((s) => s.pos !== null)).toBe(true)
    expect(model.support.every((s) => s.route.length === 0 && s.orbit.length === 0)).toBe(true)
  })
})

describe('units and supply (advanced pilot and above)', () => {
  const sitac: CampaignSitac = {
    zones: [{ name: 'Minakh', kind: 'airfield', lat: 36.5, lon: 36.9, mgrs: '37S BA 1234 5678' }],
    units: [
      {
        side: 'blue',
        kind: 'convoy',
        type: 'M-939',
        role: 'light_vehicle',
        group: 'Convoi 1',
        lat: 36.1,
        lon: 36.2,
        mgrs: '37S BA 0001 0002',
        zone: 'Minakh',
        detected: true,
        route: [[36.1, 36.2], [36.2, 36.3], ['x', 1] as unknown as [number, number]],
      },
      { side: 'red', kind: 'sam', type: 'SA-6', group: 'G2', lat: 36.3, lon: 36.4, mgrs: '', detected: false },
      { side: 'red', kind: 'sam', type: 'no position' } as never,
    ],
    supply: {
      red: { stock: 5, routes: [], deliveries: [] },
      blue: {
        stock: 120.4,
        per_hour: 3,
        factories: [{ zone: 'Kafr Naya', standing: 2, total: 3 }],
        routes: [
          { zone: 'Minakh', source: 'Incirlik', kind: 'factory', delay: 900 },
          { zone: 'Tabqa', cut_off: true },
        ],
        // the shape the bot's advanced view sends (VMCT `sitacSupply`): `route` is the path, `cost` the points paid
        deliveries: [
          { zone: 'Minakh', source: 'Incirlik', how: 'convoy', phase: 'on_road', eta: 600, cost: 40, route: [[36.1, 36.2], [36.5, 36.9]] },
          { zone: 'Minakh', source: 'Incirlik', how: 'staged', phase: 'staged', cost: 40, route: [[36.2, 36.3]] },
          { zone: 'Tabqa', source: 'Incirlik', how: 'helicopter', phase: 'in_the_air', eta: 300, cost: 25, route: [[36.0, 36.0], [36.6, 37.0]] },
          { zone: 'Minakh', source: 'Minakh', how: 'timer', phase: 'waiting_delay', eta: 120, cost: 10, route: [[36.5, 36.9], [36.5, 36.9]] },
          { zone: 'Minakh', how: 'convoy', phase: 'waiting_calm', route: 'not a path' } as never,
        ],
      },
    },
  }

  it('places units, skips those without a position, keeps routes and the written mgrs', () => {
    const model = buildMapModel(sitac)

    expect(model.units).toHaveLength(2)
    expect(model.units[0]).toMatchObject({ side: 'blue', type: 'M-939', mgrs: '37S BA 0001 0002', route: [[36.1, 36.2], [36.2, 36.3]] })
    expect(model.units[1].mgrs).toBeNull()
    expect(model.units[1].detected).toBe(false)
    expect(model.units[0].role).toBe('light_vehicle')
    expect(model.units[1].role).toBeUndefined()
    expect(model.zones[0].mgrs).toBe('37S BA 1234 5678')
  })

  it('reads supply per side, blue first, with the delivery path taken from `route`', () => {
    const model = buildMapModel(sitac)

    expect(model.supply.map((s) => s.side)).toEqual(['blue', 'red'])
    expect(model.supply[0].routes[0].delay).toBe(900)
    const [convoy, staged, helicopter, timer, bad] = model.supply[0].deliveries
    expect(convoy).toMatchObject({ phase: 'on_road', eta: 600, cost: 40, path: [[36.1, 36.2], [36.5, 36.9]] })
    expect(staged.path).toEqual([[36.2, 36.3]])
    expect(helicopter).toMatchObject({ how: 'helicopter', cost: 25, path: [[36.0, 36.0], [36.6, 37.0]] })
    expect(timer.path).toHaveLength(2)
    expect(bad.path).toEqual([])
  })

  it('ignores the old `points` key: it is not a path', () => {
    const old = { supply: { blue: { deliveries: [{ zone: 'Minakh', points: [[36.1, 36.2], [36.5, 36.9]] }] } } } as unknown as CampaignSitac
    expect(buildMapModel(old).supply[0].deliveries[0].path).toEqual([])
  })

  it('marks a cut-off route as cut off, with no source or delay', () => {
    const route = buildMapModel(sitac).supply[0].routes[1]
    expect(isCutOff(route)).toBe(true)
    expect(isCutOff(buildMapModel(sitac).supply[0].routes[0])).toBe(false)
  })

  it('tells a timer from a convoy, and calls only a road convoy eta an estimate', () => {
    expect(DELIVERY_ICONS.timer).not.toBe(DELIVERY_ICONS.convoy)
    expect(DELIVERY_ICONS.helicopter).toBe('fa-helicopter')
    expect(etaIsEstimate({ how: 'convoy' })).toBe(true)
    expect(etaIsEstimate({ how: 'timer' })).toBe(false)
    expect(etaIsEstimate({ how: 'helicopter' })).toBe(false)
    expect(etaIsEstimate({ how: 'staged' })).toBe(false)
  })

  it('has no units and no supply when the view does not carry them', () => {
    expect(buildMapModel(PUBLIC_SITAC).units).toEqual([])
    expect(buildMapModel(PUBLIC_SITAC).supply).toEqual([])
    const odd = { units: {}, supply: [] } as unknown as CampaignSitac
    expect(buildMapModel(odd).units).toEqual([])
    expect(buildMapModel(odd).supply).toEqual([])
  })

  it('survives side supplies missing their lists', () => {
    const model = buildMapModel({ supply: { blue: { stock: 1 }, red: null } } as unknown as CampaignSitac)
    expect(model.supply).toHaveLength(1)
    expect(model.supply[0].routes).toEqual([])
    expect(model.supply[0].deliveries).toEqual([])
  })
})

describe('losses (FEAT-CAMPAIGN-SITAC-LOSSES)', () => {
  const sitac = {
    updated: 5400,
    losses: [
      { side: 'red', kind: 'garrison', type: 'T-72B', role: 'heavy_armor', group: 'G1', lat: 36.3, lon: 36.4,
        mgrs: '37S BA 0001 0002', zone: 'Minakh', at: 4800, by: 'Zip' },
      { side: 'red', kind: 'aircraft', type: 'Mi-24P', role: 'helicopter', group: 'Helos', lat: 36.2, lon: 36.5, by: 'ai' },
      { side: 'blue', kind: 'convoy', type: 'M-939', group: 'Convoi 1', lat: 'x', lon: 36.5 } as never,
    ],
  } as unknown as CampaignSitac

  it('places each loss with its fields, and skips one without a position', () => {
    const model = buildMapModel(sitac)
    expect(model.losses).toHaveLength(2)
    expect(model.losses[0]).toMatchObject({
      side: 'red', kind: 'garrison', type: 'T-72B', role: 'heavy_armor', group: 'G1', pos: [36.3, 36.4],
      mgrs: '37S BA 0001 0002', zone: 'Minakh', at: 4800, by: 'Zip',
    })
    expect(model.losses[1].at).toBeUndefined()
    expect(model.updated).toBe(5400)
  })

  it('has no losses when the view does not carry them', () => {
    expect(buildMapModel({ zones: [] }).losses).toEqual([])
    expect(buildMapModel({ losses: {} } as unknown as CampaignSitac).losses).toEqual([])
  })

  it('tells how long ago a unit was lost, from the save it comes with', () => {
    expect(lossAge(4800, 5400)).toBe(600)
    expect(lossAge(5500, 5400)).toBe(0)
    expect(lossAge(undefined, 5400)).toBeNull()
    expect(lossAge(4800, undefined)).toBeNull()
    // the save was written 120 s ago: the loss is that much older now
    expect(lossAge(4800, 5400, 120)).toBe(720)
    expect(lossAge(4800, 5400, -5)).toBe(600)
  })

  it('ages a loss from its real time when it has one, else from its mission time', () => {
    const now = 1765648800
    expect(lossAgeOf({ time: now - 3600, at: 100 }, 5400, 0, now)).toBe(3600)
    expect(lossAgeOf({ time: now + 30 }, 5400, 0, now)).toBe(0)
    expect(lossAgeOf({ at: 4800 }, 5400, 120, now)).toBe(720)
    expect(lossAgeOf({}, 5400, 0, now)).toBeNull()
  })

  it('keeps a loss on the timeline when it is younger than the chosen window', () => {
    expect(withinLossWindow(600, 15)).toBe(true)
    expect(withinLossWindow(900, 15)).toBe(true)
    expect(withinLossWindow(901, 15)).toBe(false)
    expect(withinLossWindow(0, 0)).toBe(false) // « aucune »
    expect(withinLossWindow(null, 1440)).toBe(false) // unknown age: only at « toujours »
    expect(withinLossWindow(null, 'always')).toBe(true)
    expect(withinLossWindow(10 * 86400, 'always')).toBe(true)
  })

  it('carries the real time of a loss into the model', () => {
    const model = buildMapModel({ losses: [{ side: 'red', kind: 'garrison', type: 'T-72B', lat: 1, lon: 2, time: 1765648800 }] } as unknown as CampaignSitac)
    expect(model.losses[0].time).toBe(1765648800)
  })

  it('draws a loss with its family icon, an aircraft as a plane or a helicopter', () => {
    expect(lossGlyph('heavy_armor', 'garrison')).toEqual(unitGlyph('heavy_armor', 'garrison'))
    expect(lossGlyph('helicopter', 'aircraft')).toEqual({ fa: 'fa-helicopter' })
    expect(lossGlyph('fighter', 'aircraft')).toEqual({ fa: 'fa-plane' })
  })
})

describe('formatDuration', () => {
  it('formats seconds', () => {
    expect(formatDuration(45)).toBe('45 s')
    expect(formatDuration(900)).toBe('15 min')
    expect(formatDuration(3900)).toBe('1 h 05')
    expect(formatDuration('soon')).toBe('soon')
    expect(formatDuration(undefined)).toBe('')
  })
})

describe("the players' side", () => {
  it('reads player_side, blue when absent or unknown', () => {
    expect(playerSide({ player_side: 'red' })).toBe('red')
    expect(playerSide({ player_side: 'blue' })).toBe('blue')
    expect(playerSide({})).toBe('blue')
    expect(playerSide({ player_side: 'green' })).toBe('blue')
    expect(playerSide(null)).toBe('blue')
  })

  it("puts the players' supply first and marks it as their own", () => {
    const red = { player_side: 'red', supply: { blue: { stock: 1 }, red: { stock: 2 } } } as CampaignSitac
    const model = buildMapModel(red)

    expect(model.playerSide).toBe('red')
    expect(model.supply.map((s) => [s.side, s.own])).toEqual([
      ['red', true],
      ['blue', false],
    ])
    const blue = buildMapModel({ supply: { red: { stock: 2 }, blue: { stock: 1 } } } as CampaignSitac)
    expect(blue.supply.map((s) => [s.side, s.own])).toEqual([
      ['blue', true],
      ['red', false],
    ])
  })

  it("gives a support aircraft with no side the players' colour", () => {
    const model = buildMapModel({ player_side: 'red', support: [{ name: 'Texaco' }] } as CampaignSitac)
    expect(model.support[0].color).toBe(SIDE_COLORS.red)
  })
})

describe('olympusBasemap', () => {
  it('gives the Olympus tiles of the campaign theatre, whatever its spelling', () => {
    expect(olympusBasemap('Syria')).toMatchObject({
      url: '/tiles/olympus/alt-syria/{z}/{x}/{y}.png',
      maxNativeZoom: 16,
    })
    expect(olympusBasemap('PersianGulf')?.url).toContain('/alt-persiangulf/')
    expect(olympusBasemap('Persian Gulf')?.url).toContain('/alt-persiangulf/')
    expect(olympusBasemap('GermanyCW')?.url).toContain('/alt-GermanyCW/')
    expect(olympusBasemap('MarianaIslands')?.url).toContain('/alt-marianasislands/')
    expect(olympusBasemap('MarianaIslandsWWII')?.url).toContain('/alt-MarianaIslandsWWII/')
  })

  it('stops at the deepest zoom the Caucasus tiles have', () => {
    expect(olympusBasemap('Caucasus')?.maxNativeZoom).toBe(13)
  })

  it('gives nothing for a theatre without known tiles', () => {
    expect(olympusBasemap('Sinai')).toBeNull()
    expect(olympusBasemap(null)).toBeNull()
    expect(olympusBasemap(undefined)).toBeNull()
  })
})

describe('profiles: what a profile shows of the block the server sent', () => {
  const unit = (side: string, group: string, detected?: boolean) => ({
    side, kind: 'sam', type: 'SA-6', group, lat: 36.3, lon: 36.4, ...(detected === undefined ? {} : { detected }),
  })
  // what the `full` view carries: everything of both sides
  const FULL = {
    player_side: 'blue',
    zones: [
      {
        name: 'Minakh', lat: 36.5, lon: 36.9, wake_reason: 'player', capture_ends: 4100,
        assaults: [{ side: 'blue', from: 'Tabqa', at: 4600 }, { side: 'red', from: 'Aleppo', at: 4300 }],
        bans: [{ kind: 'convoy', side: 'red', ends: 7600 }],
      },
      { name: 'Tabqa', lat: 35.8, lon: 38.5 },
    ],
    sides: {
      blue: { credits: 100, resources: 50, air: 30, priority_base: 'Minakh' },
      red: { credits: 200, resources: 80, air: 90, priority_base: 'Tabqa' },
    },
    units: [unit('blue', 'B1', true), unit('blue', 'B2'), unit('red', 'seen', true), unit('red', 'hidden', false), unit('red', 'unknown')],
    losses: [unit('blue', 'B lost', true), unit('red', 'seen lost', true), unit('red', 'hidden lost', false)],
    supply: {
      blue: { stock: 10, per_hour: 2, factories: [{ zone: 'A', standing: 1, total: 1 }], routes: [{ zone: 'Minakh', source: 'A' }], deliveries: [{ zone: 'Minakh', route: [[1, 1], [2, 2]] }] },
      red: { stock: 20, per_hour: 3, air_stock: 90, air_per_hour: 120, factories: [{ zone: 'B', standing: 1, total: 2 }], routes: [{ zone: 'Tabqa', source: 'B' }], deliveries: [{ zone: 'Tabqa', route: [[3, 3], [4, 4]] }] },
    },
    missions: [
      { id: 1, kind: 'attack', title: 'Attack Tabqa', zone: 'Tabqa', reward: 250 },
      { id: 2, kind: 'free', title: 'Escort Colt 1 (80 cr.)', text: 'Escort Colt 1', target: [36.4, 37], reward: 80, by: 'gm' },
    ],
  } as unknown as CampaignSitac
  const none = new Set<never>()

  // the backend's restrict_sitac (backend/app/services/campaign_view.py), written again here on purpose, plus the
  // bot's rule for the advanced view: the players' units and the enemy's detected ones
  function backend(s: CampaignSitac, view: 'public' | 'advanced'): CampaignSitac {
    const own = (s.player_side as string) ?? 'blue'
    // the bot's: an enemy's group under a neutral name
    const masked = (u: CampaignUnit) => {
      if (u.side === own) return u
      const { group, ...rest } = u
      return { ...rest, group_id: group }
    }
    const out: Record<string, unknown> = { ...s }
    if (view === 'public') {
      delete out.units
      delete out.losses
      delete out.supply
      // a game master's order, its place, and its title, made of the order
      out.missions = s.missions!.map((m) => {
        if (m.kind !== 'free') return m
        const { title: _title, text: _text, target: _target, ...rest } = m
        return rest
      })
    } else {
      out.units = s.units!.filter((u) => u.side === own || u.detected === true).map(masked)
      out.losses = s.losses!.filter((u) => u.side === own || u.detected === true).map(masked)
    }
    for (const key of ['sides', 'supply']) {
      const value = out[key] as Record<string, unknown> | undefined
      if (value) out[key] = Object.fromEntries(Object.entries(value).filter(([side]) => side === own))
    }
    const sides = out.sides as Record<string, Record<string, unknown>> | undefined
    if (sides)
      out.sides = Object.fromEntries(
        Object.entries(sides).map(([side, v]) => [
          side,
          Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'priority_base')),
        ]),
      )
    out.zones = s.zones!.map((z) => {
      const zone = Object.fromEntries(Object.entries(z).filter(([k]) => k !== 'wake_reason' && k !== 'bans'))
      if (Array.isArray(zone.assaults)) zone.assaults = zone.assaults.filter((a: { side?: string }) => a.side === own)
      return zone
    })
    return out as CampaignSitac
  }

  it('lets a user choose a profile up to their real level; a game master starts on his own, the others on Public', () => {
    expect([...PROFILES]).toEqual(['public', 'advanced', 'controller', 'full'])
    expect(allowedProfiles('public')).toEqual([])
    expect(allowedProfiles('advanced')).toEqual(['public', 'advanced'])
    expect(allowedProfiles('advanced', true)).toEqual(['public', 'advanced', 'controller'])
    expect(allowedProfiles('public', true)).toEqual([])
    expect(allowedProfiles('full')).toEqual(['public', 'advanced', 'controller', 'full'])
    expect(allowedProfiles(undefined)).toEqual([])
    expect(allowedProfiles('whatever')).toEqual([])
    expect(defaultProfile('public')).toBe('public')
    expect(defaultProfile('advanced')).toBe('public')
    expect(defaultProfile(undefined)).toBe('public')
    expect(defaultProfile('full')).toBe('full')
  })

  it('lists the capabilities of a profile, the game master adding to the advanced pilot', () => {
    expect(profileCapabilities('public')).toEqual([])
    expect(profileCapabilities('advanced')).toEqual(['ownUnits', 'enemyDetectedUnits', 'ownSupply'])
    expect(profileCapabilities('controller')).toEqual(profileCapabilities('advanced'))
    expect(profileCapabilities('full')).toEqual([
      'ownUnits', 'enemyDetectedUnits', 'ownSupply', 'enemyHiddenUnits', 'enemySupply', 'enemyResources',
    ])
  })

  it('Public shows exactly what the backend sends a visitor', () => {
    expect(applyProfile(FULL, 'public', none)).toEqual(backend(FULL, 'public'))
  })

  it('Advanced pilot shows exactly what the backend sends an advanced pilot', () => {
    expect(applyProfile(FULL, 'advanced', none)).toEqual(backend(FULL, 'advanced'))
    // Contrôleur shows what Pilote shows: only its tools differ
    expect(applyProfile(FULL, 'controller', none)).toEqual(backend(FULL, 'advanced'))
  })

  it('Game master shows the whole block', () => {
    expect(applyProfile(FULL, 'full', none)).toEqual(FULL)
  })

  it('only the game master sees why a zone is awake, even when he previews a lower profile', () => {
    expect(applyProfile(FULL, 'full', none).zones![0].wake_reason).toBe('player')
    for (const profile of ['public', 'advanced'] as const) {
      const zones = applyProfile(FULL, profile, none).zones!
      expect(zones.map((z) => 'wake_reason' in z)).toEqual([false, false])
      expect(zones.map((z) => z.name)).toEqual(['Minakh', 'Tabqa'])
    }
    expect(FULL.zones![0].wake_reason).toBe('player')
  })

  it('below the game master, a zone keeps its timers but only the players\' assaults and no ban', () => {
    for (const [side, kept] of [['blue', ['blue']], ['red', ['red']]] as const) {
      const block = { ...FULL, player_side: side } as CampaignSitac
      for (const profile of ['public', 'advanced'] as const) {
        const zone = applyProfile(block, profile, none).zones![0]
        expect(zone.capture_ends).toBe(4100)
        expect(zone.assaults!.map((a) => a.side)).toEqual(kept)
        expect('bans' in zone).toBe(false)
      }
    }
    const full = applyProfile(FULL, 'full', none).zones![0]
    expect(full.assaults).toHaveLength(2)
    expect(full.bans).toHaveLength(1)
    expect(FULL.zones![0].assaults).toHaveLength(2)
  })

  it('below the game master, a lost ground target stands where the players last saw it', () => {
    // GIVEN the game master's block: the true place, and what each side knows
    const tank = { side: 'red', kind: 'ground', type: 'T-72B', detected: true, lat: 36, lon: 37, mgrs: 'TRUE', heading: 90, speed: 8 }
    const red = { age: 5, left: 5, lat: 1, lon: 1 }
    const units = [
      { ...tank, contacts: { blue: { age: 90, left: 510, lat: 36.1, lon: 37.1, mgrs: 'LAST' }, red } },
      { ...tank, contacts: { blue: { age: 0, left: 600 } } },
      { ...tank, contacts: { blue: { age: 30, left: 10 } } }, // lost, and no place: left out
      { ...tank, contacts: { red } },
      tank,
    ]
    const block = { zones: [], player_side: 'blue', units } as unknown as CampaignSitac
    // WHEN he previews a lower profile THEN he reads what the bot would send it
    for (const profile of ['advanced', 'controller'] as const)
      expect(applyProfile(block, profile, none).units).toEqual([
        { side: 'red', kind: 'ground', type: 'T-72B', detected: true, lat: 36.1, lon: 37.1, mgrs: 'LAST', contact: { age: 90, left: 510 } },
        { ...tank, contact: { age: 0, left: 600 } },
        tank,
        tank,
      ])
    // and his own has the true places, nothing faded
    expect(applyProfile(block, 'full', none).units).toEqual(units)
    expect(buildMapModel(applyProfile(block, 'full', none)).units.every((u) => !u.lost)).toBe(true)
  })

  it('follows player_side: red players make blue the enemy', () => {
    const red = { ...FULL, player_side: 'red' } as CampaignSitac
    expect(applyProfile(red, 'advanced', none)).toEqual(backend(red, 'advanced'))
    expect(applyProfile(red, 'public', none)).toEqual(backend(red, 'public'))
  })

  it('unticking a capability removes exactly that capability', () => {
    const groups = (s: CampaignSitac) => s.units!.map((u) => u.group ?? u.group_id)
    const advanced = backend(FULL, 'advanced')

    expect(groups(applyProfile(FULL, 'advanced', new Set(['ownUnits'])))).toEqual(['seen'])
    const lost = (s: CampaignSitac) => s.losses!.map((u) => u.group ?? u.group_id)
    expect(lost(applyProfile(FULL, 'advanced', new Set(['ownUnits'])))).toEqual(['seen lost'])
    expect(lost(applyProfile(FULL, 'advanced', new Set(['enemyDetectedUnits'])))).toEqual(['B lost'])
    expect(lost(applyProfile(FULL, 'full', new Set(['enemyHiddenUnits'])))).toEqual(['B lost', 'seen lost'])
    expect(groups(applyProfile(FULL, 'advanced', new Set(['enemyDetectedUnits'])))).toEqual(['B1', 'B2'])
    const noSupply = applyProfile(FULL, 'advanced', new Set(['ownSupply']))
    expect(noSupply.supply).toEqual({})
    expect(noSupply.units).toEqual(advanced.units)
    expect(noSupply.sides).toEqual(advanced.sides)

    expect(groups(applyProfile(FULL, 'full', new Set(['enemyHiddenUnits'])))).toEqual(['B1', 'B2', 'seen'])
    const noNetwork = applyProfile(FULL, 'full', new Set(['enemySupply']))
    expect(noNetwork.supply!.red).toEqual({ stock: 20, per_hour: 3, air_stock: 90, air_per_hour: 120 })
    expect(noNetwork.supply!.blue).toEqual(FULL.supply!.blue)
    expect(noNetwork.units).toEqual(FULL.units)
    expect(noNetwork.sides).toEqual(FULL.sides)
    const noResources = applyProfile(FULL, 'full', new Set(['enemyResources']))
    expect(noResources.sides).toEqual({ blue: FULL.sides!.blue })
    expect(noResources.supply!.red).toEqual({
      factories: FULL.supply!.red.factories, routes: FULL.supply!.red.routes, deliveries: FULL.supply!.red.deliveries,
    })
    expect(noResources.units).toEqual(FULL.units)
  })

  it('shows the players\' air stock in every profile, and the priority base to the game master only', () => {
    for (const profile of ['public', 'advanced'] as const) {
      expect(applyProfile(FULL, profile, none).sides).toEqual({ blue: { credits: 100, resources: 50, air: 30 } })
    }
    expect(applyProfile(FULL, 'full', none).sides!.red).toEqual({
      credits: 200, resources: 80, air: 90, priority_base: 'Tabqa',
    })
    expect(FULL.sides!.blue.priority_base).toBe('Minakh')
  })

  it('ignores a capability the profile does not have', () => {
    expect(applyProfile(FULL, 'advanced', new Set(['enemyResources']))).toEqual(backend(FULL, 'advanced'))
    expect(applyProfile(FULL, 'public', new Set(['ownUnits']))).toEqual(backend(FULL, 'public'))
  })

  it('never invents what the block lacks (an advanced block shown as game master stays an advanced block)', () => {
    const advancedBlock = backend(FULL, 'advanced')
    expect(applyProfile(advancedBlock, 'full', none)).toEqual(advancedBlock)
  })
})

describe("a server's live map", () => {
  it('is keyed by the bot server name, apart from any campaign key', () => {
    expect(serverLiveKey('VEAF - Open Training')).toBe('server:VEAF - Open Training')
    expect(isServerLiveKey('server:VEAF - Open Training')).toBe(true)
    expect(isServerLiveKey('foothold2_server@Bouclier')).toBe(false)
  })

  it('opens for a running or paused server only', () => {
    expect(['Running', 'Paused', 'Shutdown', 'Loading', null].map(hasLiveMap)).toEqual([true, true, false, false, false])
  })
})

describe('serverMapLink', () => {
  it('opens the map of the campaign the mission says it runs', () => {
    expect(serverMapLink('a@Syria')).toEqual({
      to: { name: 'campaign', params: { campaignKey: 'a@Syria' } },
      title: 'Carte de campagne',
    })
  })

  it('opens the list of campaigns when that one has no save yet', () => {
    expect(serverMapLink(null)).toEqual({ to: { name: 'campaigns' }, title: 'Carte de campagne' })
  })
})

describe('convoy truck at the convoy progress (PRD point 13)', () => {
  const full = realFull.sitac as unknown as CampaignSitac
  const zone = (name: string) => full.zones!.find((z) => z.name === name)!
  const from = zone('Bassel Al-Assad')
  const to = zone('Jisr al-Shughur')
  // vehicles of the fixture convoy just out of Bassel, as VMCT writes them (`kind = convoy`, group, zone = target)
  const vehicle = (share: number, group = 'red-convoy-1') => ({
    side: 'red',
    kind: 'convoy',
    type: 'Ural-375',
    group,
    zone: 'Jisr al-Shughur',
    lat: from.lat + (to.lat - from.lat) * share,
    lon: from.lon + (to.lon - from.lon) * share,
  })
  const share = (pos: [number, number]) => (pos[0] - from.lat) / (to.lat - from.lat)

  it('puts the truck near the origin for a convoy just leaving, not at two thirds', () => {
    const model = buildMapModel({ ...full, units: [vehicle(0.05), vehicle(0.1), vehicle(0.08)] })
    expect(model.convoys[0].placed).toBe(true)
    expect(share(model.convoys[0].pos)).toBeCloseTo(0.1, 6) // the lead vehicle, nearest the target
  })

  it('projects the lead vehicle onto the line and keeps it between both ends', () => {
    const off = { ...vehicle(0.5), lon: vehicle(0.5).lon + 0.05 }
    const at = buildMapModel({ ...full, units: [off] }).convoys[0].pos
    const t = share(at)
    expect(t).toBeGreaterThan(0.3)
    expect(t).toBeLessThan(0.7)
    const beyond = buildMapModel({ ...full, units: [vehicle(1.3)] }).convoys[0].pos
    expect(beyond[0]).toBeCloseTo(to.lat, 6)
    expect(beyond[1]).toBeCloseTo(to.lon, 6)
  })

  it('keeps the two-thirds place when the view carries no vehicle of that convoy', () => {
    for (const units of [undefined, [], [{ ...vehicle(0.1), side: 'blue' }], [{ ...vehicle(0.1), zone: 'Idlib' }]]) {
      const c = buildMapModel({ ...full, units }).convoys[0]
      expect(c.placed).toBe(false)
      expect(c.ambiguous).toBe(false) // nothing to tell apart: no "estimated" note on a public map
      expect(share(c.pos)).toBeCloseTo(2 / 3, 6)
    }
  })

  it('does not guess between two convoys of a side to the same zone, unless each names its group', () => {
    const two = [...full.convoys!, { ...full.convoys![0] }]
    const ambiguous = buildMapModel({ ...full, convoys: two, units: [vehicle(0.1)] })
    expect(ambiguous.convoys.map((c) => c.placed)).toEqual([false, false])
    expect(ambiguous.convoys.map((c) => c.ambiguous)).toEqual([true, true])

    const named = two.map((c, i) => ({ ...c, group: `g${i}` }))
    const units = [vehicle(0.1, 'g0'), vehicle(0.5, 'g1')]
    const model = buildMapModel({ ...full, convoys: named, units })
    expect(model.convoys.map((c) => c.placed)).toEqual([true, true])
    expect(share(model.convoys[0].pos)).toBeCloseTo(0.1, 6)
    expect(share(model.convoys[1].pos)).toBeCloseTo(0.5, 6)
  })
})

describe('labelLevel (labels that follow the zoom)', () => {
  it('shows icons alone from afar, names closer, names with details up close', () => {
    expect(labelLevel(6)).toBe('icon')
    expect(labelLevel(7)).toBe('icon')
    expect(labelLevel(8)).toBe('name')
    expect(labelLevel(9)).toBe('name')
    expect(labelLevel(10)).toBe('detail')
    expect(labelLevel(14)).toBe('detail')
  })
})

describe('freshnessLevel', () => {
  it('is fresh while the one-minute save and the 30 s cache explain the age, then ageing, then stale', () => {
    expect(freshnessLevel(0)).toBe('fresh')
    expect(freshnessLevel(119)).toBe('fresh')
    expect(freshnessLevel(120)).toBe('ageing')
    expect(freshnessLevel(299)).toBe('ageing')
    expect(freshnessLevel(300)).toBe('stale')
  })
})

describe('missionsOnMap', () => {
  it('places each mission of the fixture on its zone, none for air superiority', () => {
    const full = realFull.sitac as unknown as CampaignSitac
    const missions = missionsOnMap(full, buildMapModel(full))
    const kuweires = full.zones!.find((z) => z.name === 'Kuweires')!
    expect(missions.map((m) => [m.kind, m.reward])).toEqual([
      ['attack', 300],
      ['air', 200],
    ])
    expect(missions[0].pos).toEqual([kuweires.lat, kuweires.lon])
    expect(missions[1].pos).toBeNull()
  })

  it('reads a missing or malformed list as none', () => {
    expect(missionsOnMap({ missions: {} as never }, { zones: [] })).toEqual([])
    expect(missionsOnMap(null, { zones: [] })).toEqual([])
  })

  it("places a game master's free task on its target, and keeps a defend task's text and end time", () => {
    const zones = [{ name: 'Kutaisi', lat: 42.2, lon: 42.5 }]
    const sitac: CampaignSitac = {
      missions: [
        { id: 1, kind: 'free', title: 'Escort the convoy', text: 'Escort the convoy', reward: 200, target: [42.0, 42.1], by: 'Zip' },
        { id: 2, kind: 'defend', title: 'Defend Kutaisi', zone: 'Kutaisi', reward: 300, ends: 5400 },
        { id: 3, kind: 'free', title: 'Recon', target: ['x', 1] as never },
      ],
    }
    const missions = missionsOnMap(sitac, { zones })
    expect(missions[0]).toMatchObject({ kind: 'free', text: 'Escort the convoy', pos: [42.0, 42.1] })
    expect(missions[1]).toMatchObject({ kind: 'defend', ends: 5400, pos: [42.2, 42.5] })
    expect(missions[2].pos).toBeNull()
  })

  it('says a task the game master posted is his', () => {
    const t = (key: string, params?: Record<string, string>) => (params?.by ? `${key}:${params.by}` : key)
    expect(missionAuthor('gm', t)).toBe('missionByGm')
    expect(missionAuthor('Zip', t)).toBe('missionBy:Zip')
    expect(missionAuthor(undefined, t)).toBe('')
  })
})

describe('unitGlyph', () => {
  it('draws each family the mission writes with its own icon', () => {
    const glyphs = UNIT_ROLES.map((role) => unitGlyph(role, 'garrison'))
    expect(new Set(glyphs.map((g) => g.fa ?? g.svg)).size).toBe(UNIT_ROLES.length)
    expect(unitGlyph('light_vehicle', 'convoy')).toEqual({ fa: 'fa-truck-pickup' })
    expect(unitGlyph('infantry', 'garrison')).toEqual({ fa: 'fa-person-military-rifle' })
    expect(unitGlyph('other', 'garrison')).toEqual({ fa: 'fa-crosshairs' })
  })

  it('draws a tank, a gun and a missile launcher, which Font Awesome has not, as inline SVG in the current colour', () => {
    for (const role of ['heavy_armor', 'aaa', 'sam']) {
      const svg = unitGlyph(role, 'garrison').svg ?? ''
      expect(svg.startsWith('<svg')).toBe(true)
      expect(svg).toContain('fill="currentColor"')
    }
  })

  it('keeps the icon by kind for a unit written before the mission carried its family', () => {
    expect(unitGlyph(undefined, 'convoy')).toEqual({ fa: 'fa-truck-moving' })
    expect(unitGlyph(undefined, 'garrison')).toEqual({ fa: 'fa-crosshairs' })
    expect(unitGlyph('a family not known yet', 'convoy')).toEqual({ fa: 'fa-truck-moving' })
  })
})

describe('enemy aircraft (kind = aircraft)', () => {
  const plane = (detected: boolean, extra = {}) => ({
    side: 'red', kind: 'aircraft', type: 'MiG-29A', role: 'fighter', group: 'CAP 1', lat: 36.4, lon: 37.1,
    mgrs: '37S BV 12345 67890', altitude: 7000, heading: 270, speed: 250, detected, ...extra,
  })
  const sitac: CampaignSitac = {
    player_side: 'blue',
    units: [{ side: 'red', kind: 'garrison', type: 'T-72B', lat: 36, lon: 37, detected: true }, plane(true), plane(false)],
  }

  it('draws them on their own list, apart from the ground units', () => {
    const model = buildMapModel(sitac)
    expect(model.units).toHaveLength(1)
    expect(model.aircraft).toHaveLength(2)
    expect(model.aircraft[0]).toMatchObject({ type: 'MiG-29A', group: 'CAP 1', altitude: 7000, heading: 270, speed: 250 })
  })

  it('reads a missing or malformed flight field as absent', () => {
    const model = buildMapModel({ units: [plane(true, { heading: 'north', speed: undefined })] })
    expect(model.aircraft[0].heading).toBeUndefined()
    expect(model.aircraft[0].speed).toBeUndefined()
  })

  it('follows the detected and hidden enemy capabilities, like the ground units', () => {
    const kinds = (profile: 'public' | 'advanced' | 'full', off: Capability[] = []) =>
      (applyProfile(sitac, profile, new Set(off)).units ?? []).filter((u) => u.kind === 'aircraft').map((u) => u.detected)
    expect(kinds('public')).toEqual([])
    expect(kinds('advanced')).toEqual([true])
    expect(kinds('full')).toEqual([true, false])
    expect(kinds('full', ['enemyHiddenUnits'])).toEqual([true])
    expect(kinds('full', ['enemyDetectedUnits'])).toEqual([false])
  })
})

describe('zoneIntelLines (FEAT-CAMPAIGN-SITAC-ENEMY-VISIBILITY)', () => {
  const t = (key: string, params?: Record<string, string | number>) => `${key}:${JSON.stringify(params ?? {})}`
  const zone = { name: 'Kafr Naya', lat: 36, lon: 37 }

  it('says nothing without intel nor composition (the public view)', () => {
    expect(zoneIntelLines(zone, t)).toEqual([])
  })

  it('says informed with the minutes left and lists the composition', () => {
    const lines = zoneIntelLines(
      { ...zone, intel: { level: 'informed', seconds: 601 }, composition: [{ type: 'T-72B', count: 3 }, {}] },
      t,
    )
    expect(lines).toEqual(['intelInformed:{"min":11}', 'compositionLine:{"type":"T-72B","n":3}'])
  })

  it('names an air defence type of the composition by its NATO name, its DCS type in brackets', () => {
    const names = { units: { 'SA-11 Buk LN 9A310M1': { name: 'SA-11 Gadfly', nato: true } } }
    const lines = zoneIntelLines({ ...zone, composition: [{ type: 'SA-11 Buk LN 9A310M1', count: 2 }, { type: 'T-72B', count: 1 }] }, t, names)
    expect(lines).toEqual([
      'compositionLine:{"type":"SA-11 Gadfly (SA-11 Buk LN 9A310M1)","n":2}',
      'compositionLine:{"type":"T-72B","n":1}',
    ])
  })

  it('says detected', () => {
    expect(zoneIntelLines({ ...zone, intel: { level: 'detected', seconds: 10 } }, t)).toEqual(['intelDetected:{"min":1}'])
  })
})

describe('convoys informed', () => {
  it('carries the informed flag from the block, false when absent', () => {
    const model = buildMapModel({
      zones: [
        { name: 'A', lat: 36, lon: 37 },
        { name: 'B', lat: 36.5, lon: 37 },
      ],
      convoys: [
        { side: 'red', from: 'A', to: 'B', informed: true },
        { side: 'red', from: 'B', to: 'A' },
      ],
    } as CampaignSitac)
    expect(model.convoys.map((c) => c.informed)).toEqual([true, false])
  })
})

describe('applyProfile and what the players know (FEAT-CAMPAIGN-SITAC-ENEMY-VISIBILITY)', () => {
  const block = {
    player_side: 'blue',
    zones: [
      { name: 'Own', lat: 36, lon: 37, owner: 'blue', composition: [{ type: 'M-1 Abrams', count: 2 }] },
      {
        name: 'Enemy',
        lat: 36.5,
        lon: 37,
        owner: 'red',
        intel: { level: 'informed', seconds: 600 },
        composition: [{ type: 'T-72B', count: 3 }],
      },
    ],
    convoys: [{ side: 'red', from: 'Enemy', to: 'Own', informed: true, route: [[36.5, 37], [36, 37]] }],
  } as CampaignSitac
  const none = new Set<Capability>()

  it('drops intel, composition and the convoy axis in the Public profile', () => {
    const out = applyProfile(block, 'public', none)
    expect(out.zones!.map((z) => 'intel' in z || 'composition' in z)).toEqual([false, false])
    expect(out.convoys![0]).toEqual({ side: 'red', from: 'Enemy', to: 'Own' })
  })

  it('keeps them in the advanced profile, each behind its capability', () => {
    const out = applyProfile(block, 'advanced', none)
    expect(out.zones![1].intel).toEqual({ level: 'informed', seconds: 600 })
    expect(out.zones![0].composition).toHaveLength(1)
    expect(out.convoys![0].informed).toBe(true)
    const noEnemy = applyProfile(block, 'advanced', new Set<Capability>(['enemyDetectedUnits']))
    expect('intel' in noEnemy.zones![1] || 'composition' in noEnemy.zones![1]).toBe(false)
    expect(noEnemy.zones![0].composition).toHaveLength(1)
    const noOwn = applyProfile(block, 'advanced', new Set<Capability>(['ownUnits']))
    expect('composition' in noOwn.zones![0]).toBe(false)
  })

  it('carries an informed convoy axis into the map model', () => {
    expect(buildMapModel(block).convoys[0].route).toEqual([
      [36.5, 37],
      [36, 37],
    ])
  })
})

describe('formatHeight (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION)', () => {
  it('gives feet first, as the pilots read them, then metres, both rounded', () => {
    expect(formatHeight(384)).toBe('1260 ft (384 m)')
    expect(formatHeight(0)).toBe('0 ft (0 m)')
    expect(formatHeight(-27.6)).toBe('-91 ft (-28 m)')
  })
})


describe('weapons in flight and impacts (VMCT FEAT-CAMPAIGN-SITAC-WEAPONS)', () => {
  const impact = {
    lat: 36.43, lon: 37.05, mgrs: '37S BV 12345 67890', altitude: 312, elevation: 310, at: 4805, time: 1765648795,
    firedAt: 4771, type: 'AGM_88', name: 'AGM-88C HARM', category: 'missile', shooter: 'Zip', shooterType: 'F-16C_50',
    side: 'blue', count: 1, target: { type: 'Kub 1S91 str', side: 'red' },
  }
  const weapon = {
    id: 7, type: 'S_8KOM', category: 'rocket', shooter: 'Hind 1', shooterType: 'Mi-24P', side: 'red', count: 19,
    latitude: 36.5, longitude: 37, altitude: 900, heading: 270, speed: 600,
  }
  const block = { zones: [], impacts: [impact, { lat: 'x' }], weapons: [weapon, { id: 8 }] } as unknown as CampaignSitac

  it('reads the impacts and the weapons, each with a place', () => {
    const model = buildMapModel(block)
    expect(model.impacts).toHaveLength(1)
    expect(model.impacts[0]).toMatchObject({
      pos: [36.43, 37.05], type: 'AGM_88', name: 'AGM-88C HARM', category: 'missile', shooter: 'Zip', side: 'blue',
      count: 1, at: 4805, time: 1765648795, elevation: 310, altitude: 312, target: { type: 'Kub 1S91 str', side: 'red' },
    })
    expect(model.weapons).toEqual([
      expect.objectContaining({ id: 7, pos: [36.5, 37], category: 'rocket', count: 19, heading: 270, side: 'red' }),
    ])
  })

  it('has none in a block without them', () => {
    const model = buildMapModel({ zones: [] } as unknown as CampaignSitac)
    expect(model.impacts).toEqual([])
    expect(model.weapons).toEqual([])
  })

  it('keeps them out of the public profile, as the backend does', () => {
    const out = applyProfile(block, 'public', new Set())
    expect(out.impacts).toBeUndefined()
    expect(out.weapons).toBeUndefined()
  })

  it.each([
    ['blue', [9]],
    ['red', [7]],
  ])("keeps the %s side's weapons alone in its Pilote and Contrôleur profile, never an impact", (side, kept) => {
    const ours = { ...weapon, id: 9, side: 'blue' }
    const { side: _side, ...nobody } = weapon
    const all = { ...block, player_side: side, weapons: [weapon, ours, { ...nobody, id: 10 }, null] } as unknown as CampaignSitac
    const out = applyProfile(all, 'advanced', new Set())
    expect(out.weapons?.map((w) => w.id)).toEqual(kept)
    expect(out.impacts).toBeUndefined()
  })

  it('keeps them in the game master profile', () => {
    const out = applyProfile(block, 'full', new Set())
    expect(out.impacts).toBe(block.impacts)
    expect(out.weapons).toBe(block.weapons)
  })
})

// VMCT FEAT-SITAC-LIVE-GAPS
describe("a server's bullseyes", () => {
  const bullseye = { blue: { latitude: 36, longitude: 37 }, red: { latitude: 35, longitude: 38 } }
  const block = { zones: [], live_only: true, bullseye } as unknown as CampaignSitac

  it('are both the game master\'s, and his own side\'s alone in his previews', () => {
    expect(applyProfile(block, 'full', new Set()).bullseye).toEqual(bullseye)
    for (const profile of ['controller', 'advanced'] as const) {
      expect(applyProfile({ ...block, player_side: 'red' }, profile, new Set()).bullseye).toEqual({ red: bullseye.red })
      expect(applyProfile({ ...block, player_side: 'blue' }, profile, new Set()).bullseye).toEqual({ blue: bullseye.blue })
    }
  })

  it('leave no empty entry for a side without one', () => {
    const blueOnly = { ...block, player_side: 'red', bullseye: { blue: bullseye.blue } } as CampaignSitac
    expect(buildMapModel(applyProfile(blueOnly, 'advanced', new Set())).bullseyes).toEqual([])
  })

  it("stay as they were on a campaign's map", () => {
    const campaign = { ...block, live_only: undefined } as CampaignSitac
    expect(applyProfile(campaign, 'advanced', new Set()).bullseye).toBe(bullseye)
  })
})

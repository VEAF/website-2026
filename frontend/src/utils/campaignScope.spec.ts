import { describe, expect, it } from 'vitest'
import type { CampaignSitac, LatLon } from '@/types/campaign'
import { bearingDegrees, distanceMeters } from '@/utils/mapTools'
import {
  trailJumped,
  trailTimes,
  trailsFrom,
  ageBraaLines,
  braaLinesOf,
  refLabel,
  blockFields,
  blockLines,
  braa,
  bullseyeReadout,
  DEFAULT_BLOCK,
  DEFAULT_FILTERS,
  destination,
  filterVerdict,
  followAfter,
  formatAltitude,
  formatFlightLevel,
  formatHeading,
  formatSpeed,
  formatWeapons,
  fuelLow,
  interceptSeconds,
  magneticVariation,
  minuteMarks,
  nearestRef,
  formatRange,
  resolveRef,
  scopeContacts,
  searchContacts,
  sortContacts,
  threatCircles,
  updateTrails,
  vectorEnd,
  winchester,
  type ScopeContact,
  type ScopePlace,
  type ScopeRef,
  type TrailPoint,
} from '@/utils/campaignScope'

const KUTAISI: LatLon = [42.176, 42.482]

const contact = (over: Partial<ScopeContact> = {}): ScopeContact => ({
  id: 'Viper-1-1',
  name: 'Zip',
  type: 'F-16C_50',
  side: 'blue',
  kind: 'aircraft',
  player: true,
  pos: KUTAISI,
  mgrs: null,
  ...over,
})

describe('speed vector', () => {
  it('ends where the contact will be at its speed and true heading', () => {
    const end = vectorEnd(KUTAISI, 90, 200, 60)!
    expect(distanceMeters(KUTAISI, end)).toBeCloseTo(12000, 0)
    expect(bearingDegrees(KUTAISI, end)).toBeCloseTo(90, 0)
  })

  it('draws nothing for a contact without heading, or standing still', () => {
    expect(vectorEnd(KUTAISI, undefined, 200, 60)).toBeNull()
    expect(vectorEnd(KUTAISI, 90, 0, 60)).toBeNull()
  })

  it('marks every whole minute before the end', () => {
    expect(minuteMarks(KUTAISI, 0, 100, 120)).toHaveLength(1)
    expect(minuteMarks(KUTAISI, 0, 100, 60)).toHaveLength(0)
    expect(distanceMeters(KUTAISI, minuteMarks(KUTAISI, 0, 100, 180)[1])).toBeCloseTo(12000, 0)
  })

  it('wraps a destination across the antimeridian', () => {
    expect(destination([0, 179.99], 90, 5000)[1]).toBeLessThan(-179)
  })
})

describe('contacts of the block', () => {
  const sitac = {
    player_side: 'blue',
    players: [
      {
        name: 'Viper-1-1',
        playerName: 'Zip',
        unitType: 'F-16C_50',
        coalition: 'blue',
        latitude: 42,
        longitude: 42,
        altitude: 6000,
        heading: 45,
        speed: 220,
        fuel: 0.6,
        weapons: [{ name: 'AIM-120C', count: 4, kind: 'missile' }],
      },
      { name: 'Huey-1', playerName: 'Rotor', unitType: 'UH-1H', coalition: 'blue', latitude: 42.1, longitude: 42.1 },
      { name: 'Hornet-1', playerName: 'Empty', unitType: 'FA-18C_hornet', coalition: 'blue', latitude: 42, longitude: 41, weapons: {} },
    ],
    units: [
      { kind: 'aircraft', name: 'MiG-1', group: 'Flanker CAP', type: 'Su-27', side: 'red', lat: 43, lon: 43, altitude: 8000, heading: 270, speed: 250 },
      { kind: 'vehicle', role: 'sam', type: 'Kub', side: 'red', lat: 43, lon: 43 },
    ],
  } as unknown as CampaignSitac

  it('reads the players and the AI aircraft, not the ground units', () => {
    const contacts = scopeContacts(sitac)
    expect(contacts.map((c) => c.id)).toEqual(['Viper-1-1', 'Huey-1', 'Hornet-1', 'MiG-1'])
    expect(contacts[0]).toMatchObject({ name: 'Zip', heading: 45, speed: 220, fuel: 0.6, player: true })
    expect(contacts[0].weapons).toEqual([{ name: 'AIM-120C', count: 4, kind: 'missile' }])
    expect(contacts[1].kind).toBe('helicopter')
    expect(contacts[2].weapons).toEqual([]) // Lua's empty table, `{}`
    // an enemy by its type; its group stays apart, for its sheet
    expect(contacts[3]).toMatchObject({ name: 'Su-27', group: 'Flanker CAP', side: 'red', player: false, altitude: 8000 })
    expect(contacts[3].fuel).toBeUndefined()
  })

  it("names an aircraft of the players' side by its group, whichever side they are", () => {
    const mig = scopeContacts({ ...sitac, player_side: 'red' } as CampaignSitac)[3]
    expect(mig.name).toBe('Flanker CAP')
    expect(mig.group).toBeUndefined()
  })

  it('reads an empty or absent block', () => {
    expect(scopeContacts(null)).toEqual([])
    expect(scopeContacts({})).toEqual([])
  })
})

describe('trails', () => {
  it('records one point an interval, keeps the length asked, and forgets a contact gone', () => {
    const trails = new Map<string, TrailPoint[]>()
    const at = (s: number) => s * 1000
    updateTrails(trails, [{ id: 'a', pos: [0, 0] }], at(0), 60, 10)
    updateTrails(trails, [{ id: 'a', pos: [0, 0.01] }], at(5), 60, 10) // inside the interval: not kept
    updateTrails(trails, [{ id: 'a', pos: [0, 0.02] }], at(10), 60, 10)
    expect(trails.get('a')).toHaveLength(2)
    updateTrails(trails, [{ id: 'a', pos: [0, 0.03] }, { id: 'b', pos: [1, 1] }], at(70), 60, 10)
    expect(trails.get('a')!.map((p) => p.at)).toEqual([at(10), at(70)])
    updateTrails(trails, [{ id: 'b', pos: [1, 1] }], at(80), 60, 10)
    expect(trails.has('a')).toBe(false)
  })
})

describe('data block', () => {
  it('shows every field but the type by default, the name and the altitude at rest', () => {
    expect(blockFields(DEFAULT_BLOCK, undefined, 'full')).toEqual([
      'name',
      'altitude',
      'speed',
      'heading',
      'transponder',
      'fuel',
      'weapons',
    ])
    expect(blockFields(DEFAULT_BLOCK, undefined, 'short')).toEqual(['name', 'altitude'])
  })

  it('lets a contact hide its block, or choose its own fields', () => {
    expect(blockFields(DEFAULT_BLOCK, { mode: 'hidden' }, 'full')).toBeNull()
    expect(blockFields(DEFAULT_BLOCK, { mode: 'own', short: ['type'], full: ['type', 'name'] }, 'full')).toEqual(['name', 'type'])
  })

  it('formats in the settings unit', () => {
    expect(formatAltitude(6096, 'nm')).toBe('20000 ft')
    expect(formatAltitude(6096, 'km')).toBe('6100 m')
    expect(formatSpeed(257.222, 'nm')).toBe('500 kt')
    expect(formatSpeed(100, 'km')).toBe('360 km/h')
    expect(formatHeading(45.4)).toBe('045')
    expect(formatHeading(359.7)).toBe('360')
    expect(formatWeapons([])).toBe('—')
    expect(formatWeapons([{ name: 'AIM-120C', count: 4, kind: 'missile' }, { name: 'GBU-12', count: 2, kind: 'bomb' }])).toBe(
      'AIM-120C×4 GBU-12×2',
    )
  })

  it("gives an aircraft's altitude as a flight level with nautical miles, in metres with kilometres", () => {
    expect(formatFlightLevel(3048, 'nm')).toBe('FL100')
    expect(formatFlightLevel(1371.6, 'nm')).toBe('FL045')
    expect(formatFlightLevel(1380, 'nm')).toBe('FL045') // 4528 ft, to the nearest hundred
    expect(formatFlightLevel(6096, 'km')).toBe('6100 m')
    // on the ground: its height above the sea, as in flight; below the sea, never a sign
    expect(formatFlightLevel(73, 'nm')).toBe('FL002')
    expect(formatFlightLevel(0, 'nm')).toBe('FL000')
    expect(formatFlightLevel(-10, 'nm')).toBe('FL000')
    expect(formatFlightLevel(-400, 'nm')).toBe('FL000')
  })

  it('reads the flight level from the pressure altitude when the mission sends it, the metres never', () => {
    expect(formatFlightLevel(3048, 'nm', 3139.4)).toBe('FL103') // 10,300 ft on 1013.25: a day about 10 hPa low
    expect(formatFlightLevel(3048, 'nm', 2956.6)).toBe('FL097')
    expect(formatFlightLevel(30, 'nm', -60)).toBe('FL000')
    expect(formatFlightLevel(6096, 'km', 6200)).toBe('6100 m')
    expect(formatFlightLevel(3048, 'nm', undefined)).toBe('FL100') // an older mission
  })

  it("carries an aircraft's pressure altitude, a pilot's and an AI's, to its block", () => {
    const [pilot, ai] = scopeContacts({
      players: [{ playerName: 'Zip', coalition: 'blue', latitude: 36, longitude: 37, altitude: 3048, pressure_altitude: 3139.4 }],
      units: [{ side: 'red', kind: 'aircraft', type: 'Su-27', lat: 36, lon: 37, altitude: 3048, pressure_altitude: 2956.6 }],
    } as unknown as CampaignSitac)
    expect(blockLines(pilot, ['altitude'], 'nm')).toEqual(['FL103'])
    expect(blockLines(ai, ['altitude'], 'nm')).toEqual(['FL097'])
    expect(blockLines(pilot, ['altitude'], 'km')).toEqual(['3050 m'])
    expect(pilot.altitude).toBe(3048) // what the BRAA, the filters and the metres read
  })

  it('leaves out a field the contact does not carry', () => {
    const c = contact({ altitude: 6096, speed: 257.222, heading: 90 })
    expect(blockLines(c, DEFAULT_BLOCK.full, 'nm')).toEqual(['Zip', 'FL200 500 kt 090'])
    expect(blockLines(contact({ fuel: 0.5, weapons: [] }), DEFAULT_BLOCK.full, 'nm')).toEqual(['Zip', '50 %', '—'])
  })

  it('shows the mode 3 code on its own line, and nothing when the transponder gives none', () => {
    expect(blockLines(contact({ iff: { mode3: '4201', ident: false } }), DEFAULT_BLOCK.full, 'nm')).toEqual(['Zip', 'M3 4201'])
    expect(blockLines(contact({ iff: { mode3: null } }), DEFAULT_BLOCK.full, 'nm')).toEqual(['Zip'])
  })

  it('names a pilot by his card callsign when he has one', () => {
    expect(blockLines(contact({ callsign: 'Archer 1-1' }), ['name'], 'nm')).toEqual(['Archer 1-1'])
    expect(blockLines(contact({ callsign: null }), ['name'], 'nm')).toEqual(['Zip'])
  })
})

describe('scopeContacts, part C', () => {
  it('reads the slot callsign, the spawn time and the transponder of a live pilot', () => {
    const [c] = scopeContacts({
      players: [
        {
          playerName: 'Zip',
          unitType: 'F-16C_50',
          latitude: 42,
          longitude: 41,
          callsign: 'Enfield11',
          spawnedAt: 1260,
          iff: { mode3: '4201', ident: true },
        } as never,
      ],
    })
    expect(c.slotCallsign).toBe('Enfield11')
    expect(c.spawnedAt).toBe(1260)
    expect(c.iff).toEqual({ mode3: '4201', ident: true })
  })
})

describe('low fuel and Winchester', () => {
  it('says low fuel under the threshold only', () => {
    expect(fuelLow(0.19, 20)).toBe(true)
    expect(fuelLow(0.2, 20)).toBe(false)
    expect(fuelLow(undefined, 20)).toBe(false)
  })

  it('says Winchester once the missiles it carried are gone, never for a bomber', () => {
    const seen = new Set<string>()
    expect(winchester(contact({ weapons: [{ name: 'AIM-9', count: 2, kind: 'missile' }] }), seen)).toBe(false)
    expect(winchester(contact({ weapons: [{ name: 'GBU-12', count: 2, kind: 'bomb' }] }), seen)).toBe(true)
    expect(winchester(contact({ id: 'bomber', weapons: [] }), seen)).toBe(false)
    expect(winchester(contact({ id: 'unknown' }), seen)).toBe(false)
  })
})

describe('BRAA and the bullseye', () => {
  const sitac = {
    player_side: 'red',
    bullseye: { blue: { latitude: 0, longitude: 0 }, red: { latitude: 42, longitude: 42 } },
    zones: [
      { name: 'Kutaisi', lat: 42.176, lon: 42.482, weather: { wind_from_true: 270, wind_from_mag: 263 } },
      { name: 'Senaki', lat: 42.24, lon: 42.05, weather: { wind_from_true: 5, wind_from_mag: 357 } },
      { name: 'Calm', lat: 42, lon: 41, weather: { calm: true, wind_from_true: 0, wind_from_mag: 90 } },
    ],
    weather: { wind_from_true: 100, wind_from_mag: 50 },
  } as unknown as CampaignSitac

  it('takes the variation from the airfields, across north, the mission weather without them', () => {
    expect(magneticVariation(sitac)).toBeCloseTo(7.5, 6)
    expect(magneticVariation({ weather: { wind_from_true: 100, wind_from_mag: 94 } })).toBe(6)
    expect(magneticVariation({})).toBeNull()
  })

  it('gives bearing, range, altitude and intercept under an hour', () => {
    const from = { pos: [42, 42] as LatLon, speed: 250, heading: 0 }
    const to = { pos: destination([42, 42], 0, 100000), altitude: 8000, heading: 180, speed: 250 }
    const r = braa(from, to, 7, false)
    expect(r.bearing).toBeCloseTo(0, 3)
    expect(r.range).toBeCloseTo(100000, -1)
    expect(r.altitude).toBe(8000)
    expect(r.intercept).toBeCloseTo(200, 0)
    expect(braa(from, to, 7, true).bearing).toBeCloseTo(353, 3)
    expect(braa({ pos: [42, 42] }, to, null, true).intercept).toBeNull()
  })

  it('gives no intercept to a faster target running away, nor past an hour', () => {
    const from = { pos: [42, 42] as LatLon, speed: 200 }
    expect(interceptSeconds(from, { pos: destination([42, 42], 0, 10000), heading: 0, speed: 300 })).toBeNull()
    const slow = braa({ pos: [42, 42], speed: 10 }, { pos: destination([42, 42], 0, 100000) }, null, false)
    expect(slow.intercept).toBeNull()
  })

  it('reads the cursor from the players side bullseye', () => {
    const cursor = destination([42, 42], 37, 42 * 1852)
    expect(bullseyeReadout([42, 42], cursor, 'nm', null, false)).toBe('B 037/42 NM')
    expect(bullseyeReadout([42, 42], cursor, 'km', null, false)).toBe('B 037/78 km')
    expect(bullseyeReadout(null, cursor, 'nm', null, false)).toBeNull()
  })

  it('resolves the ends of a line, and dashes then drops a line whose contact left', () => {
    const contacts = [contact()]
    const places: ScopePlace[] = [{ ref: { kind: 'bullseye' }, pos: [42, 42], label: '' }]
    expect(resolveRef({ kind: 'bullseye' }, contacts, places)!.pos).toEqual([42, 42])
    const line = { id: 1, from: { kind: 'contact' as const, id: 'Viper-1-1' }, to: { kind: 'bullseye' as const }, lostAt: null }
    expect(ageBraaLines([line], contacts, places, 0)[0].lostAt).toBeNull()
    const lost = ageBraaLines([line], [], places, 1000)
    expect(lost[0].lostAt).toBe(1000)
    expect(ageBraaLines(lost, [], places, 30000)).toHaveLength(1)
    expect(ageBraaLines(lost, [], places, 61000)).toHaveLength(0)
    expect(ageBraaLines(lost, contacts, places, 30000)[0].lostAt).toBeNull()
  })
})

describe('BRAA on the ground', () => {
  const tank: ScopeRef = { kind: 'unit', id: 'enemy-1' }
  const note: ScopeRef = { kind: 'note', id: '7' }
  const viper: ScopeRef = { kind: 'contact', id: 'Viper-1-1' }
  const at = (ref: ScopeRef, pos: LatLon, over: Partial<ScopePlace> = {}): ScopePlace => ({ ref, pos, label: 'T-72B', ...over })
  const line = (to: ScopeRef) => ({ id: 1, from: viper, to, lostAt: null })

  it('follows a unit, keeps its line a minute once it is out of sight, and drops at once the line of a place deleted', () => {
    expect(resolveRef(tank, [], [at(tank, [1, 1])])!.pos).toEqual([1, 1])
    expect(resolveRef(tank, [], [at(tank, [2, 2])])!.pos).toEqual([2, 2])
    expect(ageBraaLines([line(tank)], [contact()], [], 5)[0].lostAt).toBe(5)
    expect(ageBraaLines([line(note)], [contact()], [], 5)).toEqual([])
  })

  it('gives no altitude for a place on the ground, and no intercept from one', () => {
    const jet = contact({ speed: 250, heading: 0, altitude: 6000 })
    const truck = at(tank, destination(KUTAISI, 0, 50_000), { speed: 10, heading: 180, ground: true })
    const out = braa(jet, truck, null, true)
    expect(out.altitude).toBeUndefined()
    expect(out.intercept).toBeCloseTo(192, 0)
    expect(braa(truck, jet, null, true)).toMatchObject({ altitude: 6000, intercept: null })
  })

  it('reads a short range to a tenth when an end is on the ground', () => {
    expect(formatRange(700, 'nm', true)).toBe('0.4 NM')
    expect(formatRange(700, 'nm')).toBe('0 NM')
    expect(formatRange(18_500, 'km', true)).toBe('19 km')
  })

  it('takes the nearest symbol, and between two of nearly the same place the one drawn above', () => {
    const c = (ref: ScopeRef, distance: number) => ({ ref, distance })
    const zone: ScopeRef = { kind: 'zone', id: 'Kutaisi' }
    expect(nearestRef([c(zone, 4), c(tank, 20)], 30)!.ref).toEqual(zone)
    expect(nearestRef([c(zone, 4), c(tank, 7)], 30)!.ref).toEqual(tank)
    expect(nearestRef([c(zone, 4), c(tank, 7), c(viper, 8)], 30)!.ref).toEqual(viper)
    expect(nearestRef([c(tank, 31)], 30)).toBeNull()
  })

  it('names an end gone by the name it had, never by its DCS name', () => {
    expect(refLabel(tank, [], [at(tank, [1, 1])], 'Bullseye')).toBe('T-72B')
    expect(refLabel(tank, [], [], 'Bullseye', 'T-72B')).toBe('T-72B')
    expect(refLabel(tank, [], [], 'Bullseye')).toBe('?')
  })
})

describe('filters', () => {
  const air = { kind: 'aircraft' as const, side: 'red', altitude: 300, speed: 100 }

  it('shows everything by default', () => {
    expect(filterVerdict(air, DEFAULT_FILTERS)).toBe('show')
  })

  it('fades, or hides, what is out of a band or unticked', () => {
    const low = { ...DEFAULT_FILTERS, altitudeMin: 1000 }
    expect(filterVerdict(air, low)).toBe('fade')
    expect(filterVerdict(air, { ...low, mode: 'hidden' })).toBe('hide')
    expect(filterVerdict(air, { ...DEFAULT_FILTERS, sides: { blue: true, red: false } })).toBe('fade')
    expect(filterVerdict({ kind: 'ground', side: 'red', speed: 0 }, { ...DEFAULT_FILTERS, kinds: { ...DEFAULT_FILTERS.kinds, ground: false } })).toBe('fade')
  })

  it('lets a ground unit through an altitude band, and a value not carried through its band', () => {
    expect(filterVerdict({ kind: 'ground', side: 'red' }, { ...DEFAULT_FILTERS, altitudeMin: 1000 })).toBe('show')
    expect(filterVerdict({ kind: 'aircraft', side: 'red' }, { ...DEFAULT_FILTERS, speedMin: 50 })).toBe('show')
  })
})

describe('track list', () => {
  const list = [
    contact({ id: 'a', name: 'Zébulon', type: 'F-16C', altitude: 3000 }),
    contact({ id: 'b', name: 'alpha', type: 'Su-27', altitude: 9000 }),
    contact({ id: 'c', name: 'Mike', type: 'Mi-8', altitude: undefined }),
  ]

  it('searches name and type, accents and case ignored', () => {
    expect(searchContacts(list, 'zeb').map((c) => c.id)).toEqual(['a'])
    expect(searchContacts(list, 'su-').map((c) => c.id)).toEqual(['b'])
    expect(searchContacts(list, '  ')).toHaveLength(3)
  })

  it('sorts by a column, a contact without the value last', () => {
    expect(sortContacts(list, 'name', true, null).map((c) => c.id)).toEqual(['b', 'c', 'a'])
    expect(sortContacts(list, 'altitude', false, null).map((c) => c.id)).toEqual(['b', 'a', 'c'])
    expect(sortContacts(list, 'altitude', true, null).map((c) => c.id)).toEqual(['a', 'b', 'c'])
    expect(sortContacts(list, 'bullseye', true, null).map((c) => c.id)).toEqual(['a', 'b', 'c'])
  })

  it('follows until a pan, or until the contact leaves the feed', () => {
    const f = followAfter(null, { kind: 'follow', id: 'a' })
    expect(f).toBe('a')
    expect(followAfter(f, { kind: 'feed', ids: ['a', 'b'] })).toBe('a')
    expect(followAfter(f, { kind: 'feed', ids: ['b'] })).toBeNull()
    expect(followAfter(f, { kind: 'pan' })).toBeNull()
  })
})

describe('threat circles', () => {
  it('draws one circle per site, at its unit of widest reach', () => {
    const circles = threatCircles([
      { side: 'red', group: 'SA-6 Gori', pos: [1, 1], threat: 24000 },
      { side: 'red', group: 'SA-6 Gori', pos: [1.01, 1], threat: 3000 },
      { side: 'red', group: 'Tank', pos: [2, 2] },
      { side: 'blue', group: 'SA-6 Gori', pos: [3, 3], threat: 3000 },
    ])
    expect(circles).toEqual([
      { side: 'red', group: 'SA-6 Gori', pos: [1, 1], radius: 24000, opacity: 1 },
      { side: 'blue', group: 'SA-6 Gori', pos: [3, 3], radius: 3000, opacity: 1 },
    ])
  })

  it('is as faded as its unit, and stands at one still seen when the site has several of that reach', () => {
    const lost = { side: 'red', group: 'SA-6', pos: [1, 1] as LatLon, threat: 24000, opacity: 0.5 }
    expect(threatCircles([lost])[0].opacity).toBe(0.5)
    const [circle] = threatCircles([lost, { ...lost, pos: [1.01, 1], opacity: undefined }])
    expect(circle).toMatchObject({ pos: [1.01, 1], opacity: 1 })
  })
})

describe('braaLinesOf and refLabel (FEAT-SITAC-BRAA-ON-SHEET)', () => {
  const viper = { kind: 'contact', id: 'v' } as const
  const mig = { kind: 'contact', id: 'm' } as const
  const lines = [
    { id: 1, from: viper, to: mig, lostAt: null },
    { id: 2, from: { kind: 'bullseye' } as const, to: viper, lostAt: null },
    { id: 3, from: mig, to: { kind: 'zone', id: 'Kutaisi' } as const, lostAt: null },
  ]

  it("gives a contact the lines on either of its ends, with the other end and the line's direction", () => {
    expect(braaLinesOf(lines, 'v').map((l) => [l.line.id, l.other, l.outbound])).toEqual([
      [1, mig, true],
      [2, { kind: 'bullseye' }, false],
    ])
    expect(braaLinesOf(lines, 'x')).toEqual([])
  })

  it('names an end by its callsign, else its name, else the name it had once gone', () => {
    const contacts = [
      { id: 'v', name: 'Zip', callsign: 'Viper 1-1' },
      { id: 'm', name: 'Flanker CAP', callsign: null },
    ]
    expect(refLabel(viper, contacts, [], 'Bullseye')).toBe('Viper 1-1')
    expect(refLabel(mig, contacts, [], 'Bullseye')).toBe('Flanker CAP')
    expect(refLabel({ kind: 'contact', id: 'gone' }, contacts, [], 'Bullseye', 'Su-27')).toBe('Su-27')
    expect(refLabel({ kind: 'bullseye' }, contacts, [], 'Bullseye')).toBe('Bullseye')
  })
})

describe('the trail of a replay (FEAT-SITAC-REPLAY-LIVE-TOOLS 01)', () => {
  it('tells a seek or a step back from a play', () => {
    expect(trailJumped(null, 1000, 5)).toBe(true)
    expect(trailJumped(10_000, 11_000, 5)).toBe(false)
    // ×8: a draw every second of flight still plays
    expect(trailJumped(10_000, 18_000, 5)).toBe(false)
    expect(trailJumped(10_000, 9_000, 5)).toBe(true)
    expect(trailJumped(10_000, 25_000, 5)).toBe(true)
    // a long interval allows a longer step
    expect(trailJumped(10_000, 25_000, 10)).toBe(false)
  })

  it('samples the past of the trail, oldest first, without the moment shown', () => {
    expect(trailTimes(100_000, 20, 5)).toEqual([80_000, 85_000, 90_000, 95_000])
    expect(trailTimes(100_000, 0, 5)).toEqual([])
  })

  it("builds each contact's trail from the pictures it was in", () => {
    const trails = trailsFrom([
      { at: 1, contacts: [{ id: 'a', pos: [1, 1] }] },
      { at: 2, contacts: [{ id: 'a', pos: [2, 2] }, { id: 'b', pos: [5, 5] }] },
    ])
    expect(trails.get('a')).toEqual([{ at: 1, pos: [1, 1] }, { at: 2, pos: [2, 2] }])
    expect(trails.get('b')).toEqual([{ at: 2, pos: [5, 5] }])
  })
})

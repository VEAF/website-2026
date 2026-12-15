import { describe, expect, it } from 'vitest'
import type { CampaignZone } from '@/types/campaign'
import type { Airfield, AirfieldFile } from './airfields'
import type { Airspace, AirspaceFile } from './airspaces'
import { airspaceAirfields, heldAirfieldIds, nameWords, ownSideAirfields, ownSideAirspaces } from './ownSideAirspace'

const field = (id: number, name: string, lat: number, lon: number): Airfield => ({ id, name, lat, lon, parking: [] })
// a square of 0.2° around a point
const square = (lat: number, lon: number) =>
  [
    [lat - 0.1, lon - 0.1],
    [lat - 0.1, lon + 0.1],
    [lat + 0.1, lon + 0.1],
    [lat + 0.1, lon - 0.1],
  ] as [number, number][]
const zone = (name: string, type: Airspace['type'], polygon: [number, number][]): Airspace => ({
  name,
  type,
  class: null,
  floor: null,
  ceiling: null,
  frequencies: [],
  country: null,
  source: 'openaip',
  polygon,
})

const kutaisi = field(1, 'Kutaisi', 42.18, 42.48)
const tbilisi = field(2, 'Tbilisi-Lochini', 41.67, 44.95)
const sochi = field(3, 'Sochi-Adler', 43.44, 39.94)
const airfields = [kutaisi, tbilisi, sochi]

describe('nameWords', () => {
  it('keeps the place words, upper case and without accents', () => {
    expect(nameWords('Tbilisi-Lochini')).toEqual(['TBILISI', 'LOCHINI'])
    expect(nameWords('GAZİPAŞA TMA')).toEqual(['GAZIPASA'])
    expect(nameWords('KUTAISI TMA 2')).toEqual(['KUTAISI'])
  })
})

describe('airspaceAirfields', () => {
  it('ties a CTR to the airfield inside it', () => {
    // GIVEN a CTR drawn around Kutaisi, under another name
    const ctr = zone('UGKO CTR', 'CTR', square(kutaisi.lat, kutaisi.lon))
    // WHEN / THEN
    expect(airspaceAirfields(ctr, airfields)).toEqual([kutaisi])
  })

  it('ties a TMA sector with no airfield inside to the airfield it names', () => {
    const tma = zone('KUTAISI TMA 7', 'TMA', square(41, 41))
    expect(airspaceAirfields(tma, airfields)).toEqual([kutaisi])
  })

  it('ties nothing to an airspace neither around nor naming a field', () => {
    expect(airspaceAirfields(zone('LCLK TMA 1', 'TMA', square(35, 33)), airfields)).toEqual([])
  })

  it('ties no hazard or reserved area to a field, even around one', () => {
    expect(airspaceAirfields(zone('UG R1', 'R', square(kutaisi.lat, kutaisi.lon)), airfields)).toEqual([])
    expect(airspaceAirfields(zone('KUTAISI TRA', 'TRA', square(41, 41)), airfields)).toEqual([])
  })
})

describe('heldAirfieldIds', () => {
  it('keeps the airfields under an airfield zone of the side', () => {
    // GIVEN Kutaisi blue, Sochi red, a blue FARP near Tbilisi that is not an airfield zone
    const zones: CampaignZone[] = [
      { name: 'Kutaisi', kind: 'airfield', owner: 'blue', lat: 42.181, lon: 42.481 },
      { name: 'Sochi', kind: 'airfield', owner: 'red', lat: 43.44, lon: 39.94 },
      { name: 'FARP', kind: 'farp', owner: 'blue', lat: 41.67, lon: 44.95 },
    ]
    // WHEN / THEN
    expect([...heldAirfieldIds(airfields, zones, 'blue')]).toEqual([1])
    expect([...heldAirfieldIds(airfields, zones, 'red')]).toEqual([3])
  })

  it('follows a capture: the same zone, its new owner', () => {
    const zones: CampaignZone[] = [{ name: 'Kutaisi', kind: 'airfield', owner: 'red', lat: 42.18, lon: 42.48 }]
    expect(heldAirfieldIds(airfields, zones, 'blue').size).toBe(0)
  })
})

describe('own side cut', () => {
  const airfieldFile: AirfieldFile = { theatre: 'Caucasus', airfields }
  const airspaceFile: AirspaceFile = {
    theatre: 'Caucasus',
    sources: {},
    airspaces: [
      zone('KUTAISI CTR', 'CTR', square(kutaisi.lat, kutaisi.lon)),
      zone('SOCHI 1 CTR', 'CTR', square(sochi.lat, sochi.lon)),
      zone('KUTAISI TMA 7', 'TMA', square(41, 41)),
      zone('UG R12', 'R', square(43.4, 39.9)),
      zone('UR P1', 'P', square(40, 40)),
      zone('UG D3', 'D', square(41.5, 41.5)),
      zone('GROZNY CTA', 'CTA', square(43.4, 45.7)),
      zone('UG TSA 1', 'TSA', square(42, 43)),
    ],
  }
  const held = new Set([kutaisi.id])

  it('keeps only the held airfields', () => {
    expect(ownSideAirfields(airfieldFile, held).airfields).toEqual([kutaisi])
  })

  it("keeps the held field's airspaces and the hazards, hides the enemy's and the untied ones", () => {
    const names = ownSideAirspaces(airspaceFile, airfields, held).airspaces.map((a) => a.name)
    expect(names).toEqual(['KUTAISI CTR', 'KUTAISI TMA 7', 'UG R12', 'UR P1', 'UG D3'])
  })

  it('keeps only the hazards for a side holding no airfield', () => {
    const names = ownSideAirspaces(airspaceFile, airfields, new Set()).airspaces.map((a) => a.name)
    expect(names).toEqual(['UG R12', 'UR P1', 'UG D3'])
  })
})

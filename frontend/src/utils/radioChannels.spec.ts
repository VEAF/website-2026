import { describe, expect, it } from 'vitest'
import type { RadioAirbase, RadioChannel, RadioPilot } from '@/types/radio'
import {
  airbaseNamed,
  channelAt,
  channelsFor,
  flightChannel,
  groupChannels,
  looseName,
  pilotNamed,
} from '@/utils/radioChannels'

function channel(name: string, freq: number, extra: Partial<RadioChannel> = {}): RadioChannel {
  return { side: 'blue', kind: 'support', name, title: name, freq_mhz: freq, modulation: 'AM', ...extra }
}

const MAGIC = channel('Magic', 282.2)
const OVERLORD = channel('Overlord', 251.5, { side: 'red' })
const GUARD = channel('Guard', 243, { side: 'all', kind: 'other' })
const ARCHER = channel('Archer', 390, { kind: 'flight' })
const ARCHER_VHF = channel('Archer', 120, { kind: 'flight' })
const ARCHER_2 = channel('Archer 2', 391, { kind: 'flight' })
const TANKER = channel('Arco', 40.5, { kind: 'tanker', modulation: 'FM' })

function pilot(id: string, name: string, coalition = 2): RadioPilot {
  return { id, name, coalition, unit: 'F-16C_50', radios: [] }
}

describe('channelsFor', () => {
  it('blue sees blue and all, red sees red and all, a spectator everything', () => {
    const all = [MAGIC, OVERLORD, GUARD]
    expect(channelsFor(all, 2)).toEqual([MAGIC, GUARD])
    expect(channelsFor(all, 1)).toEqual([OVERLORD, GUARD])
    expect(channelsFor(all, 0)).toEqual(all)
  })
})

describe('groupChannels', () => {
  it('groups by heading in a fixed order, an unknown kind under Autres, empty headings left out', () => {
    expect(groupChannels([ARCHER, TANKER, MAGIC, GUARD])).toEqual([
      { kind: 'support', label: 'Soutien', channels: [MAGIC] },
      { kind: 'flight', label: 'Patrouilles', channels: [ARCHER] },
      { kind: 'other', label: 'Autres', channels: [TANKER, GUARD] },
    ])
  })
})

describe('channelAt', () => {
  it('finds the channel of a frequency and modulation, within 500 Hz', () => {
    expect(channelAt([MAGIC, OVERLORD], 282.2004, 'AM')).toBe(MAGIC)
    expect(channelAt([MAGIC], 282.2, 'FM')).toBeNull()
    expect(channelAt([MAGIC], 282.21, 'AM')).toBeNull()
    expect(channelAt([MAGIC], null, 'AM')).toBeNull()
  })
})

describe('looseName', () => {
  it('ignores case, accents and punctuation', () => {
    expect(looseName('Abu al-Duhur')).toBe(looseName('ABU AL DUHUR'))
    expect(looseName('Kobuléti')).toBe('kobuleti')
  })
})

describe('airbaseNamed', () => {
  const base = (name: string): RadioAirbase => ({ name, code: null, coalition: 2, vhf_mhz: [131] })
  const airbases = [base('Abu al-Duhur'), base('Senaki-Kolkhi'), base('Kutaisi'), base('Hama')]

  it("finds the campaign zone's airfield by its DCS name, loosely", () => {
    expect(airbaseNamed(airbases, 'Abu al-Duhur')?.name).toBe('Abu al-Duhur')
    expect(airbaseNamed(airbases, 'abu al duhur')?.name).toBe('Abu al-Duhur')
  })

  it('falls back on the one airbase whose name starts with the zone', () => {
    expect(airbaseNamed(airbases, 'Senaki')?.name).toBe('Senaki-Kolkhi')
    expect(airbaseNamed([base('Hama'), base('Hamadan')], 'Ham')).toBeNull()
    expect(airbaseNamed(airbases, 'Incirlik')).toBeNull()
    expect(airbaseNamed(airbases, '  ')).toBeNull()
  })
})

describe('pilotNamed', () => {
  it("links the map's player to the SRS pilot of that name", () => {
    expect(pilotNamed([pilot('a', 'Zip'), pilot('b', 'Mitch')], 'zip')?.id).toBe('a')
    expect(pilotNamed([pilot('a', 'Zip')], 'Bob')).toBeNull()
  })

  it('two pilots of that name: the one of the aircraft side, else none', () => {
    const twins = [pilot('a', 'Zip', 2), pilot('b', 'Zip', 1)]
    expect(pilotNamed(twins, 'Zip', 'red')?.id).toBe('b')
    expect(pilotNamed(twins, 'Zip')).toBeNull()
  })
})

describe('flightChannel', () => {
  const channels = [MAGIC, ARCHER_VHF, ARCHER, ARCHER_2]

  it("takes the UHF of the flight that opens the unit's name, the longest name first", () => {
    expect(flightChannel(channels, 'Archer 1-1')).toBe(ARCHER)
    expect(flightChannel(channels, 'Archer-1')).toBe(ARCHER)
    expect(flightChannel(channels, 'archer 2-1')).toBe(ARCHER_2)
  })

  it('needs a whole word, and a flight channel on UHF', () => {
    expect(flightChannel(channels, 'Archery 1')).toBeNull()
    expect(flightChannel([ARCHER_VHF], 'Archer 1-1')).toBeNull()
    expect(flightChannel(channels, 'Magic 1')).toBeNull()
    expect(flightChannel(channels, null)).toBeNull()
  })

  it("takes a channel of the aircraft's side, or of every side", () => {
    const viper = channel('Viper', 300, { kind: 'flight', side: 'red' })
    const common = channel('Viper', 301, { kind: 'flight', side: 'all' })
    expect(flightChannel([ARCHER, viper], 'Viper 1-1', 'blue')).toBeNull()
    expect(flightChannel([ARCHER, viper], 'Viper 1-1', 'red')).toBe(viper)
    expect(flightChannel([viper, common], 'Viper 1-1', 'blue')).toBe(common)
    expect(flightChannel([ARCHER, viper], 'Viper 1-1')).toBe(viper)
  })
})

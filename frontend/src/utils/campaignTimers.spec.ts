// The time left on a zone's campaign timers (FEAT-CAMPAIGN-REX-FEEDBACK-2026-12-12 08): the end times VMCT writes, on the
// clock of the block's `updated`, told in the zone popup in the words of the mission's situation.
import { describe, expect, it } from 'vitest'
import { hasTimers, missionNow, timeLeftText, zoneTimerLines } from '@/utils/campaignTimers'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { CampaignZone } from '@/types/campaign'

const fr = useCampaignMessages('fr').t
const en = useCampaignMessages('en').t

const ZONE: CampaignZone = { name: 'Senaki', lat: 42.2, lon: 42.0 }

describe('missionNow', () => {
  it('adds the age of the save when read and the time since, while the mission runs', () => {
    // GIVEN a save 30 s old when read, 10 s ago
    const clock = { ageSeconds: 30, fetchedAt: 1_000_000, running: true }

    // WHEN / THEN
    expect(missionNow(4000, clock, 1_010_000)).toBe(4040)
  })

  it('stays at the save time while the mission is stopped or paused: its clock did not run', () => {
    expect(missionNow(4000, { ageSeconds: 600, fetchedAt: 1_000_000, running: false }, 1_900_000)).toBe(4000)
    expect(missionNow(4000, {}, 1_900_000)).toBe(4000)
  })

  it('knows no time without `updated`', () => {
    expect(missionNow(undefined, { running: true }, 0)).toBeNull()
  })

  it('never goes back in time on a clock that lags or a negative age', () => {
    expect(missionNow(4000, { ageSeconds: -5, fetchedAt: 2_000, running: true }, 1_000)).toBe(4000)
  })
})

describe('timeLeftText', () => {
  it('writes the time left as the mission does', () => {
    expect(timeLeftText(270)).toBe('4 min 30 s')
    expect(timeLeftText(480)).toBe('8 min')
    expect(timeLeftText(45)).toBe('45 s')
    expect(timeLeftText(99.2)).toBe('1 min 40 s') // rounded up, like the mission's math.ceil
    expect(timeLeftText(-12)).toBe('0 s')
  })
})

describe('zoneTimerLines', () => {
  it('tells nothing on a zone with no timer', () => {
    expect(hasTimers(ZONE)).toBe(false)
    expect(zoneTimerLines(ZONE, 4000, fr)).toEqual([])
  })

  it('tells a capture and a depot rebuilt, in French and in English', () => {
    // GIVEN a capture ending in 100 s and a depot rebuilt in 23 min
    const zone = { ...ZONE, capture_ends: 4100, rebuilt_at: 4000 + 23 * 60, rebuild_kind: 'depot' as const }

    // WHEN / THEN
    expect(hasTimers(zone)).toBe(true)
    expect(zoneTimerLines(zone, 4000, fr)).toEqual(['Prise dans 1 min 40 s', 'Dépôt reconstruit dans 23 min'])
    expect(zoneTimerLines(zone, 4000, en)).toEqual(['Taken in 1 min 40 s', 'Depot rebuilt in 23 min'])
  })

  it('tells a factory building rebuildable, and ignores a rebuild of an unknown kind', () => {
    const factory = { ...ZONE, rebuilt_at: 4720, rebuild_kind: 'factory' as const }
    expect(zoneTimerLines(factory, 4000, fr)).toEqual(["Un bâtiment de l'usine reconstructible dans 12 min"])
    expect(zoneTimerLines({ ...ZONE, rebuilt_at: 4720 } as CampaignZone, 4000, fr)).toEqual([])
  })

  it('tells each assault convoy announced, with its side and its zone of departure', () => {
    const zone = { ...ZONE, assaults: [{ side: 'red', from: 'Sukhumi', at: 4360 }] }
    expect(zoneTimerLines(zone, 4000, fr)).toEqual(["Colonne d'assaut du camp rouge au départ de Sukhumi dans 6 min"])
    expect(zoneTimerLines(zone, 4000, en)).toEqual(['Red assault convoy leaves Sukhumi in 6 min'])
  })

  it('tells a sortie given up, a convoy in its own words and another kind in general ones', () => {
    const zone = {
      ...ZONE,
      bans: [
        { kind: 'convoy', side: 'red', ends: 4600 },
        { kind: 'cap', side: 'blue', ends: 4030 },
      ],
    }
    expect(zoneTimerLines(zone, 4000, fr)).toEqual([
      'Convois du camp rouge vers la zone suspendus, reprise dans 10 min',
      'Sorties « cap » du camp bleu suspendues, reprise dans 30 s',
    ])
  })

  it('counts down with the mission time, and stops at 0 s past the end', () => {
    const zone = { ...ZONE, capture_ends: 4100 }
    expect(zoneTimerLines(zone, 4090, fr)).toEqual(['Prise dans 10 s'])
    expect(zoneTimerLines(zone, 4200, fr)).toEqual(['Prise dans 0 s'])
  })

  it('skips malformed entries rather than failing the popup', () => {
    const zone = { ...ZONE, capture_ends: 'soon', assaults: [null, { side: 'red' }], bans: 'x' } as unknown as CampaignZone
    expect(zoneTimerLines(zone, 4000, fr)).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { formatDay, formatDayTime, formatStorageSize, parseRoleList, shortMissionName, slugify } from './format'

describe('parseRoleList', () => {
  it('trims names and drops empty and duplicate ones', () => {
    expect(parseRoleList(' Admin serveurs, Bureau,, Admin serveurs ,')).toEqual(['Admin serveurs', 'Bureau'])
  })

  it('returns an empty list for an empty input', () => {
    expect(parseRoleList('   ')).toEqual([])
  })
})

describe('formatDay and formatDayTime', () => {
  const evening = new Date(2026, 11, 7, 19, 5).toISOString()

  it('write a date as the French do', () => {
    expect(formatDay(evening)).toBe('07/12/2026')
    expect(formatDayTime(evening)).toBe('07/12/2026 19:05')
  })

  it('write a dash without a date', () => {
    expect(formatDay(null)).toBe('-')
    expect(formatDayTime(null)).toBe('-')
  })
})

describe('formatStorageSize', () => {
  it.each([
    [0, '0 o'],
    [850, '850 o'],
    [1536, '1.5 Ko'],
    [5 * 1024 * 1024, '5.0 Mo'],
    [3 * 1024 ** 3, '3.0 Go'],
  ])('%d bytes read %s', (bytes, text) => {
    expect(formatStorageSize(bytes)).toBe(text)
  })
})

describe('slugify', () => {
  it('leaves out accents, capitals and signs, also at both ends', () => {
    expect(slugify('  Équipe n° 1 (été) ')).toBe('equipe-n-1-ete')
    expect(slugify('F/A-18C Hornet!', '_')).toBe('f_a_18c_hornet')
    expect(slugify('!!!')).toBe('')
  })
})

describe('shortMissionName', () => {
  it('leaves out the ICAO code at the end', () => {
    expect(shortMissionName('Open_Training_Caucasus ICAO UGKO')).toBe('Open Training Caucasus')
  })
})

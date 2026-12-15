import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearUnitNameCache, loadUnitNames, typeLabel, typeText, unitName, type UnitNameFile } from './unitNames'
import { unitNameEn, unitNameFr } from '@/composables/campaignUnitNameMessages'

const translator = (dictionary: Record<string, string>) => (key: string, _params?: Record<string, string | number>, fallback?: string) =>
  dictionary[key] ?? fallback ?? key
const fr = translator(unitNameFr)
const en = translator(unitNameEn)

// the file the site serves, as VMCT's `veaf-build nato-names` wrote it
const SHIPPED = JSON.parse(readFileSync(resolve(__dirname, '../../public/units/nato-names.json'), 'utf-8')) as UnitNameFile

describe('loadUnitNames', () => {
  beforeEach(() => clearUnitNameCache())

  it('fetches the file once and keeps it', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(SHIPPED) })
    expect(await loadUnitNames(fetcher)).toEqual(SHIPPED)
    expect(await loadUnitNames(fetcher)).toEqual(SHIPPED)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith('/units/nato-names.json')
  })

  it('gives null when the site has no file, a file of another shape, or the network fails', async () => {
    expect(await loadUnitNames(vi.fn().mockResolvedValue({ ok: false }))).toBeNull()
    clearUnitNameCache()
    expect(await loadUnitNames(vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ airfields: [] }) }))).toBeNull()
    clearUnitNameCache()
    expect(await loadUnitNames(vi.fn().mockRejectedValue(new Error('offline')))).toBeNull()
  })
})

describe('the shipped file', () => {
  it('names a Buk launcher the SA-11 Gadfly', () => {
    expect(unitName('SA-11 Buk LN 9A310M1', SHIPPED)).toEqual({ name: 'SA-11 Gadfly', nato: true, role: 'launcher', radar: 'Fire Dome' })
  })

  it('keeps the usual name of a western system', () => {
    expect(unitName('Hawk tr', SHIPPED)).toEqual({ name: 'Hawk', nato: false, role: 'track-radar' })
  })

  it('has a translated role for every role it uses', () => {
    const roles = new Set(Object.values(SHIPPED.units).flatMap((u) => (u.role ? [u.role] : [])))
    for (const role of roles) {
      expect(unitNameFr).toHaveProperty(`unitRole.${role}`)
      expect(unitNameEn).toHaveProperty(`unitRole.${role}`)
    }
  })
})

describe('unitName', () => {
  it('gives null for a type the file does not know, an empty type, or no file', () => {
    expect(unitName('F-16C_50', SHIPPED)).toBeNull()
    expect(unitName('', SHIPPED)).toBeNull()
    expect(unitName(undefined, SHIPPED)).toBeNull()
    expect(unitName('SA-11 Buk LN 9A310M1', null)).toBeNull()
  })

  it('does not take an inherited property for a type', () => {
    expect(unitName('constructor', SHIPPED)).toBeNull()
    expect(unitName('__proto__', SHIPPED)).toBeNull()
  })
})

describe('typeLabel', () => {
  it('puts the NATO name first and the role, radar and DCS type after it', () => {
    expect(typeLabel('SA-11 Buk LN 9A310M1', SHIPPED, fr)).toEqual({
      name: 'SA-11 Gadfly',
      note: 'lanceur · Fire Dome · SA-11 Buk LN 9A310M1',
    })
    expect(typeLabel('SA-11 Buk SR 9S18M1', SHIPPED, en)).toEqual({
      name: 'SA-11 Gadfly',
      note: 'search radar · Snow Drift · SA-11 Buk SR 9S18M1',
    })
  })

  it('gives a self-contained system its DCS type alone after its name', () => {
    expect(typeLabel('Tor 9A331', SHIPPED, fr)).toEqual({ name: 'SA-15 Gauntlet', note: 'Tor 9A331' })
  })

  it('names an unknown type by its DCS type, with no note', () => {
    expect(typeLabel('T-72B', SHIPPED, fr)).toEqual({ name: 'T-72B', note: '' })
    expect(typeLabel('SA-11 Buk LN 9A310M1', null, fr)).toEqual({ name: 'SA-11 Buk LN 9A310M1', note: '' })
    expect(typeLabel(undefined, SHIPPED, fr)).toEqual({ name: '', note: '' })
  })
})

describe('typeText', () => {
  it('writes the NATO name with the DCS type in brackets, and an unknown type as it is', () => {
    expect(typeText('Kub 2P25 ln', SHIPPED)).toBe('SA-6 Gainful (Kub 2P25 ln)')
    expect(typeText('F-16C_50', SHIPPED)).toBe('F-16C_50')
    expect(typeText(undefined, SHIPPED)).toBe('')
  })
})

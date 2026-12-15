import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RADIO_PTT_KEY, pttKeyConflict, radioOfKey, readRadioPttKeys } from './pttKeys'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

describe('the push-to-talk keys (FEAT-WEB-RADIO-PTT-PER-RADIO)', () => {
  beforeEach(() => localStorage.clear())

  it('reads no radio key when nothing (or garbage) is kept', () => {
    expect(readRadioPttKeys()).toEqual(Array(10).fill(null))
    localStorage.setItem(RADIO_PTT_KEY, '{not json')
    expect(readRadioPttKeys()).toEqual(Array(10).fill(null))
    localStorage.setItem(RADIO_PTT_KEY, JSON.stringify(['KeyA', 3, 'Digit2', 'KeyA', 'KeyD']))
    // a number, a digit key and a key already used by an earlier radio are none
    expect(readRadioPttKeys().slice(0, 5)).toEqual(['KeyA', null, null, null, 'KeyD'])
  })

  it('refuses a key with its use, and lets a radio keep its own', () => {
    const keys = [null, 'KeyB']
    expect(pttKeyConflict('KeyB', 'Space', keys, 0)).toBe('La touche B est déjà prise (parler sur la radio 2).')
    expect(pttKeyConflict('KeyB', 'Space', keys, 1)).toBeNull()
    expect(pttKeyConflict('Space', 'Space', keys, 0)).toBe('La touche Espace est déjà prise (parler sur la radio choisie).')
    expect(pttKeyConflict('KeyB', 'Space', keys, null)).toContain('radio 2')
    expect(pttKeyConflict('Escape', 'Space', keys, 0)).toContain('1 à 0')
  })

  it('finds the radio of a key among the radios there are', () => {
    expect(radioOfKey('KeyB', [null, 'KeyB'], 2)).toBe(1)
    expect(radioOfKey('KeyB', [null, 'KeyB'], 1)).toBeNull()
    expect(radioOfKey('KeyZ', [null, 'KeyB'], 2)).toBeNull()
  })
})

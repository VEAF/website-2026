import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RADIO_COLOURS, RADIO_COLOURS_KEY, readRadioColours, withoutRadio, writeRadioColours } from './radioColours'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

describe('the radios colours (FEAT-SITAC-CARD-CONTENT 03)', () => {
  beforeEach(() => store.clear())

  it('has ten colours, all different, none red nor blue, and radio 1 keeps the green', () => {
    expect(RADIO_COLOURS).toHaveLength(10)
    expect(new Set(RADIO_COLOURS.map((c) => c.hex)).size).toBe(10)
    for (const c of RADIO_COLOURS) {
      const [r, g, b] = c.rgb.split(',').map(Number)
      // red: red three times the green and the blue (orange is not); blue: blue well above the others
      expect(r > 3 * g && r > 3 * b, c.id).toBe(false)
      expect(b > 1.6 * r && b > 1.3 * g, c.id).toBe(false)
    }
    expect(RADIO_COLOURS[0].rgb).toBe('34, 197, 94')
  })

  it('gives each radio its own colour by default', () => {
    expect(readRadioColours()).toEqual(RADIO_COLOURS.map((c) => c.id))
  })

  it('keeps a chosen colour after a reload', () => {
    const colours = readRadioColours()
    colours[1] = 'pink'
    writeRadioColours(colours)
    expect(readRadioColours()[1]).toBe('pink')
  })

  it('gives the default for a stored value it does not know', () => {
    store.set(RADIO_COLOURS_KEY, JSON.stringify(['red', 3, 'cyan']))
    expect(readRadioColours().slice(0, 3)).toEqual(['green', 'orange', 'cyan'])
    store.set(RADIO_COLOURS_KEY, '{not json')
    expect(readRadioColours()).toEqual(RADIO_COLOURS.map((c) => c.id))
  })

  it('moves the colours up with the radios when one is removed, the removed colour last', () => {
    expect(withoutRadio(['green', 'orange', 'purple', 'cyan'], 1, 'orange')).toEqual(['green', 'purple', 'cyan', 'orange'])
  })
})

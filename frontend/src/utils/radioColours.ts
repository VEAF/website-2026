// One colour per radio of the live radio (VMCT FEAT-SITAC-CARD-CONTENT 03): shown beside the radio's name, on its
// frame while it receives, and on the map's pilot who talks on it. A fixed palette of ten, one per possible radio,
// without red nor blue (the two sides' colours; red is also the guard's, an alarm whatever the radio). Kept in the
// browser by radio number, beside the push-to-talk keys (`pttKeys.ts`).
import { MAX_RADIO_KEYS } from '@/utils/pttKeys'

export const RADIO_COLOURS_KEY = 'veaf.liveRadio.colours'

export interface RadioColour {
  id: string
  name: string // as the user reads it, in French like the radio page
  hex: string
  rgb: string // the same as « r, g, b », for the map's halo
}

// told apart on the map's light and dark base maps; radio 1 keeps the green the pilot who talks had before
export const RADIO_COLOURS: readonly RadioColour[] = [
  { id: 'green', name: 'Vert', hex: '#22c55e', rgb: '34, 197, 94' },
  { id: 'orange', name: 'Orange', hex: '#f97316', rgb: '249, 115, 22' },
  { id: 'purple', name: 'Violet', hex: '#a855f7', rgb: '168, 85, 247' },
  { id: 'cyan', name: 'Cyan', hex: '#06b6d4', rgb: '6, 182, 212' },
  { id: 'yellow', name: 'Jaune', hex: '#eab308', rgb: '234, 179, 8' },
  { id: 'pink', name: 'Rose', hex: '#ec4899', rgb: '236, 72, 153' },
  { id: 'lime', name: 'Vert clair', hex: '#84cc16', rgb: '132, 204, 22' },
  { id: 'brown', name: 'Marron', hex: '#a16207', rgb: '161, 98, 7' },
  { id: 'teal', name: 'Sarcelle', hex: '#0d9488', rgb: '13, 148, 136' },
  { id: 'grey', name: 'Gris', hex: '#78716c', rgb: '120, 113, 108' },
]

// the guard's, whatever the radio
export const GUARD_RGB = '220, 38, 38'

const BY_ID = new Map(RADIO_COLOURS.map((c) => [c.id, c]))

/** A colour by its id; an unknown one is radio 1's green. */
export function radioColour(id: string | null | undefined): RadioColour {
  return (id && BY_ID.get(id)) || RADIO_COLOURS[0]
}

/** The radios' colours kept in the browser, MAX_RADIO_KEYS long: radio n starts with the palette's n-th colour, and a
 * stored value that is not a colour of the palette gives that default. */
export function readRadioColours(): string[] {
  const colours = RADIO_COLOURS.slice(0, MAX_RADIO_KEYS).map((c) => c.id)
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RADIO_COLOURS_KEY) ?? '[]')
    if (Array.isArray(stored))
      stored.slice(0, MAX_RADIO_KEYS).forEach((id, i) => {
        if (typeof id === 'string' && BY_ID.has(id)) colours[i] = id
      })
  } catch {
    // unreadable: the defaults
  }
  return colours
}

export function writeRadioColours(colours: readonly string[]) {
  try {
    localStorage.setItem(RADIO_COLOURS_KEY, JSON.stringify(colours))
  } catch {
    // Private browsing or storage full: the choice lasts for the page only
  }
}

/** The list once radio `index` is removed: the radios after it keep their colour as they move up, and the removed
 * radio's colour goes to the end, for a radio added later. */
export function withoutRadio<T>(list: readonly T[], index: number, last: T): T[] {
  const next = [...list]
  next.splice(index, 1)
  next.push(last)
  return next
}

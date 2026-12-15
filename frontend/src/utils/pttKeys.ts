// The push-to-talk keys of the live radio (VMCT FEAT-WEB-RADIO-PTT-PER-RADIO): the global key, which talks on the
// selected radio (Space unless the user chose another), and one key per radio, none by default, which talks on its
// radio whatever radio is selected. Kept in the browser: the global key under its old name, the radios' keys as a
// list beside it. Two keys held at once: the first one talks, the second is ignored until the first is released.

// The radios' keys (`KeyboardEvent.code`, or null), radio 1 first
export const RADIO_PTT_KEY = 'veaf.liveRadio.pttRadios'
// as many keys as SRS has radios
export const MAX_RADIO_KEYS = 10

// Keys push-to-talk may not take: 1 to 0 select the radios, Escape leaves the map tools, Tab moves the focus, the
// system key opens the system's menus
export function validPttKey(code: string): boolean {
  return !!code && !/^Digit\d$/.test(code) && !['Escape', 'Tab', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight'].includes(code)
}

const KEY_NAMES: Record<string, string> = {
  Space: 'Espace',
  ShiftLeft: 'Maj gauche',
  ShiftRight: 'Maj droite',
  ControlLeft: 'Ctrl gauche',
  ControlRight: 'Ctrl droite',
  AltLeft: 'Alt',
  AltRight: 'Alt Gr',
  CapsLock: 'Verr. maj',
  Enter: 'Entrée',
  Backspace: 'Retour arrière',
  Insert: 'Inser',
  Delete: 'Suppr',
  Home: 'Début',
  End: 'Fin',
  PageUp: 'Page préc.',
  PageDown: 'Page suiv.',
  ArrowUp: 'Flèche haut',
  ArrowDown: 'Flèche bas',
  ArrowLeft: 'Flèche gauche',
  ArrowRight: 'Flèche droite',
  Backquote: '²',
}

// A key's name as the user reads it on the keyboard (`KeyA` is A, `Numpad5` is "Pavé num. 5")
export function keyLabel(code: string): string {
  if (KEY_NAMES[code]) return KEY_NAMES[code]
  const m = /^(?:Key|Digit)(.)$/.exec(code)
  if (m) return m[1]
  if (code.startsWith('Numpad')) return `Pavé num. ${code.slice(6)}`
  return code
}

/** Why `code` may not become a push-to-talk key, or null when it may. `radio` is the radio it is for (0 for radio 1),
 * null for the global key: a key keeps one use, the global key's or one radio's. */
export function pttKeyConflict(code: string, globalKey: string, radioKeys: readonly (string | null)[], radio: number | null): string | null {
  const name = keyLabel(code)
  if (!validPttKey(code)) return `La touche ${name} est déjà prise (1 à 0 : choix de la radio).`
  if (radio !== null && code === globalKey) return `La touche ${name} est déjà prise (parler sur la radio choisie).`
  const other = radioKeys.findIndex((key, i) => key === code && i !== radio)
  if (other >= 0) return `La touche ${name} est déjà prise (parler sur la radio ${other + 1}).`
  return null
}

/** The radios' keys kept in the browser, MAX_RADIO_KEYS long; a key not valid (or not text) is none. */
export function readRadioPttKeys(): (string | null)[] {
  const keys: (string | null)[] = Array(MAX_RADIO_KEYS).fill(null)
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RADIO_PTT_KEY) ?? '[]')
    if (Array.isArray(stored))
      stored.slice(0, MAX_RADIO_KEYS).forEach((key, i) => {
        if (typeof key === 'string' && validPttKey(key) && !keys.includes(key)) keys[i] = key
      })
  } catch {
    // unreadable: no radio key
  }
  return keys
}

export function writeRadioPttKeys(keys: readonly (string | null)[]) {
  try {
    localStorage.setItem(RADIO_PTT_KEY, JSON.stringify(keys))
  } catch {
    // Private browsing or storage full: the choice lasts for the page only
  }
}

/** The radio whose key `code` is, among the first `count` radios, or null. */
export function radioOfKey(code: string, radioKeys: readonly (string | null)[], count: number): number | null {
  const i = radioKeys.indexOf(code)
  return i >= 0 && i < count ? i : null
}

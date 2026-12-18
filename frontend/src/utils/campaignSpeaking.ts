// The pilots of the map who are talking on the radio now (#270): the live radio knows the speaker's SRS name per
// radio, the map draws `CampaignPlayer.playerName`. The SRS name is usually the DCS name, but the SRS client lets
// the user change it: exact match first, then case and spaces at the edges ignored. No match, nothing highlighted.
// Each radio has its colour (VMCT FEAT-SITAC-CARD-CONTENT 03): the pilot takes the colour of the radio that hears him.
import { GUARD_RGB, radioColour } from '@/utils/radioColours'

export interface Speaker {
  name: string
  // heard on the guard frequency (red under the radio)
  guard: boolean
  // the palette id of the radio that hears him; none: radio 1's
  colour?: string
}

/** How a pilot who talks is drawn: red on the guard, else one ring per radio's colour, two at most. */
export interface Speaking {
  guard: boolean
  colours: string[] // palette ids, in the speakers' order (the lowest radio numbers first)
}

// heard on more radios than this, the rings past it are not drawn
export const MAX_RINGS = 2

const norm = (name: string) => name.trim().toLowerCase()

/** Player name -> how he is drawn, for each pilot whose name matches a speaker. `speakers` come radio 1 first. */
export function speakingPlayers(playerNames: string[], speakers: Speaker[]): Map<string, Speaking> {
  const result = new Map<string, Speaking>()
  for (const s of speakers) {
    let hits = playerNames.filter((p) => p === s.name)
    if (!hits.length && norm(s.name)) hits = playerNames.filter((p) => norm(p) === norm(s.name))
    const colour = radioColour(s.colour).id
    for (const p of hits) {
      const seen = result.get(p) ?? { guard: false, colours: [] }
      if (!seen.colours.includes(colour) && seen.colours.length < MAX_RINGS) seen.colours.push(colour)
      result.set(p, { guard: seen.guard || s.guard, colours: seen.colours })
    }
  }
  return result
}

/** The two « r, g, b » colours of the halo of a pilot who talks (the same twice for one radio), or null when silent. */
export function haloColours(speaking: Speaking | undefined): [string, string] | null {
  if (!speaking) return null
  if (speaking.guard) return [GUARD_RGB, GUARD_RGB]
  const [first, second] = speaking.colours.map((id) => radioColour(id).rgb)
  return [first, second ?? first]
}

/** Lights a marker's element for a pilot who talks, or puts it out: the classes and the two colours of its halo. */
export function applyHalo(el: HTMLElement, speaking: Speaking | undefined) {
  const colours = haloColours(speaking)
  el.classList.toggle('campaign-speaking', !!colours)
  el.classList.toggle('campaign-speaking-guard', !!speaking?.guard)
  if (!colours) return
  // written only when they change: the radio ticks every 400 ms
  if (el.style.getPropertyValue('--speaking') !== colours[0]) el.style.setProperty('--speaking', colours[0])
  if (el.style.getPropertyValue('--speaking-2') !== colours[1]) el.style.setProperty('--speaking-2', colours[1])
}

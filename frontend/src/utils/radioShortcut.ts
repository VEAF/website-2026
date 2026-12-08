// The campaign map's radio shortcuts: an object of the map (an airfield, an aircraft, a support aircraft) tunes the
// live radio. The user asks for it with the "Radio" button of the object's panel, only while the radio listens to
// the campaign's server: a click on the map itself keeps selecting, as before.
import type { LiveRadio } from '@/composables/useSharedLiveRadio'
import { airbaseNamed, channelAt, flightChannel, pilotNamed } from '@/utils/radioChannels'

export type MapRadioTarget =
  | { kind: 'airfield'; name: string }
  // `unitName`: the unit's name, in the game master's live feed only; `side`: blue or red
  | { kind: 'aircraft'; player: string; unitName?: string | null; side?: string | null }
  | { kind: 'support'; name: string; frequency: number }

export interface RadioShortcutResult {
  ok: boolean
  message: string
}

type Live = Pick<
  LiveRadio,
  'state' | 'selected' | 'txRadio' | 'airbases' | 'channels' | 'pilots' | 'follow' | 'setRadio'
>

function tuneSelected(live: Live, freq: number, modulation: 'AM' | 'FM', what: string): RadioShortcutResult {
  const index = live.selected.value
  if (live.txRadio.value !== null)
    return { ok: false, message: 'La radio est en émission : réessayez une fois la touche relâchée.' }
  if (!live.setRadio(index, freq, modulation))
    return { ok: false, message: "La radio n'a pas pu être réglée : vérifiez qu'elle est connectée." }
  return { ok: true, message: `Radio ${index + 1} : ${what}, ${freq.toFixed(3)} ${modulation}.` }
}

/** What the "Radio" button of an object does; the message says what was done, or why nothing was. */
export function applyRadioTarget(live: Live, target: MapRadioTarget): RadioShortcutResult {
  if (live.state.value !== 'live') return { ok: false, message: "La radio n'est pas connectée." }

  if (target.kind === 'airfield') {
    const airbase = airbaseNamed(live.airbases.value, target.name)
    if (airbase?.vhf_mhz.length) return tuneSelected(live, airbase.vhf_mhz[0], 'AM', `${airbase.name} (VHF)`)
    return { ok: false, message: `Pas de fréquence VHF connue pour ${target.name} dans la mission en cours.` }
  }

  if (target.kind === 'support') {
    // the mission's channel on that frequency, for its modulation and its name
    const named = channelAt(live.channels.value, target.frequency, 'AM') ?? channelAt(live.channels.value, target.frequency, 'FM')
    return tuneSelected(live, target.frequency, named?.modulation ?? 'AM', named?.name ?? target.name)
  }

  const pilot = pilotNamed(live.pilots.value, target.player, target.side)
  if (pilot) {
    live.follow(pilot.id)
    return { ok: true, message: `Les radios suivent ${pilot.name}.` }
  }
  const flight = flightChannel(live.channels.value, target.unitName)
  if (flight) return tuneSelected(live, flight.freq_mhz, flight.modulation, `patrouille ${flight.name}`)
  return {
    ok: false,
    message: `${target.player} n'est pas dans SRS, et la mission ne publie pas de canal pour sa patrouille.`,
  }
}

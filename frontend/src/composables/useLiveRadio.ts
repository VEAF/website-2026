// Live radio: listen and talk on SRS frequencies from the browser, through the SRS gateway's WebSocket.
// The site's backend hands out a single-use ticket; the browser opens `ws_path` on the site's origin and sends
// the ticket as its first message
// (nginx forwards it to the gateway). Protocol: gateway API.md, "client web".
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import axios from 'axios'
import { getRadioAirbases, getRadioChannels, openLiveRadio } from '@/api/radio'
import type {
  LiveRadioSetting,
  Modulation,
  RadioAirbase,
  RadioChannel,
  RadioChannelList,
  RadioPilot,
} from '@/types/radio'
import {
  CLOSE_EXPIRED,
  CLOSE_REASONS,
  TX_DENIED,
  buildUpFrame,
  buildUpFrameV1,
  parseDownFrame,
  radiosInMask,
} from '@/utils/liveRadio'
import { WebAudioRadio, type LiveAudio } from '@/utils/liveRadioAudio'
import { keyLabel, pttKeyConflict, readRadioPttKeys, validPttKey, writeRadioPttKeys } from '@/utils/pttKeys'
import { RADIO_COLOURS, readRadioColours, withoutRadio, writeRadioColours } from '@/utils/radioColours'

export type LiveState = 'idle' | 'connecting' | 'live' | 'closed'

export interface LiveRadioChannel {
  freq_mhz: number | null
  modulation: Modulation
  volume: number
  pan: number
  // Guard watch, SRS's `secFreq`: the radio also hears the guard frequency of its band
  guard: boolean
  // Sent along with the radio that talks, SRS's simultaneous transmission (AWACS panel)
  simul: boolean
  // Who is talking on it right now, and whether it comes in on the guard watch (red in SRS)
  speaking: string | null
  speakingGuard: boolean
}

export interface LiveHello {
  callsign: string
  srs_port: number
  transmit: boolean
  guard: boolean
  guard_frequencies_mhz: number[]
  max_radios: number
  max_tx_s: number
  // Frequencies in one transmission; older gateways do not send it
  max_tx_frequencies?: number
  // 2: guard watch, transmission on several radios and on the guard (type 2 frames); 3: the `pilots` list too;
  // absent on older gateways
  protocol?: number
  tx_per_minute: number
  connected: boolean
}

// Radios a transmission goes out on: bit i = radio i, on its frequency (`mask`) or on its guard (`guardMask`)
export interface TxPlan {
  mask: number
  guardMask: number
  // Why it cannot go out, as shown to the user
  problem: string | null
}

export interface LiveRadioDeps {
  createSocket?: (url: string) => WebSocket
  createAudio?: () => LiveAudio
  now?: () => number
  loadAirbases?: (serverName: string) => Promise<RadioAirbase[]>
  loadChannels?: (serverName: string) => Promise<RadioChannelList>
  // false: the engine outlives the component that created it (the shared engine of the radio page and the map)
  disconnectOnUnmount?: boolean
}

// How long a radio shows its speaker after the last frame
const SPEAKING_MS = 400
// SRS: the selected radio plus 3 radios in simultaneous transmission (`MaxSimultaneousTransmissions`)
const DEFAULT_MAX_TX_FREQUENCIES = 4
const GUARD_RESERVED = 'La garde est réservée aux administrateurs'
export const OLD_GATEWAY = "La passerelle n'a pas encore la veille de la garde ni l'émission sur plusieurs radios"
// The listener's choices, kept in the browser
export const EFFECTS_KEY = 'veaf.liveRadio.effects'
export const AGC_KEY = 'veaf.liveRadio.agc'
export const ECHO_KEY = 'veaf.liveRadio.echo'
// Push-to-talk key (`KeyboardEvent.code`), chosen by the user
export const PTT_KEY = 'veaf.liveRadio.ptt'
export const DEFAULT_PTT_KEY = 'Space'
// The airfields' frequencies only change with the mission
const AIRBASES_REFRESH_MS = 60_000
// The mission's channels: a JTAC or a beacon may come and go during the mission
const CHANNELS_REFRESH_MS = 30_000
const PILOT_GONE = (name: string) => `${name} n'est plus dans SRS : suivi arrêté.`
// A followed pilot missing from the list: how long before the following stops (a gateway that lost SRS sends an
// empty list though everyone is still flying)
export const PILOT_GONE_MS = 5_000

// The push-to-talk keys' rules and names live in `utils/pttKeys.ts`; kept exported here for the existing imports
export { keyLabel, validPttKey }

function storedPttKey(): string {
  try {
    const value = localStorage.getItem(PTT_KEY)
    return value && validPttKey(value) ? value : DEFAULT_PTT_KEY
  } catch {
    return DEFAULT_PTT_KEY
  }
}

// On unless the listener turned it off (SRS has both on by default)
function stored(key: string, byDefault = true): boolean {
  try {
    const value = localStorage.getItem(key)
    return value === null ? byDefault : value !== 'off'
  } catch {
    return byDefault
  }
}

function store(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? 'on' : 'off')
  } catch {
    // Private browsing or storage full: the choice lasts for the page only
  }
}

// The SITAC's replayed radio keeps the same « Effets radio » and automatic gain choices (FEAT-SITAC-FLIGHT-RECORDING 10)
export { stored as readRadioChoice, store as writeRadioChoice }

export function useLiveRadio(deps: LiveRadioDeps = {}) {
  const createSocket = deps.createSocket ?? ((url: string) => new WebSocket(url))
  const createAudio = deps.createAudio ?? (() => new WebAudioRadio())
  const now = deps.now ?? (() => performance.now())
  const loadAirbases = deps.loadAirbases ?? getRadioAirbases
  const loadChannels = deps.loadChannels ?? getRadioChannels

  const state = ref<LiveState>('idle')
  const error = ref<string | null>(null)
  const hello = ref<LiveHello | null>(null)
  // The gateway's own link to the SRS server
  const srsConnected = ref(false)
  const coalition = ref<0 | 1 | 2>(0)
  const radios = reactive<LiveRadioChannel[]>([newChannel(251)])
  // What the gateway last confirmed
  const tuned = ref<LiveRadioSetting[]>([])
  const tunedCoalition = ref<number | null>(null)
  // Radio push-to-talk goes to (space bar), SRS's selected radio
  const selected = ref(0)
  // The radio that talks, and every radio of its transmission (for the display)
  const txRadio = ref<number | null>(null)
  const txOnGuard = ref(false)
  const txMask = ref(0)
  const txDenied = ref<string | null>(null)
  // DCS server of the open (or opening) session
  const server = ref<string | null>(null)
  // Radio effects (filters, noise, NATO tone, clicks) and automatic gain of the voices heard
  const effects = ref(stored(EFFECTS_KEY))
  const agc = ref(stored(AGC_KEY))
  watch(effects, (on) => {
    store(EFFECTS_KEY, on)
    audio?.setEffects(on)
  })
  watch(agc, (on) => {
    store(AGC_KEY, on)
    audio?.setAgc(on)
  })
  // Microphone echo cancellation, for a listener on loudspeakers: off by default, as SRS has none
  const echo = ref(stored(ECHO_KEY, false))
  // Switching reopens the microphone: if the browser refuses, the open one keeps its old setting
  function switchEcho(on: boolean) {
    audio?.setEchoCancellation(on).catch((e) => console.warn("Radio en direct : annulation d'écho non appliquée", e))
  }
  watch(echo, (on) => {
    store(ECHO_KEY, on)
    switchEcho(on)
  })
  // Push-to-talk key, and whether the next key pressed becomes it
  const pttKey = ref(storedPttKey())
  const pttCapture = ref(false)
  // One key per radio (FEAT-WEB-RADIO-PTT-PER-RADIO), none by default; the radio whose key the next key pressed
  // becomes (null: none)
  const radioPttKeys = ref<(string | null)[]>(readRadioPttKeys().map((key) => (key === pttKey.value ? null : key)))
  const pttCaptureRadio = ref<number | null>(null)
  // One colour per radio (FEAT-SITAC-CARD-CONTENT 03), a palette id by radio number, kept beside the keys
  const radioColours = ref<string[]>(readRadioColours())
  // Pilots the gateway lists (protocol 3), the one followed, and the name of a followed pilot who left SRS
  const pilots = ref<RadioPilot[]>([])
  const following = ref<string | null>(null)
  const followLost = ref<string | null>(null)
  // VHF frequencies of the airfields of the session's server
  const airbases = ref<RadioAirbase[]>([])
  const airbasesError = ref<string | null>(null)
  // Named channels of the mission's radio plan (VEAF scripts), replaced at each refresh: a new mission's list
  // shows within a refresh (30 s) and the backend's cache (15 s)
  const channels = ref<RadioChannel[]>([])
  const channelsError = ref<string | null>(null)

  const speakers = new Map<number, string>()
  const speakingUntil: number[] = []
  let socket: WebSocket | null = null
  let audio: LiveAudio | null = null
  let closing = false
  // Bumped by every connect and disconnect: an answer that arrives for an older one is dropped
  let generation = 0
  // Radios the encoder's frames go to: kept until the end of a transmission is flushed
  let sending: { radio: number; mask: number; guardMask: number } | null = null
  // Bumped by every press: a press that waited for the microphone checks it is still the current one
  let press = 0
  let timer: ReturnType<typeof setInterval> | null = null
  let airbasesTimer: ReturnType<typeof setInterval> | null = null
  let channelsTimer: ReturnType<typeof setInterval> | null = null
  // Radios as the followed pilot set them last (to tell his changes from the user's), and his settings already applied
  let followSignature = ''
  let followApplied = ''
  // The followed pilot changed while the user was talking: applied once the transmission ends
  let followPending = false
  let lastFollowedName: string | null = null
  // The pilot followed when the session expired: followed again once the new session lists him
  let refollow: string | null = null
  let goneTimer: ReturnType<typeof setTimeout> | null = null

  function newChannel(freq: number | null): LiveRadioChannel {
    return {
      freq_mhz: freq,
      modulation: 'AM',
      volume: 0.8,
      pan: 0,
      guard: false,
      simul: false,
      speaking: null,
      speakingGuard: false,
    }
  }

  function addRadio() {
    if (radios.length < (hello.value?.max_radios ?? 10)) radios.push(newChannel(null))
  }

  function removeRadio(index: number) {
    if (radios.length <= 1 || txRadio.value !== null) return
    radios.splice(index, 1)
    speakingUntil.splice(index, 1)
    // the radios after it keep their key and their colour as they move up
    radioPttKeys.value = withoutRadio(radioPttKeys.value, index, null)
    writeRadioPttKeys(radioPttKeys.value)
    radioColours.value = withoutRadio(radioColours.value, index, radioColours.value[index])
    writeRadioColours(radioColours.value)
    // The selected radio keeps its place: the ones after the removed radio move up by one
    if (index < selected.value || selected.value >= radios.length) selected.value--
    tune()
  }

  function guardFrequencies(): number[] {
    return hello.value?.guard_frequencies_mhz ?? [243.0, 121.5]
  }

  function isGuard(freq: number | null): boolean {
    return freq !== null && guardFrequencies().some((g) => Math.abs(g - freq) <= 0.001)
  }

  // Guard watched by an AM radio: the guard of its band (243.0 in UHF, 121.5 in VHF), as SRS's AWACS radios.
  // FM radios have none, like SRS's (`secFreq` 1).
  function guardFrequency(radio: { freq_mhz: number | null; modulation: Modulation }): number | null {
    if (radio.modulation !== 'AM' || radio.freq_mhz === null) return null
    const f = radio.freq_mhz
    return guardFrequencies().reduce<number | null>(
      (best, g) => (best === null || Math.abs(g - f) < Math.abs(best - f) ? g : best),
      null,
    )
  }

  function maxTxFrequencies(): number {
    return hello.value?.max_tx_frequencies ?? DEFAULT_MAX_TX_FREQUENCIES
  }

  // A gateway older than protocol 2 closes the session on a type 2 frame: one radio per transmission, no guard
  function multiTx(): boolean {
    return (hello.value?.protocol ?? 1) >= 2
  }

  // A radio may join the simultaneous transmission while the others leave room for the selected one, as SRS
  function canSimul(index: number): boolean {
    if (!multiTx()) return false
    if (radios[index]?.simul) return true
    return radios.filter((r, i) => r.simul && i !== index).length < maxTxFrequencies() - 1
  }

  // What pressing a radio's talk button sends: the radio and the ones in simultaneous transmission; its guard
  // button sends on its guard frequency alone. Checked here for the button, and again by the gateway.
  function txPlan(index: number, onGuard = false): TxPlan {
    const plan = (mask: number, guardMask: number, problem: string | null = null) => ({ mask, guardMask, problem })
    if (!hello.value?.transmit) return plan(0, 0, "Vous n'avez pas le droit d'émettre")
    const confirmed = (i: number) => i < tuned.value.length
    if (!confirmed(index)) return plan(0, 0, "Appliquez d'abord les réglages")
    if (onGuard) {
      if (!multiTx()) return plan(0, 0, OLD_GATEWAY)
      const guard = tuned.value[index].guard_mhz ?? null
      if (guard === null) return plan(0, 0, 'Activez la veille de la garde sur cette radio')
      return plan(0, 1 << index, hello.value.guard ? null : GUARD_RESERVED)
    }
    let mask = 1 << index
    radios.forEach((r, i) => {
      if (r.simul && confirmed(i) && multiTx()) mask |= 1 << i
    })
    const frequencies = new Set<string>()
    for (let i = 0; i < tuned.value.length; i++) {
      if (!(mask & (1 << i))) continue
      const t = tuned.value[i]
      if (!hello.value.guard && isGuard(t.freq_mhz)) return plan(mask, 0, GUARD_RESERVED)
      frequencies.add(`${t.freq_mhz}/${t.modulation}`)
    }
    if (frequencies.size > maxTxFrequencies()) {
      return plan(mask, 0, `${maxTxFrequencies()} fréquences au plus dans une même émission`)
    }
    return plan(mask, 0)
  }

  function applyOutputs() {
    radios.forEach((r, i) => audio?.setRadio(i, r.volume, r.pan))
  }

  // Frequency and modulation as sent to the gateway: the effects' noise and NATO tone follow them
  function applyBands(settings: LiveRadioSetting[]) {
    settings.forEach((s, i) => audio?.setBand(i, s.freq_mhz, s.modulation))
  }

  function validFrequency(freq: number | null): boolean {
    return typeof freq === 'number' && freq > 0 && freq <= 10000
  }

  // A radio of the page as the gateway takes it
  function settingOf(r: LiveRadioChannel): LiveRadioSetting {
    return {
      freq_mhz: r.freq_mhz as number,
      modulation: r.modulation,
      guard_mhz: r.guard && multiTx() ? guardFrequency(r) : null,
    }
  }

  // Sends every radio, in order: the gateway's radio i is the page's radio i (voice masks, push-to-talk)
  function send(side: number, settings: LiveRadioSetting[]) {
    socket?.send(JSON.stringify({ type: 'tune', coalition: side, radios: settings }))
    applyOutputs()
    applyBands(settings)
  }

  // Applies the page's settings, all radios
  function tune(): boolean {
    if (state.value !== 'live' || !socket) return false
    if (!radios.every((r) => validFrequency(r.freq_mhz))) {
      error.value = "Chaque radio a besoin d'une fréquence entre 0 et 10000 MHz."
      return false
    }
    error.value = null
    send(coalition.value, radios.map(settingOf))
    return true
  }

  // The page's settings differ from what the gateway applied
  const dirty = computed(
    () =>
      tunedCoalition.value !== coalition.value ||
      tuned.value.length !== radios.length ||
      radios.some(
        (r, i) =>
          Math.abs((r.freq_mhz ?? 0) - tuned.value[i].freq_mhz) > 0.0005 ||
          r.modulation !== tuned.value[i].modulation ||
          (r.guard ? guardFrequency(r) : null) !== (tuned.value[i].guard_mhz ?? null),
      ),
  )

  // --- push-to-talk key

  // The key pressed while `pttCapture` is on: null when taken, else why not
  function setPttKey(code: string): string | null {
    const refused = pttKeyConflict(code, pttKey.value, radioPttKeys.value, null)
    if (refused) return refused
    pttKey.value = code
    try {
      localStorage.setItem(PTT_KEY, code)
    } catch {
      // Private browsing or storage full: the choice lasts for the page only
    }
    return null
  }

  // Radio `index`'s own key: null when taken (or removed, with `code` null), else why not
  function setRadioPttKey(index: number, code: string | null): string | null {
    if (code !== null) {
      const refused = pttKeyConflict(code, pttKey.value, radioPttKeys.value, index)
      if (refused) return refused
    }
    const keys = [...radioPttKeys.value]
    keys[index] = code
    radioPttKeys.value = keys
    writeRadioPttKeys(keys)
    return null
  }

  // Radio `index`'s colour, a palette id; another id is refused
  function setRadioColour(index: number, id: string) {
    if (!RADIO_COLOURS.some((c) => c.id === id) || index < 0 || index >= radioColours.value.length) return
    const colours = [...radioColours.value]
    colours[index] = id
    radioColours.value = colours
    writeRadioColours(colours)
  }

  // --- following a pilot: the web radios take his frequencies, and follow his changes until the user tunes by hand

  // What the user may change by hand while following: the radios and the coalition
  function radioSignature(): string {
    const tuning = radios.map((r) => `${r.freq_mhz}/${r.modulation}/${r.guard}`).join('|')
    return `${tuning}#${radios.length}@${coalition.value}`
  }

  // The followed pilot's side, when he has one: the web client listens as his coalition
  function takeCoalition(pilot: RadioPilot): boolean {
    if ((pilot.coalition !== 1 && pilot.coalition !== 2) || coalition.value === pilot.coalition) return false
    coalition.value = pilot.coalition
    return true
  }

  // His AM and FM radios, in his order, as many as the gateway allows
  function pilotRadios(pilot: RadioPilot) {
    return pilot.radios
      .filter((r) => r.modulation === 'AM' || r.modulation === 'FM')
      .slice(0, hello.value?.max_radios ?? 10)
  }

  function applyPilot(pilot: RadioPilot) {
    const wanted = pilotRadios(pilot)
    if (!wanted.length) return
    // The gateway freezes a transmission's frequencies: the change waits for its end
    if (txRadio.value !== null) {
      followPending = true
      return
    }
    followPending = false
    followApplied = JSON.stringify(wanted)
    radios.splice(wanted.length)
    speakingUntil.splice(wanted.length)
    wanted.forEach((w, i) => {
      if (i >= radios.length) radios.push(newChannel(null))
      const r = radios[i]
      r.freq_mhz = w.freq_mhz
      r.modulation = w.modulation as Modulation
      // His guard watch, if the gateway can do it (the band's guard, as on any radio of the page)
      r.guard = w.guard_mhz !== null && w.modulation === 'AM' && multiTx()
      r.simul = false
    })
    if (selected.value >= radios.length) selected.value = 0
    followSignature = radioSignature()
    tune()
  }

  function follow(id: string) {
    const pilot = pilots.value.find((p) => p.id === id)
    if (!pilot || state.value !== 'live') return
    following.value = id
    lastFollowedName = pilot.name
    followLost.value = null
    followApplied = ''
    takeCoalition(pilot)
    applyPilot(pilot)
  }

  function unfollow() {
    following.value = null
    followPending = false
    clearGone()
  }

  function clearGone() {
    if (goneTimer) clearTimeout(goneTimer)
    goneTimer = null
  }

  // Still missing after PILOT_GONE_MS, with the gateway connected to SRS: he left
  function pilotGone() {
    goneTimer = null
    if (following.value === null || pilots.value.some((p) => p.id === following.value)) return
    if (!srsConnected.value) {
      goneTimer = setTimeout(pilotGone, PILOT_GONE_MS)
      return
    }
    unfollow()
    followLost.value = PILOT_GONE(lastFollowedName ?? '?')
  }

  function onPilots(list: RadioPilot[]) {
    pilots.value = list
    if (refollow !== null) {
      const id = refollow
      refollow = null
      if (following.value === null && list.some((p) => p.id === id)) follow(id)
      return
    }
    if (following.value === null) return
    const pilot = list.find((p) => p.id === following.value)
    if (!pilot) {
      // Gone, or a gateway that lost SRS (its list empties though the pilot still flies): the following waits
      // PILOT_GONE_MS for him, and as long as the gateway is not connected to SRS
      if (!goneTimer) goneTimer = setTimeout(pilotGone, PILOT_GONE_MS)
      return
    }
    clearGone()
    lastFollowedName = pilot.name
    const sideChanged = takeCoalition(pilot)
    if (JSON.stringify(pilotRadios(pilot)) !== followApplied) applyPilot(pilot)
    else if (sideChanged) {
      // Same radios, other side: only the coalition goes to the gateway
      followSignature = radioSignature()
      if (txRadio.value !== null) followPending = true
      else tune()
    }
  }

  // A setting changed by hand (frequency, modulation, guard, a radio added or removed) ends the following
  watch(radioSignature, (signature) => {
    if (following.value !== null && signature !== followSignature) unfollow()
  })

  // --- airfield presets

  async function refreshAirbases() {
    const name = server.value
    if (!name) return
    try {
      const list = await loadAirbases(name)
      if (server.value !== name) return
      airbases.value = list
      airbasesError.value = null
    } catch (e) {
      if (server.value !== name) return
      const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
      airbasesError.value = typeof detail === 'string' ? detail : 'Les fréquences des aérodromes sont indisponibles.'
    }
  }

  // --- the mission's channels

  async function refreshChannels() {
    const name = server.value
    if (!name) return
    try {
      const list = await loadChannels(name)
      if (server.value !== name) return
      channels.value = list.channels
      channelsError.value = null
    } catch (e) {
      if (server.value !== name) return
      const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
      channelsError.value = typeof detail === 'string' ? detail : 'Les canaux radio de la mission sont indisponibles.'
    }
  }

  // A radio set from outside its line (a channel or an object picked on the campaign map): applied at once. The
  // other radios go as the gateway applied them, so a setting being typed on another line stays on the page, not
  // sent; the radio shows its new frequency once sent. Null when sent, else why not: not connected, a
  // transmission running (the setting would change under the voice), a bad frequency, or a radio added on the page
  // and not applied yet.
  function setRadio(index: number, freq: number, modulation: Modulation): string | null {
    if (state.value !== 'live' || !socket) return "La radio n'est pas connectée."
    if (txRadio.value !== null) return 'La radio est en émission : réessayez une fois la touche relâchée.'
    if (!radios[index]) return `Il n'y a pas de radio ${index + 1}.`
    if (!validFrequency(freq)) return `Fréquence ${freq} MHz hors des limites (0 à 10000 MHz).`
    if (tuned.value.length !== radios.length) return "Appliquez d'abord les réglages des radios."
    const settings: LiveRadioSetting[] = tuned.value.map((t) => ({ ...t, guard_mhz: t.guard_mhz ?? null }))
    // the guard watch as applied too: a box ticked on the page and not applied stays unsent
    const guard = (tuned.value[index].guard_mhz ?? null) !== null
    settings[index] = settingOf({ ...radios[index], freq_mhz: freq, modulation, guard })
    send(tunedCoalition.value ?? coalition.value, settings)
    radios[index].freq_mhz = freq
    radios[index].modulation = modulation
    return null
  }

  async function connect(serverName: string) {
    if (state.value === 'connecting' || state.value === 'live') return
    const gen = ++generation
    state.value = 'connecting'
    server.value = serverName
    error.value = null
    txDenied.value = null
    let ticket
    try {
      ticket = await openLiveRadio(serverName)
    } catch (e) {
      if (gen !== generation) return
      const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
      error.value = typeof detail === 'string' ? detail : "La radio en direct n'a pas pu s'ouvrir."
      state.value = 'idle'
      server.value = null
      return
    }
    // Disconnected (or the page left) while the ticket was on its way: open nothing
    if (gen !== generation) return
    closing = false
    audio = createAudio()
    audio.setEffects(effects.value)
    audio.setAgc(agc.value)
    switchEcho(echo.value)
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    // The ticket goes in the first message, never in the URL: proxies log URLs
    const ws = createSocket(`${scheme}//${window.location.host}${ticket.ws_path}`)
    const token = ticket.ticket
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', ticket: token }))
    ws.onmessage = (ev: MessageEvent) => {
      if (gen === generation) onMessage(ev.data)
    }
    ws.onclose = (ev: CloseEvent) => {
      if (gen === generation) onClose(ev.code)
    }
    socket = ws
    timer = setInterval(clearSpeaking, 100)
  }

  function onMessage(data: unknown) {
    if (data instanceof ArrayBuffer) return onVoice(data)
    if (typeof data !== 'string') return
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(data)
    } catch {
      return
    }
    switch (msg.type) {
      case 'hello':
        hello.value = msg as unknown as LiveHello
        srsConnected.value = !!msg.connected
        state.value = 'live'
        tune()
        void refreshAirbases()
        if (airbasesTimer) clearInterval(airbasesTimer)
        airbasesTimer = setInterval(() => void refreshAirbases(), AIRBASES_REFRESH_MS)
        void refreshChannels()
        if (channelsTimer) clearInterval(channelsTimer)
        channelsTimer = setInterval(() => void refreshChannels(), CHANNELS_REFRESH_MS)
        break
      case 'pilots':
        onPilots(Array.isArray(msg.pilots) ? (msg.pilots as RadioPilot[]) : [])
        break
      case 'status':
        srsConnected.value = !!msg.connected
        break
      case 'tuned':
        tuned.value = (msg.radios as LiveRadioSetting[]) ?? []
        tunedCoalition.value = typeof msg.coalition === 'number' ? msg.coalition : null
        break
      case 'speaker':
        speakers.set(msg.id as number, String(msg.name ?? ''))
        break
      case 'tx_denied':
        txDenied.value = TX_DENIED[msg.reason as string] ?? String(msg.reason)
        break
      case 'error':
        error.value = String(msg.message ?? 'Erreur de la passerelle.')
        break
    }
  }

  function onVoice(buffer: ArrayBuffer) {
    const frame = parseDownFrame(buffer)
    if (!frame || !audio) return
    const heard = radiosInMask(frame.mask, radios.length)
    audio.play(frame.speaker, frame.opus, heard)
    const name = speakers.get(frame.speaker) ?? '?'
    const until = now() + SPEAKING_MS
    for (const r of heard) {
      radios[r].speaking = name
      radios[r].speakingGuard = (frame.guardMask & (1 << r)) !== 0
      speakingUntil[r] = until
    }
  }

  function clearSpeaking() {
    const t = now()
    radios.forEach((r, i) => {
      if (r.speaking !== null && (speakingUntil[i] ?? 0) < t) {
        r.speaking = null
        r.speakingGuard = false
      }
    })
  }

  function cleanup() {
    if (timer) clearInterval(timer)
    timer = null
    if (airbasesTimer) clearInterval(airbasesTimer)
    airbasesTimer = null
    if (channelsTimer) clearInterval(channelsTimer)
    channelsTimer = null
    pilots.value = []
    unfollow()
    audio?.close()
    audio = null
    socket = null
    txRadio.value = null
    txMask.value = 0
    sending = null
    speakers.clear()
    radios.forEach((r) => {
      r.speaking = null
      r.speakingGuard = false
    })
    tuned.value = []
    tunedCoalition.value = null
  }

  function onClose(code: number) {
    const reopen = !closing && code === CLOSE_EXPIRED ? server.value : null
    refollow = reopen ? following.value : null
    if (!closing) {
      error.value = CLOSE_REASONS[code] ?? error.value ?? 'La connexion à la radio a été perdue.'
      state.value = 'closed'
    }
    cleanup()
    // Session too old: a new ticket (the site checks the right again), same radios, no click needed
    if (reopen) {
      state.value = 'idle'
      error.value = null
      void connect(reopen)
    }
  }

  function disconnect() {
    generation++
    refollow = null
    closing = true
    socket?.close(1000)
    cleanup()
    state.value = 'idle'
    hello.value = null
    server.value = null
    airbases.value = []
    airbasesError.value = null
    channels.value = []
    channelsError.value = null
    followLost.value = null
  }

  function sendVoice(opus: Uint8Array) {
    if (sending === null || !socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(multiTx() ? buildUpFrame(sending.mask, sending.guardMask, opus) : buildUpFrameV1(sending.radio, opus))
  }

  // Push-to-talk on a radio: it becomes the selected radio, as a click in SRS's overlay; a radio's own key
  // (`select` false) talks on it and leaves the selection alone
  async function startTx(index: number, onGuard = false, select = true) {
    if (state.value !== 'live' || !audio || txRadio.value !== null) return
    const plan = txPlan(index, onGuard)
    if (plan.problem !== null) return
    if (!onGuard && select) selected.value = index
    txDenied.value = null
    const mine = ++press
    txRadio.value = index
    txOnGuard.value = onGuard
    txMask.value = plan.mask | plan.guardMask
    const current = audio
    try {
      if (!current.micReady) await current.startMic(sendVoice)
    } catch {
      // Disconnected while the browser asked for the microphone: nothing to report
      if (audio !== current) return
      txRadio.value = null
      txMask.value = 0
      error.value = "Le micro n'est pas accessible : autorisez-le dans le navigateur."
      return
    }
    // Released (or pressed again, maybe on the guard) while the browser asked for the microphone
    if (press !== mine || txRadio.value === null || audio !== current) return
    sending = { radio: index, mask: plan.mask, guardMask: plan.guardMask }
    // SRS plays its transmit clicks on the radio that talks only
    await current.setTransmitting(true, index)
  }

  async function stopTx() {
    if (txRadio.value === null) return
    const radio = txRadio.value
    txRadio.value = null
    txMask.value = 0
    // The start click only played if the microphone was ready
    const pending = audio?.setTransmitting(false, sending?.radio === radio ? radio : undefined)
    await pending
    if (txRadio.value === null) sending = null
    // The followed pilot changed during the transmission
    if (followPending && txRadio.value === null && following.value !== null) {
      const pilot = pilots.value.find((p) => p.id === following.value)
      if (pilot) applyPilot(pilot)
    }
  }

  if (deps.disconnectOnUnmount !== false) onUnmounted(disconnect)

  return {
    state,
    error,
    hello,
    srsConnected,
    coalition,
    radios,
    tuned,
    tunedCoalition,
    selected,
    txRadio,
    txOnGuard,
    txMask,
    txDenied,
    server,
    effects,
    agc,
    echo,
    dirty,
    pttKey,
    pttCapture,
    setPttKey,
    radioPttKeys,
    pttCaptureRadio,
    setRadioPttKey,
    radioColours,
    setRadioColour,
    pilots,
    following,
    followLost,
    follow,
    unfollow,
    airbases,
    airbasesError,
    refreshAirbases,
    channels,
    channelsError,
    refreshChannels,
    setRadio,
    connect,
    disconnect,
    tune,
    applyOutputs,
    addRadio,
    removeRadio,
    isGuard,
    guardFrequency,
    canSimul,
    multiTx,
    txPlan,
    startTx,
    stopTx,
  }
}

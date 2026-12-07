// Live radio: listen and talk on SRS frequencies from the browser, through the SRS gateway's WebSocket.
// The site's backend hands out a single-use ticket; the browser opens `ws_path` on the site's origin and sends
// the ticket as its first message
// (nginx forwards it to the gateway). Protocol: gateway API.md, "client web".
import { onUnmounted, reactive, ref, watch } from 'vue'
import axios from 'axios'
import { openLiveRadio } from '@/api/radio'
import type { LiveRadioSetting, Modulation } from '@/types/radio'
import { CLOSE_EXPIRED, CLOSE_REASONS, TX_DENIED, buildUpFrame, parseDownFrame, radiosInMask } from '@/utils/liveRadio'
import { WebAudioRadio, type LiveAudio } from '@/utils/liveRadioAudio'

export type LiveState = 'idle' | 'connecting' | 'live' | 'closed'

export interface LiveRadioChannel {
  freq_mhz: number | null
  modulation: Modulation
  volume: number
  pan: number
  // Who is talking on it right now
  speaking: string | null
}

export interface LiveHello {
  callsign: string
  srs_port: number
  transmit: boolean
  guard: boolean
  guard_frequencies_mhz: number[]
  max_radios: number
  max_tx_s: number
  tx_per_minute: number
  connected: boolean
}

export interface LiveRadioDeps {
  createSocket?: (url: string) => WebSocket
  createAudio?: () => LiveAudio
  now?: () => number
}

// How long a radio shows its speaker after the last frame
const SPEAKING_MS = 400
// The listener's choices, kept in the browser
export const EFFECTS_KEY = 'veaf.liveRadio.effects'
export const AGC_KEY = 'veaf.liveRadio.agc'

// On unless the listener turned it off (SRS has both on by default)
function stored(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'off'
  } catch {
    return true
  }
}

function store(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? 'on' : 'off')
  } catch {
    // Private browsing or storage full: the choice lasts for the page only
  }
}

export function useLiveRadio(deps: LiveRadioDeps = {}) {
  const createSocket = deps.createSocket ?? ((url: string) => new WebSocket(url))
  const createAudio = deps.createAudio ?? (() => new WebAudioRadio())
  const now = deps.now ?? (() => performance.now())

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
  const txRadio = ref<number | null>(null)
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

  const speakers = new Map<number, string>()
  const speakingUntil: number[] = []
  let socket: WebSocket | null = null
  let audio: LiveAudio | null = null
  let closing = false
  // Bumped by every connect and disconnect: an answer that arrives for an older one is dropped
  let generation = 0
  // Radio the encoder's frames go to: kept until the end of a transmission is flushed
  let sendingRadio: number | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  function newChannel(freq: number | null): LiveRadioChannel {
    return { freq_mhz: freq, modulation: 'AM', volume: 0.8, pan: 0, speaking: null }
  }

  function addRadio() {
    if (radios.length < (hello.value?.max_radios ?? 10)) radios.push(newChannel(null))
  }

  function removeRadio(index: number) {
    if (radios.length <= 1 || txRadio.value !== null) return
    radios.splice(index, 1)
    speakingUntil.splice(index, 1)
    tune()
  }

  function isGuard(freq: number | null): boolean {
    const guard = hello.value?.guard_frequencies_mhz ?? [243.0, 121.5]
    return freq !== null && guard.some((g) => Math.abs(g - freq) <= 0.001)
  }

  function applyOutputs() {
    radios.forEach((r, i) => audio?.setRadio(i, r.volume, r.pan))
  }

  // Frequency and modulation as sent to the gateway: the effects' noise and NATO tone follow them
  function applyBands() {
    radios.forEach((r, i) => {
      if (r.freq_mhz !== null) audio?.setBand(i, r.freq_mhz, r.modulation)
    })
  }

  function validFrequency(freq: number | null): boolean {
    return typeof freq === 'number' && freq > 0 && freq <= 10000
  }

  // Sends every radio, in order: the gateway's radio i is the page's radio i (voice masks, push-to-talk)
  function tune(): boolean {
    if (state.value !== 'live' || !socket) return false
    if (!radios.every((r) => validFrequency(r.freq_mhz))) {
      error.value = "Chaque radio a besoin d'une fréquence entre 0 et 10000 MHz."
      return false
    }
    error.value = null
    socket.send(
      JSON.stringify({
        type: 'tune',
        coalition: coalition.value,
        radios: radios.map((r) => ({ freq_mhz: r.freq_mhz, modulation: r.modulation })),
      }),
    )
    applyOutputs()
    applyBands()
    return true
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
      speakingUntil[r] = until
    }
  }

  function clearSpeaking() {
    const t = now()
    radios.forEach((r, i) => {
      if (r.speaking !== null && (speakingUntil[i] ?? 0) < t) r.speaking = null
    })
  }

  function cleanup() {
    if (timer) clearInterval(timer)
    timer = null
    audio?.close()
    audio = null
    socket = null
    txRadio.value = null
    sendingRadio = null
    speakers.clear()
    radios.forEach((r) => (r.speaking = null))
    tuned.value = []
    tunedCoalition.value = null
  }

  function onClose(code: number) {
    const reopen = !closing && code === CLOSE_EXPIRED ? server.value : null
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
    closing = true
    socket?.close(1000)
    cleanup()
    state.value = 'idle'
    hello.value = null
    server.value = null
  }

  function sendVoice(opus: Uint8Array) {
    if (sendingRadio === null || !socket || socket.readyState !== WebSocket.OPEN) return
    socket.send(buildUpFrame(sendingRadio, opus))
  }

  async function startTx(index: number) {
    if (state.value !== 'live' || !audio || !hello.value?.transmit || txRadio.value !== null) return
    if (index >= tuned.value.length) return
    txDenied.value = null
    txRadio.value = index
    const current = audio
    try {
      if (!current.micReady) await current.startMic(sendVoice)
    } catch {
      // Disconnected while the browser asked for the microphone: nothing to report
      if (audio !== current) return
      txRadio.value = null
      error.value = "Le micro n'est pas accessible : autorisez-le dans le navigateur."
      return
    }
    // Released while the browser asked for the microphone
    if (txRadio.value !== index || audio !== current) return
    sendingRadio = index
    await current.setTransmitting(true, index)
  }

  async function stopTx() {
    if (txRadio.value === null) return
    const radio = txRadio.value
    txRadio.value = null
    // The start click only played if the microphone was ready
    const pending = audio?.setTransmitting(false, sendingRadio === radio ? radio : undefined)
    await pending
    if (txRadio.value === null) sendingRadio = null
  }

  onUnmounted(disconnect)

  return {
    state,
    error,
    hello,
    srsConnected,
    coalition,
    radios,
    tuned,
    tunedCoalition,
    txRadio,
    txDenied,
    server,
    effects,
    agc,
    connect,
    disconnect,
    tune,
    applyOutputs,
    addRadio,
    removeRadio,
    isGuard,
    startTx,
    stopTx,
  }
}

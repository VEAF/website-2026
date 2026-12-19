// The radio of the SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03), kept on the player's clock.
//
// Two sources, one behaviour:
// * a saved recording plays its own copy (D14): one mixed track per side, whose second n is the track's `since` + n;
//   the audio element follows the clock, set again when it drifts;
// * a buffer plays its radio straight from the SRS gateway (D14a): each transmission on its own, a few seconds of audio
//   fetched and decoded just before it starts, played from where the clock is.
// Both go through the live radio's audio (`WebAudioRadio`, ticket 10): the same radio effects (filters, noise, NATO tone,
// clicks) and automatic gain, with the live radio's « Effets radio » and gain choices, and a volume of their own. Each
// frequency of the period is one radio of that audio: its noise and tone follow its band, its colour lights the pilot
// who speaks on it. A saved recording's track mixes every frequency: it plays on a radio of its own, the band of the
// transmission of the moment.
// The radio plays at ×1 and ×2 only (RADIO_MAX_SPEED): faster, nobody understands the voices. Who speaks at the
// moment shown lights up on the map and in the radio's panel, as on the live radio, played or not.
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { AGC_KEY, EFFECTS_KEY, readRadioChoice, writeRadioChoice } from '@/composables/useLiveRadio'
import type { Speaker } from '@/utils/campaignSpeaking'
import { WebAudioRadio, type ReplayAudio } from '@/utils/liveRadioAudio'
import { RADIO_COLOURS } from '@/utils/radioColours'
import type { FxModulation } from '@/utils/radioDsp'
import { RADIO_MAX_SPEED } from '@/utils/sitacReplay'
import type { ReplayTransmission } from '@/types/sitacReplay'

/** What the radio needs of an audio element; the tests give a fake one. */
export interface AudioLike {
  src: string
  currentTime: number
  playbackRate: number
  paused: boolean
  play(): Promise<void>
  pause(): void
}

export interface ReplayTrack {
  since: number // ms
  until: number
  url: string
}

/** A transmission on the clock: its start and end in ms. */
export interface TimedTransmission {
  id: number
  since: number
  until: number
  sender: string | null
  frequency: number | null // MHz
  modulation: FxModulation
  // `web`: someone on the site's radio, who has no aircraft on the map
  web: boolean
}

/** A frequency heard in the period, read-only, lit while someone speaks on it. */
export interface ReplayFrequency {
  key: string
  freq_mhz: number | null
  modulation: FxModulation
  colour: string // palette id (`radioColours.ts`)
  guard: boolean
  speaking: { name: string; web: boolean }[]
}

/** The audio element is set again when it is this far from the clock, in seconds. */
export const DRIFT_S = 0.35
/** A buffer's transmission is fetched this long before it starts. */
export const PRELOAD_MS = 15_000
/** A decoded transmission this far behind the clock is let go (fetched again if the clock comes back). */
export const KEEP_BEHIND_MS = 60_000
/** The radio of the saved recording's track; the frequencies' radios come after it. */
export const TRACK_RADIO = 0
/** The volume, kept in the browser (0 to 1). */
export const VOLUME_KEY = 'veaf.sitacReplay.volume'
/** SRS's guard frequencies: whoever speaks there is drawn in red, as on the live radio. */
export const GUARD_MHZ = [243.0, 121.5]

const isGuard = (freq: number | null) => freq !== null && GUARD_MHZ.some((g) => Math.abs(g - freq) <= 0.001)

/** The modulation the gateway gave, else the band's usual one (FM below 88 MHz, as DCS's FM radios). */
export function modulationOf(t: Pick<ReplayTransmission, 'frequency_mhz' | 'modulation'>): FxModulation {
  if (t.modulation === 'AM' || t.modulation === 'FM') return t.modulation
  return t.frequency_mhz !== null && t.frequency_mhz < 88 ? 'FM' : 'AM'
}

const keyOf = (freq: number | null) => (freq === null ? 'none' : freq.toFixed(3))

export function timed(list: ReplayTransmission[]): TimedTransmission[] {
  return list
    .map((t) => ({
      id: t.id,
      since: Date.parse(t.started_at),
      until: Date.parse(t.ended_at),
      sender: t.sender,
      frequency: t.frequency_mhz,
      modulation: modulationOf(t),
      web: t.kind === 'web',
    }))
    .filter((t) => Number.isFinite(t.since) && Number.isFinite(t.until))
}

function storedVolume(): number {
  try {
    const value = Number(localStorage.getItem(VOLUME_KEY))
    return localStorage.getItem(VOLUME_KEY) !== null && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
  } catch {
    return 1
  }
}

export interface ReplayRadioOptions {
  time: Ref<number>
  playing: Ref<boolean>
  speed: Ref<number>
  // a buffer's transmission, as the gateway stored it
  loadAudio?: (id: number) => Promise<ArrayBuffer>
  makeAudio?: () => AudioLike
  makeEngine?: () => ReplayAudio
  now?: () => number
}

export function useReplayRadio(options: ReplayRadioOptions) {
  const { time, playing, speed } = options
  const makeAudio = options.makeAudio ?? (() => new Audio() as AudioLike)
  const makeEngine = options.makeEngine ?? (() => new WebAudioRadio())
  const now = options.now ?? (() => performance.now())

  const muted = ref(false)
  const tracks = ref<ReplayTrack[]>([])
  const transmissions = ref<TimedTransmission[]>([])
  // the live radio's choices, and the volume of the replayed radio
  const effects = ref(readRadioChoice(EFFECTS_KEY))
  const agc = ref(readRadioChoice(AGC_KEY))
  const volume = ref(storedVolume())

  const audible = computed(() => playing.value && !muted.value && speed.value <= RADIO_MAX_SPEED)
  const speaking = computed<TimedTransmission[]>(() =>
    transmissions.value.filter((t) => t.since <= time.value && time.value < t.until),
  )

  // --- the frequencies: one radio of the audio each, in the order they were first heard (their colour stays)
  const order = ref<string[]>([])
  function radioOf(freq: number | null): number {
    return order.value.indexOf(keyOf(freq)) + 1 // after TRACK_RADIO
  }
  function colourOf(key: string): string {
    const index = Math.max(0, order.value.indexOf(key))
    return RADIO_COLOURS[index % RADIO_COLOURS.length].id
  }
  const frequencies = computed<ReplayFrequency[]>(() => {
    const rows = new Map<string, ReplayFrequency>()
    for (const t of transmissions.value) {
      const key = keyOf(t.frequency)
      if (!rows.has(key)) {
        rows.set(key, {
          key,
          freq_mhz: t.frequency,
          modulation: t.modulation,
          colour: colourOf(key),
          guard: isGuard(t.frequency),
          speaking: [],
        })
      }
    }
    for (const t of speaking.value) {
      const row = rows.get(keyOf(t.frequency))
      const name = t.sender?.trim() || '?'
      if (row && !row.speaking.some((s) => s.name === name)) row.speaking.push({ name, web: t.web })
    }
    return [...rows.values()].sort((a, b) => (a.freq_mhz ?? Infinity) - (b.freq_mhz ?? Infinity))
  })
  // who speaks at the moment shown, for the map to light their aircraft in their frequency's colour: someone on the
  // site's radio has none
  const speakers = computed<Speaker[]>(() => {
    const out: Speaker[] = []
    for (const t of speaking.value) {
      const name = t.sender?.trim()
      if (!name || t.web || out.some((s) => s.name === name)) continue
      out.push({ name, guard: isGuard(t.frequency), colour: colourOf(keyOf(t.frequency)) })
    }
    return out
  })

  // --- the audio, opened on the first sound (the browser lets it play after the click on ▶)
  let engine: ReplayAudio | null = null
  function audio(): ReplayAudio {
    if (engine) return engine
    engine = makeEngine()
    engine.setEffects(effects.value)
    engine.setAgc(agc.value)
    applyVolume()
    order.value.forEach((key, i) => applyBand(key, i + 1))
    return engine
  }
  function applyVolume() {
    if (!engine) return
    for (let i = 0; i <= order.value.length; i++) engine.setRadio(i, volume.value, 0)
  }
  function applyBand(key: string, radio: number) {
    const t = transmissions.value.find((x) => keyOf(x.frequency) === key)
    if (engine && t?.frequency) engine.setBand(radio, t.frequency, t.modulation)
  }
  watch(effects, (on) => {
    writeRadioChoice(EFFECTS_KEY, on)
    engine?.setEffects(on)
  })
  watch(agc, (on) => {
    writeRadioChoice(AGC_KEY, on)
    engine?.setAgc(on)
  })
  watch(volume, (v) => {
    try {
      localStorage.setItem(VOLUME_KEY, String(v))
    } catch {
      // private browsing: for the page only
    }
    applyVolume()
  })

  // --- a saved recording's tracks
  let track: AudioLike | null = null
  let trackUrl: string | null = null
  let trackGate = false
  let trackBand = ''

  function syncTrack() {
    const t = time.value
    const current = tracks.value.find((k) => t >= k.since && t < k.until)
    if (!audible.value || !current) {
      track?.pause()
      setTrackGate(false)
      return
    }
    if (!track) {
      track = makeAudio()
      audio().attachTrack(TRACK_RADIO, track as unknown as HTMLMediaElement)
    }
    if (trackUrl !== current.url) {
      trackUrl = current.url
      track.src = current.url
    }
    const expected = (t - current.since) / 1000
    if (Math.abs(track.currentTime - expected) > DRIFT_S) track.currentTime = expected
    track.playbackRate = speed.value
    if (track.paused) track.play().catch(() => {})
    // the clicks and noise of the transmission of the moment, on its band
    const on = speaking.value[0]
    setTrackGate(!!on)
    const band = on?.frequency ? `${on.frequency}/${on.modulation}` : ''
    if (on?.frequency && band !== trackBand) {
      trackBand = band
      engine?.setBand(TRACK_RADIO, on.frequency, on.modulation)
    }
  }
  function setTrackGate(on: boolean) {
    if (on === trackGate || !engine) return
    trackGate = on
    engine.setGate(TRACK_RADIO, on)
  }

  // --- a buffer's transmissions
  const loads = new Map<number, Promise<void>>()
  const clips = new Map<number, AudioBuffer>()
  const running = new Map<number, { stop: () => void; offset: number; at: number; rate: number }>()
  let generation = 0

  function load(id: number) {
    if (loads.has(id) || !options.loadAudio) return
    const mine = generation
    const asked = options.loadAudio(id).then(
      async (data) => {
        const clip = await audio().decode(data)
        if (mine !== generation || !loads.has(id)) return
        clips.set(id, clip)
        // once it is there, it starts where the clock is
        syncTransmissions()
      },
      () => undefined, // gone from the gateway, or refused: that transmission stays silent
    )
    loads.set(id, asked.catch(() => undefined)) // undecodable: silent too
  }

  function stop(id: number) {
    running.get(id)?.stop()
    running.delete(id)
  }

  function syncTransmissions() {
    const t = time.value
    const on = audible.value
    const now_ = new Set(on ? speaking.value.map((x) => x.id) : [])
    for (const id of [...running.keys()]) if (!now_.has(id)) stop(id)
    for (const x of transmissions.value) {
      if (x.since > t && x.since - t <= PRELOAD_MS) load(x.id)
      // far behind the clock: the audio goes, fetched again if the clock comes back
      else if (x.until < t - KEEP_BEHIND_MS && loads.has(x.id)) {
        loads.delete(x.id)
        clips.delete(x.id)
      }
    }
    if (!on) return
    for (const x of speaking.value) {
      load(x.id)
      const clip = clips.get(x.id)
      if (!clip) continue
      const expected = (t - x.since) / 1000
      const playing_ = running.get(x.id)
      if (playing_) {
        const at = playing_.offset + ((now() - playing_.at) / 1000) * playing_.rate
        if (playing_.rate === speed.value && Math.abs(at - expected) <= DRIFT_S) continue
        stop(x.id)
      }
      const radio = radioOf(x.frequency)
      running.set(x.id, {
        stop: audio().playClip(radio, clip, expected, speed.value, x.sender ?? `#${x.id}`),
        offset: expected,
        at: now(),
        rate: speed.value,
      })
    }
  }

  function sync() {
    if (tracks.value.length) syncTrack()
    if (options.loadAudio) syncTransmissions()
  }

  watch([time, audible, speed, tracks, transmissions], sync)

  /** Add what the gateway listed for a period: a transmission already known is kept once. */
  function addTransmissions(list: ReplayTransmission[]) {
    const known = new Set(transmissions.value.map((t) => t.id))
    const added = timed(list).filter((t) => !known.has(t.id))
    if (!added.length) return
    transmissions.value = [...transmissions.value, ...added].sort((a, b) => a.since - b.since)
    for (const t of added) {
      const key = keyOf(t.frequency)
      if (order.value.includes(key)) continue
      order.value = [...order.value, key]
      engine?.setRadio(order.value.length, volume.value, 0)
      applyBand(key, order.value.length)
    }
  }

  /** Another side's radio: nothing of the one before goes on. */
  function reset() {
    generation++
    track?.pause()
    setTrackGate(false)
    for (const id of [...running.keys()]) stop(id)
    loads.clear()
    clips.clear()
    tracks.value = []
    transmissions.value = []
    order.value = []
    trackUrl = null
    trackBand = ''
  }

  function dispose() {
    reset()
    engine?.close()
    engine = null
    track = null
  }

  onBeforeUnmount(dispose)

  return {
    muted,
    volume,
    effects,
    agc,
    tracks,
    transmissions,
    frequencies,
    speakers,
    speaking,
    audible,
    addTransmissions,
    reset,
    dispose,
    sync,
  }
}

export type ReplayRadio = ReturnType<typeof useReplayRadio>

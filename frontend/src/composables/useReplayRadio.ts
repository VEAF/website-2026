// The radio of the SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03), kept on the player's clock.
//
// Two sources, one behaviour:
// * a saved recording plays its own copy (D14): one mixed track per side, whose second n is the track's `since` + n;
//   the audio element follows the clock, set again when it drifts;
// * a buffer plays its radio straight from the SRS gateway (D14a): each transmission on its own, a few seconds of audio
//   fetched just before it starts, played from where the clock is.
// The radio plays at ×1 and ×2 only (RADIO_MAX_SPEED): faster, nobody understands the voices. Who speaks at the
// moment shown lights up on the map, as on the live radio, played or not.
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { Speaker } from '@/utils/campaignSpeaking'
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
}

/** The audio element is set again when it is this far from the clock, in seconds. */
export const DRIFT_S = 0.35
/** A buffer's transmission is fetched this long before it starts. */
export const PRELOAD_MS = 15_000

export function timed(list: ReplayTransmission[]): TimedTransmission[] {
  return list
    .map((t) => ({ id: t.id, since: Date.parse(t.started_at), until: Date.parse(t.ended_at), sender: t.sender }))
    .filter((t) => Number.isFinite(t.since) && Number.isFinite(t.until))
}

export interface ReplayRadioOptions {
  time: Ref<number>
  playing: Ref<boolean>
  speed: Ref<number>
  // a buffer's transmission as a URL the audio element plays (an object URL of the fetched audio)
  loadAudio?: (id: number) => Promise<string>
  makeAudio?: () => AudioLike
  releaseUrl?: (url: string) => void
}

export function useReplayRadio(options: ReplayRadioOptions) {
  const { time, playing, speed } = options
  const makeAudio = options.makeAudio ?? (() => new Audio() as AudioLike)
  const release = options.releaseUrl ?? ((url: string) => URL.revokeObjectURL(url))

  const muted = ref(false)
  const tracks = ref<ReplayTrack[]>([])
  const transmissions = ref<TimedTransmission[]>([])

  const audible = computed(() => playing.value && !muted.value && speed.value <= RADIO_MAX_SPEED)
  // who speaks at the moment shown, as the live radio says it (the map lights their aircraft)
  const speaking = computed<TimedTransmission[]>(() =>
    transmissions.value.filter((t) => t.since <= time.value && time.value < t.until),
  )
  const speakers = computed<Speaker[]>(() => {
    const names = new Set(speaking.value.map((t) => t.sender).filter((s): s is string => !!s))
    return [...names].map((name) => ({ name, guard: false }))
  })

  // --- a saved recording's tracks
  let track: AudioLike | null = null
  let trackUrl: string | null = null

  function syncTrack() {
    const t = time.value
    const current = tracks.value.find((k) => t >= k.since && t < k.until)
    if (!audible.value || !current) {
      track?.pause()
      return
    }
    if (!track) track = makeAudio()
    if (trackUrl !== current.url) {
      trackUrl = current.url
      track.src = current.url
    }
    const expected = (t - current.since) / 1000
    if (Math.abs(track.currentTime - expected) > DRIFT_S) track.currentTime = expected
    track.playbackRate = speed.value
    if (track.paused) track.play().catch(() => {})
  }

  // --- a buffer's transmissions
  const urls = new Map<number, Promise<string | null>>()
  const loaded = new Map<number, string>()
  const playingNow = new Map<number, AudioLike>()

  function load(id: number) {
    if (urls.has(id) || !options.loadAudio) return
    const asked = options.loadAudio(id).then(
      (url) => {
        loaded.set(id, url)
        return url
      },
      () => null, // gone from the gateway, or refused: that transmission stays silent
    )
    urls.set(id, asked)
    // once it is there, it starts where the clock is
    void asked.then(() => syncTransmissions())
  }

  function syncTransmissions() {
    const t = time.value
    const on = audible.value
    const now = new Set(on ? speaking.value.map((x) => x.id) : [])
    for (const [id, audio] of playingNow) {
      if (!now.has(id)) {
        audio.pause()
        playingNow.delete(id)
      }
    }
    for (const x of transmissions.value) {
      if (x.since > t && x.since - t <= PRELOAD_MS) load(x.id)
    }
    if (!on) return
    for (const x of speaking.value) {
      load(x.id)
      const url = loaded.get(x.id)
      if (!url) continue
      let audio = playingNow.get(x.id)
      if (!audio) {
        audio = makeAudio()
        audio.src = url
        playingNow.set(x.id, audio)
      }
      const expected = (t - x.since) / 1000
      if (Math.abs(audio.currentTime - expected) > DRIFT_S) audio.currentTime = expected
      audio.playbackRate = speed.value
      if (audio.paused) audio.play().catch(() => {})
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
    if (added.length) transmissions.value = [...transmissions.value, ...added].sort((a, b) => a.since - b.since)
  }

  /** Another side's radio: nothing of the one before goes on. */
  function reset() {
    track?.pause()
    for (const audio of playingNow.values()) audio.pause()
    playingNow.clear()
    tracks.value = []
    transmissions.value = []
    trackUrl = null
  }

  function dispose() {
    reset()
    for (const url of loaded.values()) release(url)
    loaded.clear()
    urls.clear()
  }

  onBeforeUnmount(dispose)

  return { muted, tracks, transmissions, speakers, speaking, audible, addTransmissions, reset, dispose, sync }
}

// The timeshift of the live campaign map (VMCT FEAT-SITAC-FLIGHT-RECORDING 08), like a TV's: watching live, a step
// back plays the server's rolling buffer at ×1 in the past (« Différé −0:30 »); the time bar goes anywhere in it; « DIRECT »
// comes back to the real time, and a speed above ×1 catches up and comes back by itself. For ROLE_SITAC_BUFFER (D8): the
// backend checks it on every read.
//
// What it plays is the player's own (`useReplayPlayback`): its windows, the buffer's radio from the SRS gateway, the
// latest seek winning. While live, only the buffer's time axis, marks and list of transmissions (ticket 11: drawn on
// the slim bar, what the last read added) are read, every LIVE_REFRESH_MS; shifted, every SHIFTED_REFRESH_MS, so the
// clock never runs out of what the buffer holds.
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { useReplayPlayback } from '@/composables/useReplayPlayback'
import type { ReplayView } from '@/types/sitacReplay'

/** A step back, and the left arrow */
export const STEP_MS = 30_000
export const LIVE_REFRESH_MS = 30_000
export const SHIFTED_REFRESH_MS = 5_000
/** The buffer is on disk up to 10 s late (SITAC_RECORDING_FLUSH_SECONDS), read every SHIFTED_REFRESH_MS: a step back
 * from live lands at least this far from the end of what it holds */
export const EDGE_MARGIN_MS = 15_000
/** Faster than ×1, the timeshift comes back live this close to the end of the buffer */
export const CATCH_UP_MS = 5_000

export interface TimeshiftOptions {
  /** the buffer's server, null when the visitor may not watch it or the server is not recorded */
  serverId: Ref<number | null>
  view: Ref<ReplayView>
  /** the live map's key: the SITAC's objects of the moment are shown under it */
  liveKey: () => string
  /** the profile shown carries the controller's tools (FEAT-SITAC-REPLAY-LIVE-TOOLS 04) */
  controllerView?: () => boolean
  now?: () => number
}

export function useTimeshift(options: TimeshiftOptions) {
  const now = options.now ?? (() => Date.now())
  const enabled = computed(() => options.serverId.value !== null)
  const shifted = ref(false)
  const playback = useReplayPlayback({
    kind: 'buffer',
    id: () => options.serverId.value,
    view: options.view,
    active: shifted,
    objectsKey: options.liveKey,
    controllerView: options.controllerView,
  })
  const { clock, spans } = playback
  const end = computed(() => spans.value[spans.value.length - 1]?.until ?? null)

  // --- the buffer's time axis, read again while the page is open
  let timer: ReturnType<typeof setTimeout> | null = null
  let loads = 0
  async function load() {
    if (timer) clearTimeout(timer)
    timer = null
    if (!enabled.value) return
    const mine = ++loads
    await playback.loadInfo(false)
    // a newer read was started meanwhile (the timeshift taken or left): it schedules the next one
    if (mine !== loads || !enabled.value) return
    timer = setTimeout(load, shifted.value ? SHIFTED_REFRESH_MS : LIVE_REFRESH_MS)
  }
  watch(options.serverId, (id, before) => {
    if (id !== before) {
      goLive()
      playback.info.value = null
    }
    void load()
  })
  watch(shifted, () => void load())

  // --- how far behind: the real time ticks while shifted, paused or not
  const nowMs = ref(now())
  let ticker: ReturnType<typeof setInterval> | null = null
  watch(shifted, (on) => {
    if (ticker) clearInterval(ticker)
    ticker = null
    nowMs.value = now()
    if (on) ticker = setInterval(() => (nowMs.value = now()), 1000)
  })
  const delayMs = computed(() => (shifted.value ? Math.max(0, nowMs.value - clock.time.value) : 0))

  /** Play from *time* (ms) at ×1, at least EDGE_MARGIN_MS before the end of the buffer. */
  function shiftTo(time: number) {
    if (!enabled.value || !spans.value.length) return
    clock.setSpeed(1)
    // at the very end the clock would start over from the oldest moment (`useReplayClock.play`), up to 2 h back
    const last = end.value
    clock.seek(last === null ? time : Math.max(spans.value[0].since, Math.min(time, last - EDGE_MARGIN_MS)))
    shifted.value = true
    clock.play()
  }

  /** ⏪: from live, 30 s back; shifted, 30 s further back in flight time. */
  function stepBack() {
    if (shifted.value) {
      clock.jump(-STEP_MS / 1000)
      return
    }
    if (end.value === null) return
    shiftTo(now() - STEP_MS)
  }

  /** « DIRECT »: the real time again. */
  function goLive() {
    clock.pause()
    shifted.value = false
  }

  // caught up: the clock at the end of what the buffer holds (it stops there), or close to it faster than ×1
  watch([clock.time, clock.playing], () => {
    if (!shifted.value || end.value === null) return
    if (clock.atEnd.value || (clock.speed.value > 1 && end.value - clock.time.value <= CATCH_UP_MS)) goLive()
  })

  // the left arrow steps back, unless it moves the map or a field's cursor
  function onKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' || event.altKey || event.ctrlKey || event.metaKey || !enabled.value) return
    const target = event.target as HTMLElement | null
    if (target?.closest('input, select, textarea, [contenteditable], .leaflet-container')) return
    event.preventDefault()
    stepBack()
  }
  onMounted(() => {
    window.addEventListener('keydown', onKey)
    void load()
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKey)
    if (timer) clearTimeout(timer)
    if (ticker) clearInterval(ticker)
    loads++
    clock.pause()
  })

  return { enabled, shifted, playback, end, delayMs, shiftTo, stepBack, goLive, load }
}

export type Timeshift = ReturnType<typeof useTimeshift>

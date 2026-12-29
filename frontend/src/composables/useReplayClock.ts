// The clock of the SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): play and pause, the speeds, a jump to a
// moment. It runs over the stretches of flight only: at the end of one it goes on at the start of the next, the pause
// between them (nobody on the server, a restart) skipped. Times in ms.
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { flightOf, offsetOf, timeAt, type Span } from '@/utils/bufferTimeline'
import { settle, spanAt, SPEEDS, type Speed } from '@/utils/sitacReplay'

export const TICK_MS = 100

export function useReplayClock(spans: Ref<Span[]>, now: () => number = () => performance.now()) {
  const time = ref(spans.value[0]?.since ?? 0)
  const playing = ref(false)
  const speed = ref<Speed>(1)
  let timer: ReturnType<typeof setInterval> | null = null
  let last = 0

  const total = computed(() => flightOf(spans.value))
  // the moment on the time bar: ms of flight from the first stretch
  const offset = computed(() => offsetOf(spans.value, time.value))
  const atEnd = computed(() => {
    const end = spans.value[spans.value.length - 1]?.until
    return end !== undefined && time.value >= end
  })

  /** Move the clock *ms* forward, over the pauses; at the end of the last stretch it stops. */
  function advance(ms: number) {
    const list = spans.value
    if (!list.length) return
    const span = spanAt(list, time.value)
    let next = time.value + ms
    if (span && next >= span.until) {
      const following = list[list.indexOf(span) + 1]
      if (following) next = following.since
      else {
        next = span.until
        pause()
      }
    }
    time.value = settle(list, next)
  }

  function tick() {
    const at = now()
    const elapsed = at - last
    last = at
    advance(elapsed * speed.value)
  }

  /** The moment between two ticks, for what moves at each frame of the screen; inside the stretch being played. */
  function exact(): number {
    if (!playing.value) return time.value
    const next = time.value + Math.max(0, now() - last) * speed.value
    const span = spanAt(spans.value, time.value)
    return span ? Math.min(next, span.until) : next
  }

  function play() {
    if (playing.value || !spans.value.length) return
    if (atEnd.value) time.value = spans.value[0].since
    playing.value = true
    last = now()
    timer = setInterval(tick, TICK_MS)
  }

  function pause() {
    playing.value = false
    if (timer) clearInterval(timer)
    timer = null
  }

  function toggle() {
    if (playing.value) pause()
    else play()
  }

  /** Go to a moment (ms); one in a pause goes to the start of the stretch after it. */
  function seek(moment: number) {
    time.value = settle(spans.value, moment)
    last = now()
  }

  /** Go to a moment on the time bar: ms of flight from the first stretch. */
  function seekOffset(flight: number) {
    seek(timeAt(spans.value, Math.max(0, Math.min(flight, total.value))))
  }

  /** Jump *seconds* forward (or back) in flight time. */
  function jump(seconds: number) {
    seekOffset(offset.value + seconds * 1000)
  }

  function setSpeed(value: number) {
    if (!(SPEEDS as readonly number[]).includes(value)) return
    // the time since the last tick was played at the speed left
    if (playing.value) tick()
    speed.value = value as Speed
  }

  // the buffer goes on and loses its start as it records: the clock stays inside what it holds
  watch(spans, (list) => {
    if (list.length && (time.value < list[0].since || !spanAt(list, time.value))) time.value = settle(list, time.value)
  })

  onBeforeUnmount(pause)

  return { time, exact, playing, speed, total, offset, atEnd, play, pause, toggle, seek, seekOffset, jump, setSpeed, advance }
}

export type ReplayClock = ReturnType<typeof useReplayClock>

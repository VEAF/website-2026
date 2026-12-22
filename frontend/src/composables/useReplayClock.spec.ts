// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { TICK_MS, useReplayClock, type ReplayClock } from '@/composables/useReplayClock'
import type { Span } from '@/utils/bufferTimeline'

const MIN = 60_000
// 10 min of flight from 0, a pause of 20 min, 5 min more from 30 min (ms)
const SPANS: Span[] = [
  { since: 0, until: 10 * MIN },
  { since: 30 * MIN, until: 35 * MIN },
]

let now = 0

function mountClock(spans = ref<Span[]>(SPANS)) {
  let clock!: ReplayClock
  const wrapper = mount(
    defineComponent({
      setup() {
        clock = useReplayClock(spans, () => now)
        return () => h('div')
      },
    }),
  )
  return { clock, wrapper, spans }
}

/** Real time passes: the clock ticks every TICK_MS. */
function pass(ms: number) {
  for (let done = 0; done < ms; done += TICK_MS) {
    now += TICK_MS
    vi.advanceTimersByTime(TICK_MS)
  }
}

describe('useReplayClock', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    now = 0
  })
  afterEach(() => vi.useRealTimers())

  it('plays at its speed', () => {
    const { clock } = mountClock()
    clock.play()
    pass(1000)
    expect(clock.time.value).toBe(1000)
    clock.setSpeed(8)
    pass(1000)
    expect(clock.time.value).toBe(9000)
  })

  it('tells the moment between two ticks, at its speed, never past the end nor back at a change of speed', () => {
    const { clock } = mountClock()
    expect(clock.exact()).toBe(0)
    clock.setSpeed(4)
    clock.play()
    pass(1000)
    now += 50 // half a tick
    expect(clock.time.value).toBe(4000)
    expect(clock.exact()).toBe(4200)
    clock.setSpeed(1)
    expect(clock.exact()).toBe(4200)
    clock.seek(10 * MIN - 20)
    now += 50
    expect(clock.exact()).toBe(10 * MIN)
    clock.pause()
    expect(clock.exact()).toBe(clock.time.value)
  })

  it('refuses a speed the bar does not offer', () => {
    const { clock } = mountClock()
    clock.setSpeed(3)
    expect(clock.speed.value).toBe(1)
  })

  it('jumps over a pause at the end of a stretch', () => {
    const { clock } = mountClock()
    clock.seek(10 * MIN - 500)
    clock.play()
    pass(1000)
    // the end of the stretch reached half-way, the clock goes on from the next one: the pause is not played
    expect(clock.time.value).toBe(30 * MIN + 500)
    expect(clock.playing.value).toBe(true)
  })

  it('stops at the end of the last stretch, and starts again from the first', () => {
    const { clock } = mountClock()
    clock.seek(35 * MIN - 200)
    clock.play()
    pass(1000)
    expect(clock.time.value).toBe(35 * MIN)
    expect(clock.playing.value).toBe(false)
    expect(clock.atEnd.value).toBe(true)
    clock.play()
    expect(clock.time.value).toBe(0)
  })

  it('seeks on the bar in flight time, a pause never shown', () => {
    const { clock } = mountClock()
    clock.seekOffset(12 * MIN)
    expect(clock.time.value).toBe(32 * MIN)
    expect(clock.offset.value).toBe(12 * MIN)
    expect(clock.total.value).toBe(15 * MIN)
    clock.seek(20 * MIN) // in the pause
    expect(clock.time.value).toBe(30 * MIN)
  })

  it('jumps back and forth in seconds of flight', () => {
    const { clock } = mountClock()
    clock.seek(9 * MIN + 50_000)
    clock.jump(30)
    expect(clock.time.value).toBe(30 * MIN + 20_000)
    clock.jump(-30)
    expect(clock.time.value).toBe(9 * MIN + 50_000)
  })

  it('stays inside a buffer that loses its start', async () => {
    const { clock, spans } = mountClock()
    clock.seek(2 * MIN)
    spans.value = [{ since: 5 * MIN, until: 12 * MIN }]
    await nextTick()
    expect(clock.time.value).toBe(5 * MIN)
  })

  it('stops ticking when the player goes', () => {
    const { clock, wrapper } = mountClock()
    clock.play()
    wrapper.unmount()
    expect(clock.playing.value).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})

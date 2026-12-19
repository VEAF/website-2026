// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { DRIFT_S, PRELOAD_MS, useReplayRadio, type AudioLike, type ReplayRadioOptions } from '@/composables/useReplayRadio'
import type { ReplayTransmission } from '@/types/sitacReplay'

class FakeAudio implements AudioLike {
  src = ''
  currentTime = 0
  playbackRate = 1
  paused = true
  plays = 0
  play() {
    this.paused = false
    this.plays++
    return Promise.resolve()
  }
  pause() {
    this.paused = true
  }
}

const T0 = Date.parse('2026-12-19T12:00:00Z')

function transmission(id: number, fromS: number, toS: number, sender: string): ReplayTransmission {
  return {
    id,
    started_at: new Date(T0 + fromS * 1000).toISOString(),
    ended_at: new Date(T0 + toS * 1000).toISOString(),
    coalition: 2,
    sender,
    unit: 'F-16C_50',
    frequency_mhz: 251,
    kind: 'srs',
  }
}

function mountRadio(extra: Partial<ReplayRadioOptions> = {}) {
  const time = ref(T0)
  const playing = ref(false)
  const speed = ref(1)
  const audios: FakeAudio[] = []
  let radio!: ReturnType<typeof useReplayRadio>
  mount(
    defineComponent({
      setup() {
        radio = useReplayRadio({
          time,
          playing,
          speed,
          makeAudio: () => {
            const audio = new FakeAudio()
            audios.push(audio)
            return audio
          },
          ...extra,
        })
        return () => h('div')
      },
    }),
  )
  return { radio, time, playing, speed, audios }
}

describe('useReplayRadio: a saved recording', () => {
  it("plays its side's track where the clock is, and sets it again when it drifts", async () => {
    const { radio, time, playing, audios } = mountRadio()
    radio.tracks.value = [{ since: T0, until: T0 + 600_000, url: '/blue.ogg' }]
    time.value = T0 + 42_000
    playing.value = true
    await nextTick()
    expect(audios).toHaveLength(1)
    expect(audios[0].src).toBe('/blue.ogg')
    expect(audios[0].currentTime).toBe(42)
    expect(audios[0].paused).toBe(false)

    // the audio runs a little ahead: it is left alone; too far, it is set again
    audios[0].currentTime = 43 + DRIFT_S / 2
    time.value = T0 + 43_000
    await nextTick()
    expect(audios[0].currentTime).toBe(43 + DRIFT_S / 2)
    audios[0].currentTime = 50
    time.value = T0 + 44_000
    await nextTick()
    expect(audios[0].currentTime).toBe(44)
  })

  it('is silent when paused, muted or faster than ×2, the speakers still lit', async () => {
    const { radio, time, playing, speed, audios } = mountRadio()
    radio.tracks.value = [{ since: T0, until: T0 + 600_000, url: '/blue.ogg' }]
    radio.addTransmissions([transmission(1, 10, 14, 'Zip')])
    playing.value = true
    time.value = T0 + 11_000
    await nextTick()
    expect(audios[0].paused).toBe(false)

    speed.value = 4
    await nextTick()
    expect(audios[0].paused).toBe(true)
    expect(radio.speakers.value).toEqual([{ name: 'Zip', guard: false }])

    speed.value = 2
    await nextTick()
    expect(audios[0].paused).toBe(false)
    expect(audios[0].playbackRate).toBe(2)

    radio.muted.value = true
    await nextTick()
    expect(audios[0].paused).toBe(true)
  })

  it('lights who speaks at the moment shown, once each', async () => {
    const { radio, time } = mountRadio()
    radio.addTransmissions([transmission(1, 10, 14, 'Zip'), transmission(2, 12, 13, 'Zip'), transmission(3, 20, 22, 'Ivan')])
    radio.addTransmissions([transmission(3, 20, 22, 'Ivan')]) // listed again for the next window
    expect(radio.transmissions.value).toHaveLength(3)
    time.value = T0 + 12_500
    expect(radio.speakers.value).toEqual([{ name: 'Zip', guard: false }])
    time.value = T0 + 16_000
    expect(radio.speakers.value).toEqual([])
  })
})

describe('useReplayRadio: a buffer, from the gateway', () => {
  it('fetches a transmission just before it starts and plays it from where the clock is', async () => {
    const asked: number[] = []
    const { radio, time, playing, audios } = mountRadio({
      loadAudio: async (id) => {
        asked.push(id)
        return `blob:${id}`
      },
    })
    radio.addTransmissions([transmission(7, 30, 34, 'Zip'), transmission(8, 300, 302, 'Fullgas')])
    playing.value = true
    time.value = T0 + 30_000 - PRELOAD_MS + 1000
    await flushPromises()
    expect(asked).toEqual([7]) // the one far ahead waits
    expect(audios).toHaveLength(0)

    time.value = T0 + 31_500
    await flushPromises()
    expect(audios).toHaveLength(1)
    expect(audios[0].src).toBe('blob:7')
    expect(audios[0].currentTime).toBe(1.5)
    expect(audios[0].paused).toBe(false)

    time.value = T0 + 40_000 // it ended
    await flushPromises()
    expect(audios[0].paused).toBe(true)
  })

  it('stays silent on a transmission the gateway lost', async () => {
    const { radio, time, playing, audios } = mountRadio({ loadAudio: () => Promise.reject(new Error('gone')) })
    radio.addTransmissions([transmission(7, 30, 34, 'Zip')])
    playing.value = true
    time.value = T0 + 31_000
    await flushPromises()
    expect(audios).toHaveLength(0)
    expect(radio.speakers.value).toEqual([{ name: 'Zip', guard: false }])
  })

  it("forgets a side's radio for the other one, and lets the fetched audio go", async () => {
    const released: string[] = []
    const { radio, time, playing, audios } = mountRadio({
      loadAudio: async (id) => `blob:${id}`,
      releaseUrl: (url) => released.push(url),
    })
    radio.addTransmissions([transmission(7, 30, 34, 'Zip')])
    playing.value = true
    time.value = T0 + 31_000
    await flushPromises()
    radio.reset()
    expect(audios[0].paused).toBe(true)
    expect(radio.transmissions.value).toEqual([])
    radio.dispose()
    expect(released).toEqual(['blob:7'])
  })
})

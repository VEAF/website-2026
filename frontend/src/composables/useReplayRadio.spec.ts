// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import {
  DRIFT_S,
  KEEP_BEHIND_MS,
  PRELOAD_MS,
  TRACK_RADIO,
  modulationOf,
  useReplayRadio,
  type AudioLike,
  type ReplayRadioOptions,
} from '@/composables/useReplayRadio'
import type { ReplayTransmission } from '@/types/sitacReplay'
import type { ReplayAudio } from '@/utils/liveRadioAudio'
import type { FxModulation } from '@/utils/radioDsp'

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

/** The live radio's audio as the replayed radio drives it: what it was told, and the clips playing. */
class FakeEngine implements ReplayAudio {
  effects: boolean | null = null
  agc: boolean | null = null
  volumes = new Map<number, number>()
  bands = new Map<number, string>()
  gates: [number, boolean][] = []
  tracks: [number, unknown][] = []
  clips: { radio: number; clip: AudioBuffer; offset: number; rate: number; sender: string; stopped: boolean }[] = []
  closed = false
  setRadio(index: number, volume: number) {
    this.volumes.set(index, volume)
  }
  setBand(index: number, freq: number, modulation: FxModulation) {
    this.bands.set(index, `${freq}/${modulation}`)
  }
  setEffects(on: boolean) {
    this.effects = on
  }
  setAgc(on: boolean) {
    this.agc = on
  }
  decode(data: ArrayBuffer) {
    return Promise.resolve({ duration: data.byteLength } as unknown as AudioBuffer)
  }
  playClip(radio: number, clip: AudioBuffer, offset: number, rate: number, sender: string) {
    const playing = { radio, clip, offset, rate, sender, stopped: false }
    this.clips.push(playing)
    return () => {
      playing.stopped = true
    }
  }
  attachTrack(index: number, element: HTMLMediaElement) {
    this.tracks.push([index, element])
  }
  setGate(index: number, on: boolean) {
    this.gates.push([index, on])
  }
  close() {
    this.closed = true
  }
  get live() {
    return this.clips.filter((c) => !c.stopped)
  }
}

const T0 = Date.parse('2026-12-19T12:00:00Z')

function transmission(
  id: number,
  fromS: number,
  toS: number,
  sender: string,
  extra: Partial<ReplayTransmission> = {},
): ReplayTransmission {
  return {
    id,
    started_at: new Date(T0 + fromS * 1000).toISOString(),
    ended_at: new Date(T0 + toS * 1000).toISOString(),
    coalition: 2,
    sender,
    unit: 'F-16C_50',
    frequency_mhz: 251,
    kind: 'srs',
    ...extra,
  }
}

/** A transmission's audio as fetched: its size stands for its length in the fake engine. */
const audioOf = async () => new ArrayBuffer(4)

function mountRadio(extra: Partial<ReplayRadioOptions> = {}) {
  const time = ref(T0)
  const playing = ref(false)
  const speed = ref(1)
  const audios: FakeAudio[] = []
  const engines: FakeEngine[] = []
  let clock = 0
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
          makeEngine: () => {
            const engine = new FakeEngine()
            engines.push(engine)
            return engine
          },
          now: () => clock,
          ...extra,
        })
        return () => h('div')
      },
    }),
  )
  return {
    radio,
    time,
    playing,
    speed,
    audios,
    engines,
    tick: (ms: number) => {
      clock += ms
      time.value += ms
    },
  }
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
    expect(radio.speakers.value).toEqual([{ name: 'Zip', guard: false, colour: 'green' }])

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
    expect(radio.speakers.value).toEqual([{ name: 'Zip', guard: false, colour: 'green' }])
    time.value = T0 + 16_000
    expect(radio.speakers.value).toEqual([])
  })
})

describe('useReplayRadio: a buffer, from the gateway', () => {
  it('fetches a transmission just before it starts and plays it through the live radio, from where the clock is', async () => {
    const asked: number[] = []
    const { radio, time, playing, engines } = mountRadio({
      loadAudio: async (id) => {
        asked.push(id)
        return new ArrayBuffer(4)
      },
    })
    radio.addTransmissions([transmission(7, 30, 34, 'Zip'), transmission(8, 300, 302, 'Fullgas')])
    playing.value = true
    time.value = T0 + 30_000 - PRELOAD_MS + 1000
    await flushPromises()
    expect(asked).toEqual([7]) // the one far ahead waits
    expect(engines[0].clips).toHaveLength(0)

    time.value = T0 + 31_500
    await flushPromises()
    const [clip] = engines[0].live
    expect(clip).toMatchObject({ radio: 1, offset: 1.5, rate: 1, sender: 'Zip' })
    // the frequency's band sets the radio's noise and tone
    expect(engines[0].bands.get(1)).toBe('251/AM')

    time.value = T0 + 40_000 // it ended
    await flushPromises()
    expect(engines[0].live).toHaveLength(0)
  })

  it('starts the clip again on a seek or a new speed, not while it keeps up with the clock', async () => {
    const { radio, time, playing, speed, engines, tick } = mountRadio({ loadAudio: audioOf })
    radio.addTransmissions([transmission(7, 30, 40, 'Zip')])
    playing.value = true
    time.value = T0 + 31_000
    await flushPromises()
    expect(engines[0].clips).toHaveLength(1)

    tick(500) // it plays on
    await flushPromises()
    expect(engines[0].clips).toHaveLength(1)

    time.value = T0 + 36_000 // a seek
    await flushPromises()
    expect(engines[0].live.map((c) => c.offset)).toEqual([6])

    speed.value = 2
    await flushPromises()
    expect(engines[0].live.map((c) => c.rate)).toEqual([2])
    expect(engines[0].clips).toHaveLength(3)
  })

  it('stays silent on a transmission the gateway lost', async () => {
    const { radio, time, playing, engines } = mountRadio({ loadAudio: () => Promise.reject(new Error('gone')) })
    radio.addTransmissions([transmission(7, 30, 34, 'Zip')])
    playing.value = true
    time.value = T0 + 31_000
    await flushPromises()
    expect(engines.flatMap((e) => e.clips)).toHaveLength(0)
    expect(radio.speakers.value).toEqual([{ name: 'Zip', guard: false, colour: 'green' }])
  })

  it("forgets a side's radio for the other one, and closes the audio when the player goes", async () => {
    const { radio, time, playing, engines } = mountRadio({ loadAudio: audioOf })
    radio.addTransmissions([transmission(7, 30, 34, 'Zip')])
    playing.value = true
    time.value = T0 + 31_000
    await flushPromises()
    radio.reset()
    expect(engines[0].live).toHaveLength(0)
    expect(radio.transmissions.value).toEqual([])
    expect(radio.frequencies.value).toEqual([])
    radio.dispose()
    expect(engines[0].closed).toBe(true)
  })

  it('lets the audio of a transmission far behind the clock go, and fetches it again on the way back', async () => {
    const asked: number[] = []
    const { radio, time, playing } = mountRadio({
      loadAudio: async (id) => {
        asked.push(id)
        return new ArrayBuffer(4)
      },
    })
    radio.addTransmissions([transmission(7, 30, 34, 'Zip')])
    playing.value = true
    time.value = T0 + 31_000
    await flushPromises()
    time.value = T0 + 34_000 + KEEP_BEHIND_MS + 1000
    await flushPromises()
    time.value = T0 + 32_000
    await flushPromises()
    expect(asked).toEqual([7, 7])
  })
})

describe('useReplayRadio: the live radio\'s sound', () => {
  it("takes the live radio's « Effets radio » and gain choices, and keeps its own volume", async () => {
    localStorage.setItem('veaf.liveRadio.effects', 'off')
    localStorage.removeItem('veaf.liveRadio.agc')
    localStorage.removeItem('veaf.sitacReplay.volume')
    const { radio, time, playing, engines } = mountRadio({ loadAudio: audioOf })
    expect(radio.effects.value).toBe(false)
    expect(radio.agc.value).toBe(true)
    expect(radio.volume.value).toBe(1)
    radio.addTransmissions([transmission(7, 30, 34, 'Zip')])
    playing.value = true
    time.value = T0 + 31_000
    await flushPromises()
    expect(engines[0]).toMatchObject({ effects: false, agc: true })

    radio.effects.value = true
    radio.volume.value = 0.5
    await nextTick()
    // the same stored choice as the live radio's checkbox
    expect(localStorage.getItem('veaf.liveRadio.effects')).toBe('on')
    expect(engines[0].effects).toBe(true)
    expect(localStorage.getItem('veaf.sitacReplay.volume')).toBe('0.5')
    expect(engines[0].volumes.get(TRACK_RADIO)).toBe(0.5)
    expect(engines[0].volumes.get(1)).toBe(0.5)
  })

  it("routes a saved recording's track into the live radio, its gate and band on the transmission of the moment", async () => {
    const { radio, time, playing, audios, engines } = mountRadio()
    radio.tracks.value = [{ since: T0, until: T0 + 600_000, url: '/blue.ogg' }]
    radio.addTransmissions([transmission(1, 10, 14, 'Zip', { frequency_mhz: 30.5, modulation: 'FM' })])
    playing.value = true
    time.value = T0 + 5_000
    await nextTick()
    expect(engines[0].tracks).toEqual([[TRACK_RADIO, audios[0]]])
    time.value = T0 + 11_000
    await nextTick()
    expect(engines[0].gates.at(-1)).toEqual([TRACK_RADIO, true])
    expect(engines[0].bands.get(TRACK_RADIO)).toBe('30.5/FM')
    time.value = T0 + 15_000
    await nextTick()
    expect(engines[0].gates.at(-1)).toEqual([TRACK_RADIO, false])
  })
})

describe('useReplayRadio: who speaks, on which frequency', () => {
  it('lists the frequencies of the period, read-only, the active one lit with who speaks', () => {
    const { radio, time } = mountRadio()
    radio.addTransmissions([
      transmission(1, 10, 14, 'Paluche'),
      transmission(2, 12, 13, 'WEB Zip', { kind: 'web', frequency_mhz: 290 }),
      transmission(3, 20, 22, 'Fullgas', { frequency_mhz: 243 }),
      transmission(4, 30, 32, 'Ivan', { frequency_mhz: 30, modulation: null }),
    ])
    time.value = T0 + 12_500
    const rows = radio.frequencies.value
    // sorted by frequency, each its colour in the order first heard
    expect(rows.map((r) => [r.freq_mhz, r.modulation, r.colour, r.guard])).toEqual([
      [30, 'FM', 'cyan', false],
      [243, 'AM', 'purple', true],
      [251, 'AM', 'green', false],
      [290, 'AM', 'orange', false],
    ])
    expect(rows.find((r) => r.freq_mhz === 251)?.speaking).toEqual([{ name: 'Paluche', web: false }])
    expect(rows.find((r) => r.freq_mhz === 290)?.speaking).toEqual([{ name: 'WEB Zip', web: true }])
    expect(rows.find((r) => r.freq_mhz === 243)?.speaking).toEqual([])
  })

  it("lights the aircraft of who speaks, in their frequency's colour, red on the guard; someone on the site's radio has none", () => {
    const { radio, time } = mountRadio()
    radio.addTransmissions([
      transmission(1, 10, 14, 'Paluche'),
      transmission(2, 10, 14, 'WEB Zip', { kind: 'web', frequency_mhz: 290 }),
      transmission(3, 10, 14, 'Fullgas', { frequency_mhz: 243 }),
    ])
    time.value = T0 + 11_000
    expect(radio.speakers.value).toEqual([
      { name: 'Paluche', guard: false, colour: 'green' },
      { name: 'Fullgas', guard: true, colour: 'purple' },
    ])
  })

  it('takes the modulation the gateway gave, else the usual one of the band', () => {
    expect(modulationOf({ frequency_mhz: 251, modulation: 'FM' })).toBe('FM')
    expect(modulationOf({ frequency_mhz: 30, modulation: undefined })).toBe('FM')
    expect(modulationOf({ frequency_mhz: 124, modulation: null })).toBe('AM')
    expect(modulationOf({ frequency_mhz: null, modulation: 'xx' })).toBe('AM')
  })
})

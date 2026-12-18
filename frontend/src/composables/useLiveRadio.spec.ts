// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { RADIO_PTT_KEY } from '@/utils/pttKeys'
import { RADIO_COLOURS_KEY } from '@/utils/radioColours'
import { flushPromises, mount } from '@vue/test-utils'
import { AxiosError, AxiosHeaders } from 'axios'
import {
  AGC_KEY,
  DEFAULT_PTT_KEY,
  ECHO_KEY,
  EFFECTS_KEY,
  OLD_GATEWAY,
  PILOT_GONE_MS,
  PTT_KEY,
  keyLabel,
  useLiveRadio,
  validPttKey,
} from '@/composables/useLiveRadio'
import type { LiveAudio } from '@/utils/liveRadioAudio'

vi.mock('@/api/radio', () => ({ openLiveRadio: vi.fn(), getRadioAirbases: vi.fn(async () => []),
  getRadioChannels: vi.fn(async () => ({ server_name: 'x', theatre: null, seq: null, channels: [] })),
}))
import { getRadioAirbases, getRadioChannels, openLiveRadio } from '@/api/radio'

const TICKET = {
  ticket: 'jeton-secret',
  expires_in: 60,
  ws_path: '/srs/ws',
  callsign: 'WEB Zip',
  srs_port: 5102,
  transmit: true,
  guard: false,
  tx_per_minute: 10,
}

const HELLO = {
  type: 'hello',
  callsign: 'WEB Zip',
  srs_port: 5102,
  transmit: true,
  guard: false,
  guard_frequencies_mhz: [243, 121.5],
  max_radios: 10,
  max_tx_s: 60,
  tx_per_minute: 10,
  connected: true,
  protocol: 2,
}

class FakeSocket {
  static OPEN = 1
  readyState = 1
  binaryType = ''
  sent: unknown[] = []
  closed: number | null = null
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: unknown }) => void) | null = null
  onclose: ((ev: { code: number }) => void) | null = null
  constructor(public url: string) {}
  send(data: unknown) {
    this.sent.push(data)
  }
  close(code: number) {
    this.closed = code
  }
  receive(data: unknown) {
    this.onmessage?.({ data: typeof data === 'object' && !(data instanceof ArrayBuffer) ? JSON.stringify(data) : data })
  }
  json(): Record<string, unknown>[] {
    return this.sent.filter((s) => typeof s === 'string').map((s) => JSON.parse(s as string))
  }
}

function fakeAudio() {
  let onFrame: ((opus: Uint8Array) => void) | null = null
  const audio = {
    micReady: false,
    play: vi.fn(),
    setRadio: vi.fn(),
    setBand: vi.fn(),
    setEffects: vi.fn(),
    setAgc: vi.fn(),
    setEchoCancellation: vi.fn(async () => undefined),
    startMic: vi.fn(async (cb: (opus: Uint8Array) => void) => {
      onFrame = cb
      audio.micReady = true
    }),
    setTransmitting: vi.fn(async () => undefined),
    close: vi.fn(),
    encoded: (opus: Uint8Array) => onFrame?.(opus),
  }
  return audio
}

function voice(mask: number, speaker: number): ArrayBuffer {
  const buffer = new ArrayBuffer(14)
  const view = new DataView(buffer)
  view.setUint8(0, 1)
  view.setUint16(1, mask, true)
  view.setUint32(3, speaker, true)
  view.setUint32(7, 1, true)
  return buffer
}

let socket: FakeSocket
let audio: ReturnType<typeof fakeAudio>
let clock = 0
const store = new Map<string, string>()

function setup() {
  let live!: ReturnType<typeof useLiveRadio>
  const wrapper = mount(
    defineComponent({
      setup() {
        live = useLiveRadio({
          createSocket: (url) => (socket = new FakeSocket(url)) as unknown as WebSocket,
          createAudio: () => (audio = fakeAudio()) as unknown as LiveAudio,
          now: () => clock,
        })
        return () => h('div')
      },
    }),
  )
  return { live, wrapper }
}

async function connected() {
  const ctx = setup()
  await ctx.live.connect('Privé 1')
  socket.onopen?.()
  socket.receive(HELLO)
  return ctx
}

function binary(s: FakeSocket): number[][] {
  return (s.sent.filter((x) => x instanceof Uint8Array) as Uint8Array[]).map((b) => [...b])
}

// Radios as the page shows them, then as the gateway confirms them
function tuneRadios(
  live: ReturnType<typeof useLiveRadio>,
  radios: { freq_mhz: number; modulation?: 'AM' | 'FM'; guard?: boolean; simul?: boolean }[],
) {
  while (live.radios.length < radios.length) live.addRadio()
  radios.forEach((r, i) => Object.assign(live.radios[i], { modulation: 'AM', guard: false, simul: false, ...r }))
  live.tune()
  socket.receive({
    type: 'tuned',
    coalition: 0,
    radios: live.radios.map((r) => ({
      freq_mhz: r.freq_mhz,
      modulation: r.modulation,
      guard_mhz: r.guard ? live.guardFrequency(r) : null,
    })),
  })
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('useLiveRadio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.clear()
    // Node's own (empty) `localStorage` global shadows the DOM one here: a plain in-memory one instead
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    })
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET })
    clock = 0
  })

  it("opens the gateway's WebSocket on the site's origin, sends the ticket first, then tunes", async () => {
    const { live } = await connected()

    expect(openLiveRadio).toHaveBeenCalledWith('Privé 1')
    // Never in the URL: proxies log URLs
    expect(socket.url).toBe(`ws://${window.location.host}/srs/ws`)
    expect(socket.binaryType).toBe('arraybuffer')
    expect(live.state.value).toBe('live')
    expect(live.server.value).toBe('Privé 1')
    expect(live.hello.value?.callsign).toBe('WEB Zip')
    expect(socket.json()).toEqual([
      { type: 'auth', ticket: 'jeton-secret' },
      { type: 'tune', coalition: 0, radios: [{ freq_mhz: 251, modulation: 'AM', guard_mhz: null }] },
    ])
    expect(audio.setRadio).toHaveBeenCalledWith(0, 0.8, 0)
    // Noise and NATO tone follow the band
    expect(audio.setBand).toHaveBeenCalledWith(0, 251, 'AM')
  })

  it('turns effects and automatic gain on by default, like SRS', async () => {
    await connected()

    expect(audio.setEffects).toHaveBeenCalledWith(true)
    expect(audio.setAgc).toHaveBeenCalledWith(true)
  })

  it('keeps the effects and gain choices in the browser and applies them live', async () => {
    // GIVEN a listener who turned the effects off last time
    localStorage.setItem(EFFECTS_KEY, 'off')
    const { live } = await connected()
    expect(live.effects.value).toBe(false)
    expect(audio.setEffects).toHaveBeenCalledWith(false)

    // WHEN they switch the gain off and the effects back on
    live.agc.value = false
    live.effects.value = true
    await nextTick()

    // THEN the audio follows and the browser remembers
    expect(audio.setAgc).toHaveBeenLastCalledWith(false)
    expect(audio.setEffects).toHaveBeenLastCalledWith(true)
    expect(localStorage.getItem(AGC_KEY)).toBe('off')
    expect(localStorage.getItem(EFFECTS_KEY)).toBe('on')
  })

  it('leaves echo cancellation off by default, like SRS, and remembers the choice', async () => {
    const { live } = await connected()
    expect(live.echo.value).toBe(false)
    expect(audio.setEchoCancellation).toHaveBeenCalledWith(false)

    live.echo.value = true
    await nextTick()

    expect(audio.setEchoCancellation).toHaveBeenLastCalledWith(true)
    expect(localStorage.getItem(ECHO_KEY)).toBe('on')
  })

  it("shows the backend's refusal and stays offline", async () => {
    const config = { headers: new AxiosHeaders() }
    vi.mocked(openLiveRadio).mockRejectedValue(
      new AxiosError('x', '429', config, null, {
        status: 429, statusText: '', headers: {}, config, data: { detail: "Trop d'auditeurs" },
      }),
    )
    const { live } = setup()

    await live.connect('Privé 1')

    expect(live.state.value).toBe('idle')
    expect(live.error.value).toBe("Trop d'auditeurs")
  })

  it('refuses to tune a radio without a frequency', async () => {
    const { live } = await connected()
    live.addRadio()

    expect(live.tune()).toBe(false)
    expect(live.error.value).toContain('fréquence')
    expect(socket.json()).toHaveLength(2)
  })

  it('plays a frame on the radios of its mask and shows who talks', async () => {
    const { live } = await connected()
    live.addRadio()
    live.radios[1].freq_mhz = 124
    socket.receive({ type: 'speaker', id: 7, name: 'Zip', coalition: 2 })

    socket.receive(voice(0b10, 7))

    expect(audio.play).toHaveBeenCalledWith(7, expect.any(Uint8Array), [1])
    expect(live.radios[0].speaking).toBeNull()
    expect(live.radios[1].speaking).toBe('Zip')
  })

  it('stops showing the speaker once the frames stop', async () => {
    vi.useFakeTimers()
    try {
      const { live } = await connected()
      socket.receive({ type: 'speaker', id: 7, name: 'Zip', coalition: 2 })
      socket.receive(voice(1, 7))
      clock = 1000
      vi.advanceTimersByTime(200)
      expect(live.radios[0].speaking).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends the encoded microphone on the pressed radio, then stops on release', async () => {
    const { live } = await connected()
    socket.receive({ type: 'tuned', coalition: 0, radios: [{ freq_mhz: 251, modulation: 'AM' }] })

    await live.startTx(0)
    audio.encoded(new Uint8Array([0x0b, 5]))
    await live.stopTx()
    audio.encoded(new Uint8Array([0x0b, 6]))

    // The radio index: SRS's transmit clicks play on it
    expect(audio.setTransmitting).toHaveBeenNthCalledWith(1, true, 0)
    expect(audio.setTransmitting).toHaveBeenNthCalledWith(2, false, 0)
    // Type 2: radio mask, then guard mask
    expect(binary(socket)).toEqual([[2, 1, 0, 0, 0, 0x0b, 5]])
    expect(live.txRadio.value).toBeNull()
  })

  it('does not transmit on a radio the gateway has not tuned', async () => {
    const { live } = await connected()

    await live.startTx(0)

    expect(audio.startMic).not.toHaveBeenCalled()
    expect(live.txRadio.value).toBeNull()
  })

  it("says why the gateway refused a transmission", async () => {
    const { live } = await connected()

    socket.receive({ type: 'tx_denied', radio: 0, reason: 'guard' })

    expect(live.txDenied.value).toBe('La garde est réservée aux administrateurs.')
  })

  it('explains a close by the gateway and frees the audio', async () => {
    const { live } = await connected()

    socket.onclose?.({ code: 4410 })

    expect(live.state.value).toBe('closed')
    expect(live.error.value).toBe('Votre accès à la radio a été coupé.')
    expect(audio.close).toHaveBeenCalled()
  })

  it('closes quietly when the user disconnects or leaves the page', async () => {
    const { live, wrapper } = await connected()

    live.disconnect()
    socket.onclose?.({ code: 1000 })

    expect(socket.closed).toBe(1000)
    expect(live.state.value).toBe('idle')
    expect(live.error.value).toBeNull()

    await live.connect('Privé 1')
    wrapper.unmount()
    await flushPromises()
    expect(socket.closed).toBe(1000)
  })
})

describe('useLiveRadio: races and expiry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('WebSocket', FakeSocket)
    clock = 0
  })

  it('opens nothing when the user disconnects while the ticket is on its way', async () => {
    const pending = deferred<typeof TICKET>()
    vi.mocked(openLiveRadio).mockReturnValue(pending.promise)
    const created = vi.fn()
    let live!: ReturnType<typeof useLiveRadio>
    mount(
      defineComponent({
        setup() {
          live = useLiveRadio({
            createSocket: (url) => {
              created(url)
              return new FakeSocket(url) as unknown as WebSocket
            },
            createAudio: () => fakeAudio() as unknown as LiveAudio,
          })
          return () => h('div')
        },
      }),
    )

    const opening = live.connect('Privé 1')
    live.disconnect()
    pending.resolve({ ...TICKET })
    await opening

    expect(created).not.toHaveBeenCalled()
    expect(live.state.value).toBe('idle')
  })

  it('opens nothing when the page is left while the ticket is on its way', async () => {
    const pending = deferred<typeof TICKET>()
    vi.mocked(openLiveRadio).mockReturnValue(pending.promise)
    const created = vi.fn()
    let live!: ReturnType<typeof useLiveRadio>
    const wrapper = mount(
      defineComponent({
        setup() {
          live = useLiveRadio({
            createSocket: (url) => {
              created(url)
              return new FakeSocket(url) as unknown as WebSocket
            },
            createAudio: () => fakeAudio() as unknown as LiveAudio,
          })
          return () => h('div')
        },
      }),
    )

    const opening = live.connect('Privé 1')
    wrapper.unmount()
    pending.resolve({ ...TICKET })
    await opening

    expect(created).not.toHaveBeenCalled()
  })

  it('asks for a new ticket and reconnects with the same radios when the session expires', async () => {
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET })
    const { live } = await connected()
    live.radios[0].freq_mhz = 124
    const first = socket

    first.onclose?.({ code: 4408 })
    await flushPromises()

    expect(openLiveRadio).toHaveBeenCalledTimes(2)
    expect(socket).not.toBe(first)
    socket.onopen?.()
    socket.receive(HELLO)
    expect(live.state.value).toBe('live')
    expect(live.error.value).toBeNull()
    expect(socket.json()[1]).toEqual({
      type: 'tune',
      coalition: 0,
      radios: [{ freq_mhz: 124, modulation: 'AM', guard_mhz: null }],
    })
  })

  it('ignores the close of an old socket after a reconnection', async () => {
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET })
    const { live } = await connected()
    const old = socket
    live.disconnect()
    await live.connect('Privé 1')
    socket.onopen?.()
    socket.receive(HELLO)

    old.onclose?.({ code: 4410 })

    expect(live.state.value).toBe('live')
    expect(live.error.value).toBeNull()
  })
})

describe('useLiveRadio: AWACS-style watch and transmission', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    })
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET })
    clock = 0
  })

  it('watches the guard of the band of an AM radio, none in FM, like SRS', async () => {
    const { live } = await connected()

    tuneRadios(live, [
      { freq_mhz: 251, guard: true },
      { freq_mhz: 124, guard: true },
      { freq_mhz: 30, modulation: 'FM', guard: true },
    ])

    expect(socket.json().at(-1)!.radios).toEqual([
      { freq_mhz: 251, modulation: 'AM', guard_mhz: 243 },
      { freq_mhz: 124, modulation: 'AM', guard_mhz: 121.5 },
      { freq_mhz: 30, modulation: 'FM', guard_mhz: null },
    ])
  })

  it('shows in red a voice heard on the guard watch', async () => {
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251, guard: true }, { freq_mhz: 124 }])
    socket.receive({ type: 'speaker', id: 3, name: 'Mayday', coalition: 2 })
    const frame = new ArrayBuffer(14)
    const view = new DataView(frame)
    view.setUint8(0, 2)
    view.setUint16(1, 0b01, true)
    view.setUint16(3, 0b01, true)
    view.setUint32(5, 3, true)

    socket.receive(frame)

    expect(live.radios[0].speaking).toBe('Mayday')
    expect(live.radios[0].speakingGuard).toBe(true)
    expect(live.radios[1].speaking).toBeNull()
  })

  it('sends on the pressed radio and the ones in simultaneous transmission, in one frame', async () => {
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251 }, { freq_mhz: 124 }, { freq_mhz: 30, modulation: 'FM', simul: true }])

    await live.startTx(1)
    audio.encoded(new Uint8Array([0x0b]))

    expect(live.selected.value).toBe(1)
    expect(live.txMask.value).toBe(0b110)
    expect(binary(socket)).toEqual([[2, 0b110, 0, 0, 0, 0x0b]])
    // The clicks play on the radio that talks, as in SRS
    expect(audio.setTransmitting).toHaveBeenCalledWith(true, 1)
  })

  it('keeps the guard to admins: the button says why, nothing goes out', async () => {
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251, guard: true }, { freq_mhz: 243, simul: true }])

    expect(live.txPlan(0, true).problem).toBe('La garde est réservée aux administrateurs')
    // A radio in simultaneous transmission set on the guard blocks the transmission too
    expect(live.txPlan(0).problem).toBe('La garde est réservée aux administrateurs')
    await live.startTx(0, true)

    expect(audio.startMic).not.toHaveBeenCalled()
    expect(binary(socket)).toEqual([])
  })

  it('lets an admin talk on the guard frequency of a radio that watches it', async () => {
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET, guard: true })
    const ctx = setup()
    await ctx.live.connect('Privé 1')
    socket.onopen?.()
    socket.receive({ ...HELLO, guard: true })
    tuneRadios(ctx.live, [{ freq_mhz: 251 }])
    expect(ctx.live.txPlan(0, true).problem).toContain('veille')
    tuneRadios(ctx.live, [{ freq_mhz: 251, guard: true }])

    await ctx.live.startTx(0, true)
    audio.encoded(new Uint8Array([0x0b]))

    expect(ctx.live.txOnGuard.value).toBe(true)
    expect(binary(socket)).toEqual([[2, 0, 0, 1, 0, 0x0b]])
  })

  it('keeps the selected radio when a radio before it is removed', async () => {
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251 }, { freq_mhz: 124 }, { freq_mhz: 30 }])
    live.selected.value = 1

    live.removeRadio(0)

    expect(live.selected.value).toBe(0)
    expect(live.radios[live.selected.value].freq_mhz).toBe(124)
  })

  it('moves the keys and the colours up with the radios when one is removed (FEAT-SITAC-CARD-CONTENT 03)', async () => {
    // GIVEN three radios, the third with its key and a colour chosen
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251 }, { freq_mhz: 124 }, { freq_mhz: 30 }])
    live.setRadioPttKey(2, 'KeyC')
    live.setRadioColour(2, 'pink')
    live.setRadioColour(1, 'not-a-colour')

    // WHEN the first one is removed
    live.removeRadio(0)

    // THEN the old third radio, now the second, keeps both, and the browser keeps that
    expect(live.radioPttKeys.value.slice(0, 3)).toEqual([null, 'KeyC', null])
    expect(live.radioColours.value.slice(0, 2)).toEqual(['orange', 'pink'])
    expect(live.radioColours.value.at(-1)).toBe('green')
    expect(JSON.parse(store.get(RADIO_PTT_KEY)!)[1]).toBe('KeyC')
    expect(JSON.parse(store.get(RADIO_COLOURS_KEY)!)[1]).toBe('pink')
  })

  it('drops a press that was released and replaced while the browser asked for the microphone', async () => {
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET, guard: true })
    const ctx = setup()
    await ctx.live.connect('Privé 1')
    socket.onopen?.()
    socket.receive({ ...HELLO, guard: true })
    tuneRadios(ctx.live, [{ freq_mhz: 251, guard: true }])
    const mic = deferred<void>()
    audio.startMic.mockImplementation(async (cb: (opus: Uint8Array) => void) => {
      await mic.promise
      audio.micReady = true
      audio.encoded = (opus: Uint8Array) => cb(opus)
    })

    // GIVEN "Parler" pressed, released, then "Garde" pressed before the microphone answers
    const first = ctx.live.startTx(0)
    await ctx.live.stopTx()
    const second = ctx.live.startTx(0, true)
    mic.resolve()
    await Promise.all([first, second])
    audio.encoded(new Uint8Array([0x0b]))

    // THEN the frames go out on the guard only, after a single start click
    expect(binary(socket)).toEqual([[2, 0, 0, 1, 0, 0x0b]])
    const starts = (audio.setTransmitting.mock.calls as unknown as [boolean, number?][]).filter(([on]) => on)
    expect(starts).toHaveLength(1)
  })

  it('talks type 1 on one radio, without guard, to a gateway older than protocol 2', async () => {
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET, guard: true })
    const ctx = setup()
    await ctx.live.connect('Privé 1')
    socket.onopen?.()
    socket.receive({ ...HELLO, guard: true, protocol: undefined })
    const live = ctx.live
    tuneRadios(live, [{ freq_mhz: 251, guard: true }, { freq_mhz: 124, simul: true }])

    // Such a gateway closes the session on a type 2 frame: no guard watch, no simultaneous radio
    const tune = (socket.sent.filter((x) => typeof x === 'string') as string[]).map((x) => JSON.parse(x)).pop()
    expect(tune.radios.map((r: { guard_mhz: number | null }) => r.guard_mhz)).toEqual([null, null])
    expect(live.multiTx()).toBe(false)
    expect(live.canSimul(1)).toBe(false)
    expect(live.txPlan(0, true).problem).toBe(OLD_GATEWAY)
    await live.startTx(0)
    audio.encoded(new Uint8Array([0x0b]))

    expect(binary(socket)).toEqual([[1, 0, 0x0b]])
  })

  it('bounds the frequencies of one transmission with the limit of the gateway', async () => {
    const { live } = await connected()
    socket.receive({ ...HELLO, max_tx_frequencies: 2 })
    tuneRadios(live, [{ freq_mhz: 251 }, { freq_mhz: 124, simul: true }, { freq_mhz: 30 }])

    // The selected radio plus one in simultaneous transmission
    expect(live.canSimul(2)).toBe(false)
    expect(live.canSimul(1)).toBe(true)
    live.radios[2].simul = true

    expect(live.txPlan(0).problem).toBe('2 fréquences au plus dans une même émission')
  })
})

describe('useLiveRadio: following a pilot, airfield presets, push-to-talk key', () => {
  const PILOT = {
    id: 'guid-zip',
    name: 'Zip',
    coalition: 2,
    unit: 'F-16C_50',
    radios: [
      { index: 1, freq_mhz: 251, modulation: 'AM', guard_mhz: 243, encrypted: false, name: 'UHF' },
      { index: 2, freq_mhz: 124.5, modulation: 'AM', guard_mhz: null, encrypted: false, name: 'VHF' },
      { index: 3, freq_mhz: 30, modulation: 'FM', guard_mhz: null, encrypted: false, name: 'FM' },
    ],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    store.clear()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    })
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET })
    vi.mocked(getRadioAirbases).mockResolvedValue([])
    clock = 0
  })

  function lastTune(): Record<string, unknown> {
    return socket.json().filter((m) => m.type === 'tune').at(-1) as Record<string, unknown>
  }

  it('lists the pilots the gateway sends', async () => {
    const { live } = await connected()

    socket.receive({ type: 'pilots', pilots: [PILOT] })

    expect(live.pilots.value.map((p) => p.name)).toEqual(['Zip'])
  })

  it("takes the followed pilot's radios, guard and coalition, and tunes the gateway", async () => {
    const { live } = await connected()
    socket.receive({ type: 'pilots', pilots: [PILOT] })

    live.follow('guid-zip')

    expect(live.following.value).toBe('guid-zip')
    expect(live.coalition.value).toBe(2)
    expect(lastTune()).toEqual({
      type: 'tune',
      coalition: 2,
      radios: [
        { freq_mhz: 251, modulation: 'AM', guard_mhz: 243 },
        { freq_mhz: 124.5, modulation: 'AM', guard_mhz: null },
        { freq_mhz: 30, modulation: 'FM', guard_mhz: null },
      ],
    })
  })

  it('follows his changes live', async () => {
    const { live } = await connected()
    socket.receive({ type: 'pilots', pilots: [PILOT] })
    live.follow('guid-zip')
    await nextTick()

    const moved = { ...PILOT, radios: [{ ...PILOT.radios[0], freq_mhz: 264 }] }
    socket.receive({ type: 'pilots', pilots: [moved] })
    await nextTick()

    expect(live.following.value).toBe('guid-zip')
    expect(live.radios.map((r) => r.freq_mhz)).toEqual([264])
    expect(lastTune()).toMatchObject({ radios: [{ freq_mhz: 264, modulation: 'AM', guard_mhz: 243 }] })
  })

  it('stops following on a change by hand', async () => {
    const { live } = await connected()
    socket.receive({ type: 'pilots', pilots: [PILOT] })
    live.follow('guid-zip')
    await nextTick()

    live.radios[1].freq_mhz = 133
    await nextTick()

    expect(live.following.value).toBeNull()
    const tunes = socket.json().filter((m) => m.type === 'tune').length
    socket.receive({ type: 'pilots', pilots: [{ ...PILOT, radios: [{ ...PILOT.radios[0], freq_mhz: 264 }] }] })
    await nextTick()
    expect(live.radios[1].freq_mhz).toBe(133)
    expect(socket.json().filter((m) => m.type === 'tune').length).toBe(tunes)
  })

  it('stops following, and says so, when the pilot has left SRS for a few seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { live } = await connected()
      socket.receive({ type: 'pilots', pilots: [PILOT] })
      live.follow('guid-zip')

      socket.receive({ type: 'pilots', pilots: [] })
      expect(live.following.value).toBe('guid-zip')
      vi.advanceTimersByTime(PILOT_GONE_MS)

      expect(live.following.value).toBeNull()
      expect(live.followLost.value).toContain('Zip')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps following through a cut between the gateway and SRS, and takes him back when he reappears', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { live } = await connected()
      socket.receive({ type: 'pilots', pilots: [PILOT] })
      live.follow('guid-zip')

      socket.receive({ type: 'status', connected: false })
      socket.receive({ type: 'pilots', pilots: [] })
      vi.advanceTimersByTime(PILOT_GONE_MS * 3)
      expect(live.following.value).toBe('guid-zip')
      expect(live.followLost.value).toBeNull()

      socket.receive({ type: 'status', connected: true })
      socket.receive({ type: 'pilots', pilots: [{ ...PILOT, radios: [{ ...PILOT.radios[0], freq_mhz: 264 }] }] })
      vi.advanceTimersByTime(PILOT_GONE_MS)
      expect(live.following.value).toBe('guid-zip')
      expect(live.radios.map((r) => r.freq_mhz)).toEqual([264])
    } finally {
      vi.useRealTimers()
    }
  })

  it("takes the followed pilot's new side, without stopping", async () => {
    const { live } = await connected()
    socket.receive({ type: 'pilots', pilots: [PILOT] })
    live.follow('guid-zip')
    await nextTick()

    socket.receive({ type: 'pilots', pilots: [{ ...PILOT, coalition: 1 }] })
    await nextTick()

    expect(live.following.value).toBe('guid-zip')
    expect(live.coalition.value).toBe(1)
    expect(lastTune()).toMatchObject({ coalition: 1 })
  })

  it('stops following when the user changes the coalition by hand', async () => {
    const { live } = await connected()
    socket.receive({ type: 'pilots', pilots: [PILOT] })
    live.follow('guid-zip')
    await nextTick()

    live.coalition.value = 0
    await nextTick()

    expect(live.following.value).toBeNull()
  })

  it('waits for the end of a transmission to take his new frequencies', async () => {
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251 }])
    socket.receive({ type: 'pilots', pilots: [PILOT] })
    live.follow('guid-zip')
    socket.receive({ type: 'tuned', coalition: 2, radios: PILOT.radios.map((r) => ({ freq_mhz: r.freq_mhz, modulation: r.modulation, guard_mhz: r.guard_mhz })) })
    await nextTick()
    await live.startTx(0, false)
    expect(live.txRadio.value).toBe(0)

    socket.receive({ type: 'pilots', pilots: [{ ...PILOT, radios: [{ ...PILOT.radios[0], freq_mhz: 264 }] }] })
    expect(live.radios[0].freq_mhz).toBe(251)

    await live.stopTx()
    expect(live.radios.map((r) => r.freq_mhz)).toEqual([264])
    expect(live.following.value).toBe('guid-zip')
  })

  it('follows the same pilot again after the session expired and reconnected', async () => {
    const { live } = await connected()
    socket.receive({ type: 'pilots', pilots: [PILOT] })
    live.follow('guid-zip')

    socket.onclose?.({ code: 4408 })
    await flushPromises()
    socket.onopen?.()
    socket.receive(HELLO)
    socket.receive({ type: 'pilots', pilots: [PILOT] })

    expect(live.following.value).toBe('guid-zip')
    expect(live.followLost.value).toBeNull()
  })

  it("loads the airfields of the session's server, and says when they are out of reach", async () => {
    const airbases = [{ name: 'Batumi', code: 'UGSB', coalition: 2, vhf_mhz: [131] }]
    vi.mocked(getRadioAirbases).mockResolvedValueOnce(airbases)
    const { live } = await connected()
    await flushPromises()

    expect(getRadioAirbases).toHaveBeenCalledWith('Privé 1')
    expect(live.airbases.value).toEqual(airbases)

    vi.mocked(getRadioAirbases).mockRejectedValueOnce(new Error('down'))
    await live.refreshAirbases()
    expect(live.airbasesError.value).toContain('indisponibles')

    live.disconnect()
    expect(live.airbases.value).toEqual([])
  })

  it("loads the mission's channels of the session's server, and says when they are out of reach", async () => {
    const magic = { side: 'blue', kind: 'support', name: 'Magic', title: 'Magic', freq_mhz: 282.2, modulation: 'AM' as const }
    vi.mocked(getRadioChannels).mockResolvedValueOnce({
      server_name: 'Privé 1',
      theatre: 'Caucasus',
      seq: 7,
      channels: [magic],
    })
    const { live } = await connected()
    await flushPromises()

    expect(getRadioChannels).toHaveBeenCalledWith('Privé 1')
    expect(live.channels.value).toEqual([magic])

    vi.mocked(getRadioChannels).mockRejectedValueOnce(
      new AxiosError('503', '503', undefined, undefined, {
        status: 503,
        data: { detail: 'Les canaux radio de la mission sont indisponibles pour le moment.' },
        statusText: '',
        headers: {},
        config: { headers: new AxiosHeaders() },
      }),
    )
    await live.refreshChannels()
    expect(live.channelsError.value).toContain('indisponibles pour le moment')
    // the last list stays: a bot that blinks does not empty the page
    expect(live.channels.value).toEqual([magic])

    live.disconnect()
    expect(live.channels.value).toEqual([])
  })

  function sentTune(): { type: string; radios: { freq_mhz: number }[] } | undefined {
    const tunes = socket.sent.filter((x) => typeof x === 'string').map((x) => JSON.parse(x as string))
    return tunes.filter((t) => t.type === 'tune').at(-1)
  }

  it('setRadio tunes a radio at once, but never during a transmission nor with a bad frequency', async () => {
    // GIVEN a radio the gateway applied
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251 }])
    socket.sent.length = 0

    // WHEN / THEN
    expect(live.setRadio(0, 40.4, 'FM')).toBeNull()
    expect(live.radios[0].freq_mhz).toBe(40.4)
    expect(live.radios[0].modulation).toBe('FM')
    expect(sentTune()).toMatchObject({ type: 'tune', radios: [{ freq_mhz: 40.4, modulation: 'FM' }] })

    expect(live.setRadio(0, -1, 'AM')).toContain('hors des limites')
    expect(live.setRadio(5, 251, 'AM')).toContain("pas de radio 6")
    live.txRadio.value = 0
    expect(live.setRadio(0, 251, 'AM')).toContain('en émission')
    expect(live.radios[0].freq_mhz).toBe(40.4)
  })

  it('setRadio sends the other radios as applied, and leaves a setting being typed on the page', async () => {
    // GIVEN two applied radios, and the second one being typed, not applied, with a bad value
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251 }, { freq_mhz: 124.5 }])
    live.radios[1].freq_mhz = -3
    socket.sent.length = 0

    // WHEN the first radio is set from a channel
    const problem = live.setRadio(0, 282.2, 'AM')

    // THEN the second radio goes as the gateway has it, and stays as typed on the page
    expect(problem).toBeNull()
    expect(sentTune()?.radios.map((r) => r.freq_mhz)).toEqual([282.2, 124.5])
    expect(live.radios[0].freq_mhz).toBe(282.2)
    expect(live.radios[1].freq_mhz).toBe(-3)
  })

  it('setRadio refuses, without changing the page, while a radio added on the page is not applied', async () => {
    // GIVEN an applied radio and a new one
    const { live } = await connected()
    tuneRadios(live, [{ freq_mhz: 251 }])
    live.addRadio()
    socket.sent.length = 0

    // WHEN
    const problem = live.setRadio(0, 282.2, 'AM')

    // THEN
    expect(problem).toContain("Appliquez d'abord")
    expect(sentTune()).toBeUndefined()
    expect(live.radios[0].freq_mhz).toBe(251)
  })

  it('setRadio does nothing when not connected', () => {
    const { live } = setup()
    expect(live.setRadio(0, 251, 'AM')).toContain("n'est pas connectée")
  })

  it('keeps the push-to-talk key in the browser, and refuses the keys 1 to 0', async () => {
    const { live } = setup()
    expect(live.pttKey.value).toBe(DEFAULT_PTT_KEY)

    expect(live.setPttKey('Digit3')).toContain('déjà prise')
    expect(live.pttKey.value).toBe('Space')
    expect(live.setPttKey('KeyT')).toBeNull()
    expect(live.pttKey.value).toBe('KeyT')
    expect(localStorage.getItem(PTT_KEY)).toBe('KeyT')
    expect(setup().live.pttKey.value).toBe('KeyT')
  })

  it("keeps each radio's key in the browser, and refuses a key already used, with the reason", () => {
    // GIVEN the global key T chosen before this lot (the old preference)
    localStorage.setItem(PTT_KEY, 'KeyT')
    const { live } = setup()
    expect(live.pttKey.value).toBe('KeyT')
    expect(live.radioPttKeys.value.every((k) => k === null)).toBe(true)
    // WHEN radio 2 gets B
    expect(live.setRadioPttKey(1, 'KeyB')).toBeNull()
    // THEN B is kept in the browser and comes back on the next page
    expect(JSON.parse(localStorage.getItem(RADIO_PTT_KEY)!)[1]).toBe('KeyB')
    expect(setup().live.radioPttKeys.value[1]).toBe('KeyB')
    // AND every key already used is refused, with its use
    expect(live.setRadioPttKey(0, 'KeyB')).toContain('parler sur la radio 2')
    expect(live.setRadioPttKey(0, 'KeyT')).toContain('parler sur la radio choisie')
    expect(live.setRadioPttKey(0, 'Digit1')).toContain('1 à 0')
    expect(live.setPttKey('KeyB')).toContain('parler sur la radio 2')
    expect(live.pttKey.value).toBe('KeyT')
    // AND radio 2 keeps its own key when given it again, and loses it when it is taken away
    expect(live.setRadioPttKey(1, 'KeyB')).toBeNull()
    expect(live.setRadioPttKey(1, null)).toBeNull()
    expect(setup().live.radioPttKeys.value[1]).toBeNull()
  })

  it('names the keys as the keyboard shows them', () => {
    expect(keyLabel('Space')).toBe('Espace')
    expect(keyLabel('KeyT')).toBe('T')
    expect(keyLabel('Numpad0')).toBe('Pavé num. 0')
    expect(validPttKey('Escape')).toBe(false)
    expect(validPttKey('ControlRight')).toBe(true)
  })
})

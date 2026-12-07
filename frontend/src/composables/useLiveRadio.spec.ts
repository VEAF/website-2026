// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { AxiosError, AxiosHeaders } from 'axios'
import { useLiveRadio } from '@/composables/useLiveRadio'
import type { LiveAudio } from '@/utils/liveRadioAudio'

vi.mock('@/api/radio', () => ({ openLiveRadio: vi.fn() }))
import { openLiveRadio } from '@/api/radio'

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
}

class FakeSocket {
  static OPEN = 1
  readyState = 1
  binaryType = ''
  sent: unknown[] = []
  closed: number | null = null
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
  socket.receive(HELLO)
  return ctx
}

describe('useLiveRadio', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.mocked(openLiveRadio).mockResolvedValue({ ...TICKET })
    clock = 0
  })

  it("opens the gateway's WebSocket on the site's origin with the ticket, then tunes", async () => {
    const { live } = await connected()

    expect(openLiveRadio).toHaveBeenCalledWith('Privé 1')
    expect(socket.url).toBe(`ws://${window.location.host}/srs/ws?ticket=jeton-secret`)
    expect(socket.binaryType).toBe('arraybuffer')
    expect(live.state.value).toBe('live')
    expect(live.hello.value?.callsign).toBe('WEB Zip')
    expect(socket.json()).toEqual([{ type: 'tune', coalition: 0, radios: [{ freq_mhz: 251, modulation: 'AM' }] }])
    expect(audio.setRadio).toHaveBeenCalledWith(0, 0.8, 0)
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
    expect(socket.json()).toHaveLength(1)
  })

  it('plays a frame on the radios of its mask and shows who talks', async () => {
    const { live } = await connected()
    live.radios.push({ freq_mhz: 124, modulation: 'AM', volume: 1, pan: 0, speaking: null })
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

    expect(audio.setTransmitting).toHaveBeenNthCalledWith(1, true)
    expect(audio.setTransmitting).toHaveBeenNthCalledWith(2, false)
    const binary = socket.sent.filter((s) => s instanceof Uint8Array) as Uint8Array[]
    expect(binary.map((b) => [...b])).toEqual([[1, 0, 0x0b, 5]])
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

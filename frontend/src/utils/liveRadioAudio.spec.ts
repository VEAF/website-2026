// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebAudioRadio } from '@/utils/liveRadioAudio'

class FakeContext {
  sampleRate = 48000
  audioWorklet = { addModule: vi.fn(async () => undefined) }
  resume = vi.fn(async () => undefined)
  close = vi.fn(async () => undefined)
}

describe('WebAudioRadio', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('frees the microphone when closed while the browser asks for it', async () => {
    vi.stubGlobal('AudioContext', FakeContext)
    const track = { stop: vi.fn() }
    let grant!: (s: unknown) => void
    const asked = new Promise((r) => (grant = r))
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn(() => asked) } })
    const radio = new WebAudioRadio()

    const starting = radio.startMic(() => undefined)
    radio.close()
    grant({ getTracks: () => [track] })

    await expect(starting).rejects.toThrow()
    expect(track.stop).toHaveBeenCalled()
    expect(radio.micReady).toBe(false)
  })

  it('opens the microphone again, same encoder, when echo cancellation is switched', async () => {
    const connected: unknown[] = []
    class Ctx extends FakeContext {
      destination = {}
      createMediaStreamSource = vi.fn((stream: unknown) => ({
        connect: (node: unknown) => connected.push([stream, node]),
        disconnect: vi.fn(),
      }))
    }
    vi.stubGlobal('AudioContext', Ctx)
    vi.stubGlobal('AudioWorkletNode', class { port = {}; connect = vi.fn() })
    vi.stubGlobal('AudioEncoder', class { configure = vi.fn() })
    const oldTrack = { stop: vi.fn() }
    const first = { getTracks: () => [oldTrack] }
    const second = { getTracks: () => [{ stop: vi.fn() }] }
    const getUserMedia = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second)
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia } })
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined })
    const radio = new WebAudioRadio()

    await radio.startMic(() => undefined)
    await radio.setEchoCancellation(true)

    expect(getUserMedia.mock.calls.map((c) => c[0].audio.echoCancellation)).toEqual([false, true])
    expect(oldTrack.stop).toHaveBeenCalled()
    expect(connected.map((c) => (c as unknown[])[0])).toEqual([first, second])
    // Same setting again: nothing reopened
    await radio.setEchoCancellation(true)
    expect(getUserMedia).toHaveBeenCalledTimes(2)
  })

  function micGlobals() {
    class Ctx extends FakeContext {
      destination = {}
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }))
    }
    vi.stubGlobal('AudioContext', Ctx)
    vi.stubGlobal('AudioWorkletNode', class { port = {}; connect = vi.fn() })
    vi.stubGlobal('AudioEncoder', class { configure = vi.fn() })
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined })
  }

  it('opens the microphone once when pressed again while the browser asks for it', async () => {
    micGlobals()
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }))
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia } })
    const radio = new WebAudioRadio()

    await Promise.all([radio.startMic(() => undefined), radio.startMic(() => undefined)])

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(radio.micReady).toBe(true)
  })

  it('keeps a working microphone when echo cancellation, switched during the request, cannot be applied', async () => {
    micGlobals()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let grant!: (s: unknown) => void
    const getUserMedia = vi
      .fn()
      .mockReturnValueOnce(new Promise((r) => (grant = r)))
      .mockRejectedValueOnce(new Error('NotReadableError'))
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia } })
    const radio = new WebAudioRadio()

    const starting = radio.startMic(() => undefined)
    await radio.setEchoCancellation(true)
    grant({ getTracks: () => [{ stop: vi.fn() }] })

    await expect(starting).resolves.toBeUndefined()
    expect(radio.micReady).toBe(true)
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
    warn.mockRestore()
  })

  it("plays a replayed transmission through a radio, its gate on and its gain kept per sender", () => {
    const sources: { buffer: unknown; rate: number; startedAt: unknown[]; connected: unknown[]; stop: () => void }[] = []
    const buffers: { channels: Float32Array[] }[] = []
    class Ctx extends FakeContext {
      currentTime = 3
      destination = {}
      createGain = () => ({ gain: { value: 1 }, connect: vi.fn((n) => n), disconnect: vi.fn(), channelCount: 2 })
      createChannelSplitter = () => ({ connect: vi.fn((n) => n) })
      createStereoPanner = () => ({ pan: { value: 0 }, connect: vi.fn((n) => n) })
      createBuffer = (channels: number, length: number) => {
        const made = { channels: Array.from({ length: channels }, () => new Float32Array(length)) }
        buffers.push(made)
        return {
          ...made,
          copyToChannel: (data: Float32Array, c: number) => made.channels[c].set(data),
          getChannelData: (c: number) => made.channels[c],
        }
      }
      createBufferSource = () => {
        const source = {
          buffer: null as unknown,
          playbackRate: { value: 1 },
          startedAt: [] as unknown[],
          connected: [] as unknown[],
          connect: (n: unknown) => source.connected.push(n),
          start: (...args: unknown[]) => source.startedAt.push(...args),
          stop: vi.fn(),
          disconnect: vi.fn(),
          get rate() {
            return source.playbackRate.value
          },
        }
        sources.push(source)
        return source
      }
    }
    vi.stubGlobal('AudioContext', Ctx)
    // the effects' sounds never come: the radio plays without the worklet meanwhile
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    const radio = new WebAudioRadio()
    // a weak voice, 1 s at 48 kHz
    const voice = new Float32Array(48000).map((_, i) => 0.005 * Math.sin((2 * Math.PI * 1000 * i) / 48000))
    const clip = { length: voice.length, sampleRate: 48000, copyFromChannel: (out: Float32Array) => out.set(voice) }

    const stop = radio.playClip(2, clip as unknown as AudioBuffer, 1.5, 2, 'Paluche')

    // the voice on channel 0, the gate on channel 1: the effects play their clicks and noise around it
    expect(buffers).toHaveLength(1)
    expect(Array.from(buffers[0].channels[1].subarray(0, 4))).toEqual([1, 1, 1, 1])
    expect(sources[0].rate).toBe(2)
    expect(sources[0].startedAt).toEqual([3, 1.5])
    // the automatic gain raised it (one Speex per sender, as SRS)
    const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(peak(buffers[0].channels[0])).toBeGreaterThan(0.005)
    stop()
    expect(sources[0].stop).toHaveBeenCalled()

    // the same clip again: its buffer is not made twice; without the gain, it is
    radio.playClip(2, clip as unknown as AudioBuffer, 0, 1, 'Paluche')
    expect(buffers).toHaveLength(1)
    radio.setAgc(false)
    radio.playClip(2, clip as unknown as AudioBuffer, 0, 1, 'Paluche')
    expect(buffers).toHaveLength(2)
    expect(peak(buffers[1].channels[0])).toBeCloseTo(0.005, 4)
  })
})

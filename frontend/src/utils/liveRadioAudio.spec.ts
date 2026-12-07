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
})

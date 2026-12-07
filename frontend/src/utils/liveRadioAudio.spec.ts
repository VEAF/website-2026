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
})

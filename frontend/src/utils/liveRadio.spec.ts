import { describe, expect, it } from 'vitest'
import {
  FRAME_SAMPLES,
  Framer,
  Resampler,
  buildUpFrame,
  parseDownFrame,
  radiosInMask,
} from '@/utils/liveRadio'

// The gateway packs `<BHII`: type, radio mask, speaker id, packet number, then the Opus bytes
function downFrame(mask: number, speaker: number, number: number, opus: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(11 + opus.length)
  const view = new DataView(buffer)
  view.setUint8(0, 1)
  view.setUint16(1, mask, true)
  view.setUint32(3, speaker, true)
  view.setUint32(7, number, true)
  new Uint8Array(buffer, 11).set(opus)
  return buffer
}

describe('live radio wire format', () => {
  it('reads a voice frame from the gateway', () => {
    const frame = parseDownFrame(downFrame(0b101, 7, 0xfffffffe, [0x0b, 1, 2]))

    expect(frame).not.toBeNull()
    expect(frame!.mask).toBe(5)
    expect(frame!.speaker).toBe(7)
    expect(frame!.number).toBe(0xfffffffe)
    expect([...frame!.opus]).toEqual([0x0b, 1, 2])
  })

  it('ignores a frame of another type or without audio', () => {
    const other = downFrame(1, 1, 1, [1])
    new DataView(other).setUint8(0, 2)

    expect(parseDownFrame(other)).toBeNull()
    expect(parseDownFrame(new ArrayBuffer(11))).toBeNull()
  })

  it('builds an uplink frame: type, radio index, Opus', () => {
    expect([...buildUpFrame(3, new Uint8Array([9, 8]))]).toEqual([1, 3, 9, 8])
  })

  it('lists the radios of a mask, within the radios the page has', () => {
    expect(radiosInMask(0b1011, 10)).toEqual([0, 1, 3])
    expect(radiosInMask(0b1011, 2)).toEqual([0, 1])
    expect(radiosInMask(0, 10)).toEqual([])
  })
})

describe('microphone to 40 ms frames at 16 kHz', () => {
  it('keeps 16 kHz audio as it is', () => {
    const input = new Float32Array([0.1, 0.2])
    expect(new Resampler(16000).push(input)).toBe(input)
  })

  it('turns 48 kHz into a third of the samples, blocks of 128 included', () => {
    const r = new Resampler(48000)
    let total = 0
    for (let i = 0; i < 375; i++) total += r.push(new Float32Array(128).fill(0.5)).length
    // One second in, one second out (to a sample)
    expect(Math.abs(total - 16000)).toBeLessThanOrEqual(1)
  })

  it('interpolates between blocks without a jump', () => {
    const r = new Resampler(32000)
    const ramp = (from: number) => Float32Array.from({ length: 4 }, (_, i) => from + i)
    const out = [...r.push(ramp(0)), ...r.push(ramp(4))]
    // 2 to 1: every other sample of the ramp, delayed by one input sample
    expect(out).toEqual([0, 1, 3, 5])
  })

  it('cuts any stream into whole 640-sample frames', () => {
    const f = new Framer()
    expect(f.push(new Float32Array(600))).toHaveLength(0)
    const frames = f.push(new Float32Array(100).fill(1))
    expect(frames).toHaveLength(1)
    expect(frames[0]).toHaveLength(FRAME_SAMPLES)
    expect(frames[0][599]).toBe(0)
    expect(frames[0][600]).toBe(1)
    expect(f.push(new Float32Array(580))).toHaveLength(1)
  })
})

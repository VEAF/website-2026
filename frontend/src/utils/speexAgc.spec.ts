import { describe, expect, it } from 'vitest'
import { SpeexAgc, StreamAgc, conjWindow } from '@/utils/speexAgc'

const FS = 48000

// Syllable-like test voice: 1 kHz bursts of 200 ms, 150 ms of faint noise between them.
// Speex adapts only on what looks like speech: a steady tone counts as noise.
function voice(amplitude: number, seconds: number, seed = 1): Float32Array {
  const out = new Float32Array(Math.round(FS * seconds))
  let r = seed
  const rand = () => ((r = (r * 16807) % 2147483647) / 2147483647) * 2 - 1
  for (let i = 0; i < out.length; i++) {
    const inBurst = (i / FS) % 0.35 < 0.2
    out[i] = (inBurst ? amplitude * Math.sin((2 * Math.PI * 1000 * i) / FS) : 0) + 3e-5 * rand()
  }
  return out
}

function run(agc: SpeexAgc, input: Float32Array): Float32Array {
  const out = input.slice()
  // 40 ms like the Opus frames
  for (let off = 0; off < out.length; off += 1920) agc.process(out.subarray(off, off + 1920))
  return out
}

// RMS over the bursts of the last `seconds`
function burstRms(x: Float32Array, seconds: number): number {
  let sum = 0
  let n = 0
  for (let i = x.length - Math.round(FS * seconds); i < x.length; i++) {
    const t = (i - 480) / FS // one frame of delay
    if (t % 0.35 > 0.02 && t % 0.35 < 0.18) {
      sum += x[i] * x[i]
      n++
    }
  }
  return Math.sqrt(sum / n)
}

const db = (x: number) => 20 * Math.log10(x)

describe('SpeexAgc', () => {
  it('uses a power-complementary window, like Speex', () => {
    const w = conjWindow(960)
    for (let i = 0; i < 480; i++) expect(w[i] ** 2 + w[i + 480] ** 2).toBeCloseTo(1, 5)
  })

  it('works in 10 ms frames and leaves a partial frame as is, like SRS', () => {
    const agc = new SpeexAgc(FS)
    expect(agc.frameSize).toBe(480)
    const x = new Float32Array(500).fill(0.1)
    agc.process(x)
    expect(x[499]).toBeCloseTo(0.1, 6)
  })

  it('brings a weak voice up towards the target', () => {
    // GIVEN a voice at -46 dBFS (peak 0.005)
    const input = voice(0.005, 12)
    const agc = new SpeexAgc(FS)

    // WHEN it runs through the AGC
    const out = run(agc, input)

    // THEN it comes out much louder, the gain still below SRS's 40 dB ceiling
    const gainDb = db(burstRms(out, 2) / burstRms(input, 2))
    expect(gainDb).toBeGreaterThan(20)
    expect(agc.gain).toBeLessThanOrEqual(100.0001)
  })

  it('raises slowly (Speex: +12 dB/s at most)', () => {
    const input = voice(0.005, 2)
    const agc = new SpeexAgc(FS)
    let last = agc.gain
    for (let off = 0; off < input.length; off += 480) {
      agc.process(input.subarray(off, off + 480))
      // 12 dB/s over 10 ms
      expect(db(agc.gain / last)).toBeLessThanOrEqual(0.12 + 1e-4)
      last = agc.gain
    }
  })

  it('evens out voices 20 dB apart', () => {
    const quiet = run(new SpeexAgc(FS), voice(0.003, 15))
    const loud = run(new SpeexAgc(FS), voice(0.03, 15))
    expect(Math.abs(db(burstRms(quiet, 3)) - db(burstRms(loud, 3)))).toBeLessThan(3)
  })

  it('does not clip a strong voice (Speex limits at 28000 / 32768)', () => {
    // GIVEN a weak voice the AGC has boosted, then a voice near full scale
    const agc = new SpeexAgc(FS)
    run(agc, voice(0.003, 8))
    const boosted = agc.gain
    const out = run(agc, voice(0.95, 3, 7))

    // THEN no sample goes past the limiter, and the gain came down fast
    let peak = 0
    for (const v of out) peak = Math.max(peak, Math.abs(v))
    expect(boosted).toBeGreaterThan(10)
    expect(peak).toBeLessThanOrEqual(28000 / 32768 + 1e-4)
    expect(agc.gain).toBeLessThan(1)
  })

  it('comes down at most 60 dB/s (SRS), unless the voice jumps tenfold (Speex)', () => {
    // GIVEN a boosted weak voice that gets 6 dB louder
    const agc = new SpeexAgc(FS)
    run(agc, voice(0.003, 8))
    const louder = voice(0.006, 2, 3)
    let last = agc.gain
    let min = 0
    for (let off = 0; off < louder.length; off += 480) {
      agc.process(louder.subarray(off, off + 480))
      min = Math.min(min, db(agc.gain / last))
      last = agc.gain
    }
    // THEN the gain comes down, by 0.6 dB per 10 ms at most
    expect(min).toBeLessThan(-0.1)
    // Speex converts with 0.11513 (not ln(10)/20): a hair over 0.6
    expect(min).toBeGreaterThanOrEqual(-0.6 - 1e-4)
  })
})

describe('StreamAgc (a saved recording\'s track, in blocks of 128)', () => {
  it('gives what SpeexAgc gives on whole frames, one frame late, the gate delayed alike', () => {
    // GIVEN a weak voice, its gate on from the second frame
    const input = voice(0.005, 3)
    const gate = new Float32Array(input.length).fill(1)
    gate.fill(0, 0, 480)
    const reference = input.slice()
    new SpeexAgc(FS).process(reference)

    // WHEN it runs through the stream in an AudioWorklet's blocks
    const stream = new StreamAgc(FS)
    const out = new Float32Array(input.length)
    const gated = new Float32Array(input.length)
    for (let off = 0; off + 128 <= input.length; off += 128) {
      const [v, g] = stream.process(input.subarray(off, off + 128), gate.subarray(off, off + 128))
      out.set(v, off)
      gated.set(g, off)
    }

    // THEN the voice is the same, one frame (480 samples) later, and so is the gate
    for (const i of [480, 5000, 100_000]) expect(out[i + 480]).toBeCloseTo(reference[i], 6)
    expect(Array.from(gated.subarray(0, 960)).every((g) => g === 0)).toBe(true)
    expect(gated[961]).toBe(1)
    // and louder than it came in
    expect(burstRms(out, 1)).toBeGreaterThan(burstRms(input, 1) * 5)
  })
})

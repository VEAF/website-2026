import { describe, expect, it } from 'vitest'
import { BiQuadFilter, FilterChain, FirstOrderFilter, RadioFx, noiseGainDb, type Filter } from '@/utils/radioDsp'

const FS = 48000

function seeded(seed = 1) {
  let r = seed
  return () => (r = (r * 16807) % 2147483647) / 2147483647
}

// Steady-state gain of a filter for a sine, in dB
function responseDb(make: () => Filter, freq: number): number {
  const f = make()
  let peak = 0
  for (let i = 0; i < FS; i++) {
    const y = f.process(Math.sin((2 * Math.PI * freq * i) / FS))
    if (i > FS / 2) peak = Math.max(peak, Math.abs(y))
  }
  return 20 * Math.log10(peak)
}

const sine = (freq: number, amplitude: number, n: number, phase = 0) =>
  Float32Array.from({ length: n }, (_, i) => amplitude * Math.sin((2 * Math.PI * freq * (i + phase)) / FS))

// Runs RadioFx in 128-sample blocks like an AudioWorklet
function render(fx: RadioFx, voice: Float32Array, gate: Float32Array | null): Float32Array {
  const out = new Float32Array(voice.length)
  for (let off = 0; off < voice.length; off += 128) {
    const end = Math.min(off + 128, voice.length)
    fx.process(voice.subarray(off, end), gate ? gate.subarray(off, end) : null, out.subarray(off, end))
  }
  return out
}

function rms(x: Float32Array, from = 0, to = x.length): number {
  let s = 0
  for (let i = from; i < to; i++) s += x[i] * x[i]
  return Math.sqrt(s / (to - from))
}

const ASSETS = {
  start: new Float32Array(1248).fill(0.25),
  end: new Float32Array(1248).fill(-0.25),
  natoTone: sine(1000, 0.1, 4800),
}

describe('filters', () => {
  it('first-order filters are -3 dB at their cutoff', () => {
    expect(responseDb(() => FirstOrderFilter.lowPass(FS, 4500), 4500)).toBeCloseTo(-3, 0)
    expect(responseDb(() => FirstOrderFilter.highPass(FS, 270), 270)).toBeCloseTo(-3, 0)
  })

  it('the peaking filter adds its gain at its centre (ARC-210: +5 dB at 2801 Hz)', () => {
    expect(responseDb(() => BiQuadFilter.peaking(FS, 2801, 0.5, 5), 2801)).toBeCloseTo(5, 1)
  })

  it('biquad high and low passes cut their stop band', () => {
    expect(responseDb(() => BiQuadFilter.highPass(FS, 1700, 0.53), 200)).toBeLessThan(-30)
    expect(responseDb(() => BiQuadFilter.lowPass(FS, 5435, 0.39), 15000)).toBeLessThan(-15)
  })

  it('a filter chain leaves exact zeros untouched, like SRS FiltersProvider', () => {
    const chain = new FilterChain([FirstOrderFilter.highPass(FS, 270)])
    chain.process(1)
    expect(chain.process(0)).toBe(0)
  })
})

describe('noise level', () => {
  it('follows SRS: -ln(f/1 MHz) x 5 dB, plus the ARC-210 -33 dB', () => {
    expect(noiseGainDb(251e6)).toBeCloseTo(-60.63, 1)
    expect(noiseGainDb(30e6)).toBeCloseTo(-50.0, 1)
  })
})

describe('RadioFx', () => {
  function fx(modulation: 'AM' | 'FM' = 'AM', freqHz = 251e6) {
    const r = new RadioFx(FS, seeded())
    r.setAssets(ASSETS)
    r.setRadio(freqHz, modulation)
    return r
  }

  it('keeps the voice inside the radio band', () => {
    const n = FS
    const gate = new Float32Array(n).fill(1)
    const level = (freq: number) => rms(render(fx(), sine(freq, 0.05, n), gate), n / 2)

    const inBand = level(2000)
    expect(20 * Math.log10(level(100) / inBand)).toBeLessThan(-20)
    expect(20 * Math.log10(level(12000) / inBand)).toBeLessThan(-20)
  })

  it('never goes past full scale', () => {
    const n = FS / 2
    const out = render(fx(), sine(1000, 1, n), new Float32Array(n).fill(1))
    expect(Math.max(...out.map(Math.abs))).toBeLessThanOrEqual(1)
  })

  it('plays the start click, then the voice that arrived meanwhile, then the end click', () => {
    // GIVEN 1000 samples of silence, a 4800-sample transmission, then silence
    const n = 12000
    const voice = new Float32Array(n)
    const gate = new Float32Array(n)
    for (let i = 1000; i < 5800; i++) {
      voice[i] = 0.1
      gate[i] = 1
    }

    const out = render(fx(), voice, gate)

    // THEN nothing before, the start click right at the start, the end click after the delayed voice
    expect(rms(out, 0, 1000)).toBe(0)
    expect(Array.from(out.subarray(1000, 1000 + 1248))).toEqual(Array(1248).fill(0.25))
    const endAt = 5800 + 1248
    expect(Array.from(out.subarray(endAt, endAt + 1248))).toEqual(Array(1248).fill(-0.25))
    expect(rms(out, 2248, endAt)).toBeGreaterThan(0)
    expect(rms(out, endAt + 1248)).toBe(0)
  })

  it('adds the NATO tone on FM only', () => {
    const n = FS / 2
    const gate = new Float32Array(n).fill(1)
    const silence = new Float32Array(n)
    const am = rms(render(fx('AM'), silence, gate), 4800)
    const fm = rms(render(fx('FM'), silence, gate), 4800)
    // AM: only the background hiss
    expect(am).toBeGreaterThan(0)
    expect(fm).toBeGreaterThan(10 * am)
  })

  it('makes HF noisier than UHF', () => {
    const n = FS / 2
    const gate = new Float32Array(n).fill(1)
    const silence = new Float32Array(n)
    expect(rms(render(fx('AM', 4e6), silence, gate), 4800)).toBeGreaterThan(
      rms(render(fx('AM', 251e6), silence, gate), 4800),
    )
  })

  it('plays the clicks of our own transmission', () => {
    const r = fx()
    r.transmit(true)
    const out = render(r, new Float32Array(2000), null)
    expect(out[0]).toBe(0.25)
    expect(out[1500]).toBe(0)
  })

  it('rests when nothing plays, then starts the next transmission as before', () => {
    const r = fx()
    expect(r.idle).toBe(true)
    r.transmit(true)
    expect(r.idle).toBe(false)
    render(r, new Float32Array(2000), null)
    expect(r.idle).toBe(true)
    expect(render(r, new Float32Array(256), null)).toEqual(new Float32Array(256))

    const gate = new Float32Array(4000).fill(1)
    const out = render(r, new Float32Array(4000).fill(0.1), gate)
    expect(out[0]).toBe(0.25) // start click
    expect(rms(out, 1248)).toBeGreaterThan(0)
  })

  it('passes the voice through untouched when turned off', () => {
    const r = fx()
    r.enabled = false
    const voice = sine(100, 0.3, 1000)
    expect(render(r, voice, new Float32Array(1000).fill(1))).toEqual(voice)
    r.transmit(true)
    expect(render(r, new Float32Array(256), null)).toEqual(new Float32Array(256))
  })
})

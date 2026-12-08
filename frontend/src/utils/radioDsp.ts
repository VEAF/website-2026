// Radio effects of the live radio, after the SRS 2.4.1.0 client (ciribob/DCS-SimpleRadioStandalone, commit d71501c).
// Written from the published formulas, with SRS's settings as parameters:
// - first-order filters: dsp.stackexchange.com/a/93451 (SRS Common/Audio/Dsp/FirstOrderFilter.cs cites it);
// - biquads: RBJ cookbook as in NAudio's BiQuadFilter (MIT);
// - envelope detector and pink noise: NAudio EnvelopeDetector and SignalGenerator (MIT);
// - values: SRS DefaultRadioModels.BuildArc210 (= RadioModels/arc210.json), ClientTransmissionPipelineProvider,
//   ProfileSettingsStore defaults.
// One RadioFx runs per page radio, inside an AudioWorklet (radioFxWorklet.ts): pure code here so vitest can test it.

export type FxModulation = 'AM' | 'FM'

export const dbToLinear = (db: number) => Math.pow(10, db / 20)

export interface Filter {
  process(x: number): number
}

// y[n] = b0 x[n] + b1 x[n-1] - a1 y[n-1]
export class FirstOrderFilter implements Filter {
  private x1 = 0
  private y1 = 0

  private constructor(
    private readonly b0: number,
    private readonly b1: number,
    private readonly a1: number,
  ) {}

  private static make(a0: number, b0: number, b1: number, a1: number) {
    return new FirstOrderFilter(b0 / a0, b1 / a0, a1 / a0)
  }

  static lowPass(sampleRate: number, cutoff: number) {
    const w0 = (2 * Math.PI * cutoff) / sampleRate
    const s = Math.sin(w0)
    const c = Math.cos(w0)
    return FirstOrderFilter.make(s + 1 + c, s, s, s - 1 - c)
  }

  static highPass(sampleRate: number, cutoff: number) {
    const w0 = (2 * Math.PI * cutoff) / sampleRate
    const s = Math.sin(w0)
    const c = Math.cos(w0)
    return FirstOrderFilter.make(s + 1 + c, 1 + c, -1 - c, s - 1 - c)
  }

  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 - this.a1 * this.y1
    this.x1 = x
    this.y1 = y
    return y
  }
}

export class BiQuadFilter implements Filter {
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0
  private readonly b0: number
  private readonly b1: number
  private readonly b2: number
  private readonly a1: number
  private readonly a2: number

  private constructor(aa0: number, aa1: number, aa2: number, b0: number, b1: number, b2: number) {
    this.b0 = b0 / aa0
    this.b1 = b1 / aa0
    this.b2 = b2 / aa0
    this.a1 = aa1 / aa0
    this.a2 = aa2 / aa0
  }

  static lowPass(sampleRate: number, cutoff: number, q: number) {
    const w0 = (2 * Math.PI * cutoff) / sampleRate
    const c = Math.cos(w0)
    const alpha = Math.sin(w0) / (2 * q)
    return new BiQuadFilter(1 + alpha, -2 * c, 1 - alpha, (1 - c) / 2, 1 - c, (1 - c) / 2)
  }

  static highPass(sampleRate: number, cutoff: number, q: number) {
    const w0 = (2 * Math.PI * cutoff) / sampleRate
    const c = Math.cos(w0)
    const alpha = Math.sin(w0) / (2 * q)
    return new BiQuadFilter(1 + alpha, -2 * c, 1 - alpha, (1 + c) / 2, -(1 + c), (1 + c) / 2)
  }

  static peaking(sampleRate: number, centre: number, q: number, dbGain: number) {
    const w0 = (2 * Math.PI * centre) / sampleRate
    const c = Math.cos(w0)
    const alpha = Math.sin(w0) / (2 * q)
    const a = Math.pow(10, dbGain / 40)
    return new BiQuadFilter(1 + alpha / a, -2 * c, 1 - alpha / a, 1 + alpha * a, -2 * c, 1 - alpha * a)
  }

  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
    this.x2 = this.x1
    this.x1 = x
    this.y2 = this.y1
    this.y1 = y
    return y
  }
}

// SRS FiltersProvider: each filter leaves a sample at exactly 0 untouched ("ignore perfect silence")
export class FilterChain implements Filter {
  constructor(private readonly filters: Filter[]) {}

  process(x: number): number {
    const filters = this.filters
    for (let i = 0; i < filters.length; i++) if (x !== 0) x = filters[i].process(x)
    return x
  }
}

// Gain, then tanh above the threshold (SRS SaturationProvider)
export class Saturation {
  private readonly gain: number
  private readonly threshold: number

  constructor(gainDb: number, thresholdDb: number) {
    this.gain = dbToLinear(gainDb)
    this.threshold = dbToLinear(thresholdDb)
  }

  process(x: number): number {
    const s = x * this.gain
    return Math.abs(s) > this.threshold ? Math.tanh(s) : s
  }
}

const DC_OFFSET = 1e-25
const DB_PER_NEPER = 20 / Math.LN10

// Compressor keyed on another signal, attack/release envelope in dB (SRS Dsp/SidechainCompressor.cs).
// `ratio` follows SRS: gain change = (dB over threshold) * (ratio - 1), so 1.18 lifts loud passages slightly.
export class SidechainCompressor {
  private env = DC_OFFSET
  private readonly attack: number
  private readonly release: number
  private readonly makeUp: number

  constructor(
    attackMs: number,
    releaseMs: number,
    sampleRate: number,
    makeUpDb: number,
    private readonly thresholdDb: number,
    private readonly ratio: number,
  ) {
    this.attack = Math.exp(-1 / (0.001 * attackMs * sampleRate))
    this.release = Math.exp(-1 / (0.001 * releaseMs * sampleRate))
    this.makeUp = dbToLinear(makeUpDb)
  }

  process(side: number, signal: number): number {
    // 20 log10 and 10^(x/20) through natural log and exp: same values, cheaper
    const key = DB_PER_NEPER * Math.log(Math.abs(side) + DC_OFFSET)
    const over = Math.max(0, key - this.thresholdDb) + DC_OFFSET
    const coeff = over > this.env ? this.attack : this.release
    this.env = over + coeff * (this.env - over)
    const gr = (this.env - DC_OFFSET) * (this.ratio - 1)
    return signal * Math.exp(gr / DB_PER_NEPER) * this.makeUp
  }
}

export type Random = () => number

// Box-Muller pairs, like SRS GaussianWhiteNoise
export class GaussianWhiteNoise {
  private spare: number | null = null

  constructor(private readonly random: Random = Math.random) {}

  next(): number {
    if (this.spare !== null) {
      const s = this.spare
      this.spare = null
      return s
    }
    const u1 = Math.max(this.random(), 1e-9)
    const u2 = Math.max(this.random(), 1e-9)
    const radius = Math.sqrt(-2 * Math.log(u1))
    const theta = 2 * Math.PI * u2
    this.spare = Math.sin(theta) * radius
    return Math.cos(theta) * radius
  }
}

// Paul Kellet's pink filter, as NAudio SignalGenerator (Pink) that SRS uses below 25 MHz
export class PinkNoise {
  private readonly b = new Float64Array(7)

  constructor(private readonly random: Random = Math.random) {}

  next(): number {
    const b = this.b
    const white = 2 * this.random() - 1
    b[0] = 0.99886 * b[0] + white * 0.0555179
    b[1] = 0.99332 * b[1] + white * 0.0750759
    b[2] = 0.969 * b[2] + white * 0.153852
    b[3] = 0.8665 * b[3] + white * 0.3104856
    b[4] = 0.55 * b[4] + white * 0.5329522
    b[5] = -0.7616 * b[5] - white * 0.016898
    const pink = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + white * 0.5362
    b[6] = white * 0.115926
    return pink / 5
  }
}

// SRS settings used here (ProfileSettingsStore defaults, DefaultRadioModels.BuildArc210)
export const SRS = {
  // Below or at this frequency, SRS uses pink "HF" noise instead of white noise
  HF_NOISE_CUTOFF_HZ: 25e6,
  // RadioModel.NoiseGain of the ARC-210, the model SRS uses for every radio it has no file for
  ARC210_NOISE_GAIN_DB: -33,
  NOISE_LOW_PASS_HZ: 800,
  // NATOToneVolume: the tone SRS mixes into FM (and SINCGARS) receptions
  NATO_TONE_VOLUME: 1.2,
} as const

// SRS ClientTransmissionPipelineProvider.BuildBackgroundNoiseEffect: noise level depends on the band
export function noiseGainDb(freqHz: number): number {
  return (-Math.log(freqHz / 1e6) * 10) / 2 + SRS.ARC210_NOISE_GAIN_DB
}

// The ARC-210 transmit chain SRS applies to what it receives (TxEffect of BuildArc210), then its receive filters
class Arc210Chain {
  private readonly pre: FilterChain
  private readonly saturation = new Saturation(9, -23)
  private readonly compressor: SidechainCompressor
  private readonly side: FilterChain
  private readonly post: FilterChain
  private readonly gain = dbToLinear(12)
  private readonly rx: FilterChain

  constructor(fs: number) {
    this.pre = new FilterChain([
      BiQuadFilter.highPass(fs, 1700, 0.53),
      BiQuadFilter.peaking(fs, 2801, 0.5, 5),
      FirstOrderFilter.lowPass(fs, 5538),
    ])
    this.compressor = new SidechainCompressor(0.01 * 1000, 0.2 * 1000, fs, 6, -33, 1.18)
    this.side = new FilterChain([FirstOrderFilter.highPass(fs, 709)])
    this.post = new FilterChain([BiQuadFilter.highPass(fs, 456, 0.36), BiQuadFilter.lowPass(fs, 5435, 0.39)])
    // RxEffect of the receiving radio: the web client has no DCS radio, SRS then takes the intercom model's,
    // the same two filters as the ARC-210's
    this.rx = new FilterChain([FirstOrderFilter.highPass(fs, 270), FirstOrderFilter.lowPass(fs, 4500)])
  }

  process(x: number): number {
    let y = this.saturation.process(this.pre.process(x))
    y = this.compressor.process(this.side.process(y), y)
    y = clamp(this.post.process(y) * this.gain)
    return clamp(this.rx.process(y))
  }
}

const clamp = (x: number) => (x > 1 ? 1 : x < -1 ? -1 : x)

export interface FxAssets {
  start: Float32Array
  end: Float32Array
  natoTone: Float32Array
}

// Samples queued behind a start click: SRS plays the click first, then the voice that arrived meanwhile
class Fifo {
  private buf: Float32Array
  private head = 0
  private size = 0

  constructor(capacity: number) {
    this.buf = new Float32Array(capacity)
  }

  get length() {
    return this.size
  }

  push(x: number) {
    // Full (a click longer than the buffer cannot happen with SRS's files): drop the oldest
    if (this.size === this.buf.length) {
      this.head = (this.head + 1) % this.buf.length
      this.size--
    }
    this.buf[(this.head + this.size) % this.buf.length] = x
    this.size++
  }

  shift(): number {
    const x = this.buf[this.head]
    this.head = (this.head + 1) % this.buf.length
    this.size--
    return x
  }

  clear() {
    this.head = 0
    this.size = 0
  }
}

const EMPTY = new Float32Array(0)

// One page radio: what SRS RadioMixingProvider + ClientTransmissionPipelineProvider + ClientEffectsPipeline do to the
// audio of one radio. `gate` > 0.5 marks the samples where a transmission is being received.
export class RadioFx {
  enabled = true
  private freqHz = 251e6
  private modulation: FxModulation = 'AM'
  private chain: Arc210Chain
  private readonly white: GaussianWhiteNoise
  private readonly pink: PinkNoise
  private readonly noiseLowPass: FirstOrderFilter
  private noiseGain = 0
  private hf = false
  private assets: FxAssets = { start: EMPTY, end: EMPTY, natoTone: EMPTY }
  private tonePos = 0
  // Click being played and its position
  private effect: Float32Array = EMPTY
  private effectPos = 0
  private receiving = false
  private readonly fifo: Fifo

  constructor(
    private readonly sampleRate: number,
    random: Random = Math.random,
  ) {
    this.chain = new Arc210Chain(sampleRate)
    this.white = new GaussianWhiteNoise(random)
    this.pink = new PinkNoise(random)
    this.noiseLowPass = FirstOrderFilter.lowPass(sampleRate, SRS.NOISE_LOW_PASS_HZ)
    this.fifo = new Fifo(sampleRate)
    this.setRadio(this.freqHz, this.modulation)
  }

  setRadio(freqHz: number, modulation: FxModulation) {
    this.freqHz = freqHz
    this.modulation = modulation
    this.hf = freqHz <= SRS.HF_NOISE_CUTOFF_HZ
    this.noiseGain = dbToLinear(noiseGainDb(freqHz))
  }

  setAssets(assets: FxAssets) {
    this.assets = assets
  }

  // Our own push-to-talk on this radio: SRS plays the same clicks when transmitting (RadioTxEffects_Start/End)
  transmit(on: boolean) {
    if (!this.enabled) return
    this.play(on ? this.assets.start : this.assets.end)
  }

  private play(effect: Float32Array) {
    this.effect = effect
    this.effectPos = 0
  }

  private background(): number {
    let n: number
    if (this.hf) n = this.noiseLowPass.process(this.pink.next()) * this.noiseGain
    else n = this.noiseLowPass.process(this.white.next() * this.noiseGain)
    const tone = this.assets.natoTone
    if (this.modulation === 'FM' && tone.length > 0) {
      n += tone[this.tonePos] * SRS.NATO_TONE_VOLUME
      if (++this.tonePos >= tone.length) this.tonePos = 0
    }
    return n
  }

  // Nothing playing and nothing left to play: the loop below would only write zeros
  get idle(): boolean {
    return !this.receiving && this.fifo.length === 0 && this.effectPos >= this.effect.length
  }

  process(voice: Float32Array, gate: Float32Array | null, out: Float32Array) {
    if (!this.enabled) {
      out.set(voice.subarray(0, out.length))
      return
    }
    // No source connected (no gate channel) on an idle radio: same output, without the per-sample loop
    if (gate === null && this.idle) {
      out.fill(0)
      return
    }
    for (let i = 0; i < out.length; i++) {
      const incoming = gate !== null && gate[i] > 0.5
      if (incoming) this.fifo.push(this.chain.process(voice[i] + this.background()))
      const active = incoming || this.fifo.length > 0
      if (active !== this.receiving) {
        this.receiving = active
        // A new transmission cuts an end click short (SRS resets its effects buffer)
        this.play(active ? this.assets.start : this.assets.end)
      }
      if (this.effectPos < this.effect.length) out[i] = this.effect[this.effectPos++]
      else out[i] = this.fifo.length > 0 ? this.fifo.shift() : 0
    }
  }

  reset() {
    this.fifo.clear()
    this.receiving = false
    this.effect = EMPTY
    this.chain = new Arc210Chain(this.sampleRate)
  }
}

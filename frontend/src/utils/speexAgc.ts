// Automatic gain of the received voice, after the Speex preprocessor SRS runs on every incoming voice
// (SRS Common/Audio/Providers/SpeexPreprocessorProvider.cs, ClientAudioProvider.ReLoadSettings).
// Ported from speexdsp libspeexdsp/preprocess.c (BSD), floating-point build:
// - kept as is: 10 ms frames, the perceptual loudness of each frame (power spectrum weighted by Speex's loudness
//   curve), its slow 5th-power average, the target gain, the steps (+12 dB/s up, SRS's -60 dB/s down), the gain
//   ceiling (SRS's 40 dB) and its ramp at start (init_max), the 28000 limiter, the windowed overlap-add that
//   crossfades the gain from one frame to the next (one frame of delay, like Speex);
// - approximated: the speech probability (Pframe) that gates the adaptation. Speex estimates the noise per frequency
//   band; here the same recursions run on the whole frame's power (one band instead of 24 Bark bands);
// - left out: Speex's denoiser (SRS also turns it on for incoming voices): spectral noise suppression.

export interface AgcSettings {
  // SRS IncomingAudioAGCTarget (in 16-bit units)
  target: number
  // SRS IncomingAudioAGCDecrement (dB/s)
  decrementDb: number
  // SRS IncomingAudioAGCLevelMax (dB)
  maxGainDb: number
  // Speex default; SRS does not set it (dB/s)
  incrementDb: number
}

// SRS GlobalSettingsStore defaults
export const SRS_AGC: AgcSettings = { target: 14000, decrementDb: -60, maxGainDb: 40, incrementDb: 12 }

const LOUDNESS_EXP = 5
const AMP_SCALE = 0.001
const LIMIT = 28000

// Speex conj_window (float build): a power-complementary window, w(n)^2 + w(n+N)^2 = 1
export function conjWindow(len: number): Float32Array {
  const w = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    let x = (4 * i) / len
    let inv = false
    if (x < 1) {
      // as is
    } else if (x < 2) {
      x = 2 - x
      inv = true
    } else if (x < 3) {
      x = x - 2
      inv = true
    } else {
      x = 4 - x
    }
    x *= 1.271903
    let tmp = Math.pow(0.5 - 0.5 * Math.cos(0.5 * Math.PI * x), 2)
    if (inv) tmp = 1 - tmp
    w[i] = Math.sqrt(tmp)
  }
  return w
}

// In-place radix-2 complex FFT, tables computed once per size
class Fft {
  private readonly rev: Uint32Array
  private readonly cos: Float64Array
  private readonly sin: Float64Array

  constructor(private readonly n: number) {
    const bits = Math.log2(n)
    this.rev = new Uint32Array(n)
    for (let i = 0; i < n; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
      this.rev[i] = r
    }
    this.cos = new Float64Array(n / 2)
    this.sin = new Float64Array(n / 2)
    for (let k = 0; k < n / 2; k++) {
      this.cos[k] = Math.cos((-2 * Math.PI * k) / n)
      this.sin[k] = Math.sin((-2 * Math.PI * k) / n)
    }
  }

  run(re: Float64Array, im: Float64Array) {
    const n = this.n
    for (let i = 0; i < n; i++) {
      const j = this.rev[i]
      if (i < j) {
        let t = re[i]
        re[i] = re[j]
        re[j] = t
        t = im[i]
        im[i] = im[j]
        im[j] = t
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1
      const step = n / len
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < half; k++) {
          const cr = this.cos[k * step]
          const ci = this.sin[k * step]
          const a = i + k
          const b = a + half
          const xr = re[b] * cr - im[b] * ci
          const xi = re[b] * ci + im[b] * cr
          re[b] = re[a] - xr
          im[b] = im[a] - xi
          re[a] += xr
          im[a] += xi
        }
      }
    }
  }
}

export class SpeexAgc {
  readonly frameSize: number
  private readonly window: Float32Array
  private readonly fftSize: number
  private readonly fft: Fft
  private readonly weight: Float64Array
  private readonly re: Float64Array
  private readonly im: Float64Array
  // Previous frame (the window spans two frames) and the second half of the previous window, gain applied
  private readonly prev: Float32Array
  private readonly outbuf: Float32Array
  private readonly frame: Float32Array

  private readonly maxGain: number
  private readonly maxIncrease: number
  private readonly maxDecrease: number
  private readonly level: number

  private loudness = 1e-15
  private loudnessAccum = 0
  private prevLoudness = 1
  private initMax = 1
  private nbAdapt = 0
  gain = 1

  // Speech probability, one band (see header)
  private s = 0
  private sMin = 0
  private sTmp = 0
  private minCount = 0
  private noise = 0
  private oldPs = 0
  private zeta = 0

  constructor(
    readonly sampleRate: number,
    settings: AgcSettings = SRS_AGC,
  ) {
    // SRS: OUTPUT_SAMPLE_RATE * 10 / 1000
    const n = Math.round(sampleRate / 100)
    this.frameSize = n
    this.window = conjWindow(2 * n)
    let size = 1
    while (size < 2 * n) size <<= 1
    this.fftSize = size
    this.fft = new Fft(size)
    this.re = new Float64Array(size)
    this.im = new Float64Array(size)
    // Speex loudness_weight at the frequency of each bin of the zero-padded FFT
    this.weight = new Float64Array(size / 2)
    for (let k = 0; k < size / 2; k++) {
      const ff = (k * sampleRate) / size
      let w = 0.35 - (0.35 * ff) / 16000 + 0.73 * Math.exp((-0.5 * (ff - 3800) * (ff - 3800)) / 9e5)
      if (w < 0.01) w = 0.01
      this.weight[k] = w * w
    }
    this.prev = new Float32Array(n)
    this.outbuf = new Float32Array(n)
    this.frame = new Float32Array(2 * n)
    this.level = Math.min(32768, Math.max(1, settings.target))
    this.maxGain = Math.exp(0.11513 * settings.maxGainDb)
    this.maxIncrease = Math.exp((0.11513 * settings.incrementDb * n) / sampleRate)
    this.maxDecrease = Math.exp((0.11513 * settings.decrementDb * n) / sampleRate)
  }

  // Processes every full 10 ms frame of `samples` in place (in -1..1); a partial frame at the end is left as is,
  // like SRS's SpeexPreprocessorProvider
  process(samples: Float32Array) {
    const n = this.frameSize
    for (let off = 0; off + n <= samples.length; off += n) this.processFrame(samples.subarray(off, off + n))
  }

  private processFrame(x: Float32Array) {
    const n = this.frameSize
    const win = this.window
    const frame = this.frame
    // Speex works on 16-bit values: same scale here
    for (let i = 0; i < n; i++) {
      frame[i] = this.prev[i] * win[i]
      const v = Math.max(-1, Math.min(1, x[i])) * 32767
      frame[n + i] = v * win[n + i]
      this.prev[i] = v
    }
    this.nbAdapt = Math.min(this.nbAdapt + 1, 20000)
    const loudness = this.analyse()
    const pframe = this.speechProbability()
    const gain = this.computeGain(pframe, loudness)

    // Gain, then the limiter on the whole window
    let max = 0
    for (let i = 0; i < 2 * n; i++) {
      frame[i] *= gain
      const a = Math.abs(frame[i])
      if (a > max) max = a
    }
    const damp = max > LIMIT ? LIMIT / max : 1
    // Synthesis window and overlap-add: the output is the previous frame
    for (let i = 0; i < n; i++) {
      const y = this.outbuf[i] + frame[i] * damp * win[i]
      this.outbuf[i] = frame[n + i] * damp * win[n + i]
      // Speex writes 16-bit samples (WORD2INT saturates)
      x[i] = Math.max(-32768, Math.min(32767, y)) / 32768
    }
  }

  // Power spectrum of the windowed frame: returns Speex's loudness and keeps the total power for the speech
  // probability. Speex's FFT has 2N points scaled by 1/(2N); this one is zero-padded to a power of two, scaled to match.
  private framePower = 0

  private analyse(): number {
    const { re, im, frame, fftSize } = this
    re.fill(0)
    im.fill(0)
    for (let i = 0; i < frame.length; i++) re[i] = frame[i]
    this.fft.run(re, im)
    const n = this.frameSize
    const scale = 1 / (2 * n * fftSize)
    let weighted = 0
    let total = 0
    // Speex sums from its bin 2
    for (let k = Math.round(fftSize / n); k < fftSize / 2; k++) {
      const p = re[k] * re[k] + im[k] * im[k]
      weighted += p * this.weight[k]
      total += p
    }
    // Speex: ps[i] = |X_i / 2N|^2 on N bins; sums over bins scale with the bin count
    this.framePower = (total * (2 * n)) / (fftSize * 4 * n * n)
    return Math.sqrt(1 + 2 * n * weighted * scale)
  }

  // Speex update_noise_prob + a priori SNR + Pframe, on one band
  private speechProbability(): number {
    const ps = this.framePower
    this.s = 0.8 * this.s + 0.2 * ps
    if (this.nbAdapt === 1) this.sMin = this.sTmp = 0
    this.minCount++
    const minRange = this.nbAdapt < 100 ? 15 : this.nbAdapt < 1000 ? 50 : this.nbAdapt < 10000 ? 150 : 300
    if (this.minCount > minRange) {
      this.minCount = 0
      this.sMin = Math.min(this.sTmp, this.s)
      this.sTmp = this.s
    } else {
      this.sMin = Math.min(this.sMin, this.s)
      this.sTmp = Math.min(this.sTmp, this.s)
    }
    const speech = 0.4 * this.s > this.sMin
    const beta = Math.max(0.03, 1 / this.nbAdapt)
    if (!speech || ps < this.noise) this.noise = Math.max(0, (1 - beta) * this.noise + beta * ps)
    if (this.nbAdapt === 1) this.oldPs = ps
    const totNoise = 1 + this.noise
    const post = Math.min(ps / totNoise - 1, 100)
    const gamma = 0.1 + 0.89 * Math.pow(this.oldPs / (this.oldPs + totNoise), 2)
    const prior = Math.min(gamma * Math.max(0, post) + (1 - gamma) * (this.oldPs / totNoise), 100)
    this.zeta = 0.7 * this.zeta + 0.3 * prior
    // Speex keeps the denoised power; with the Wiener gain of this band
    const g = prior / (1 + prior)
    this.oldPs = 0.2 * this.oldPs + 0.8 * g * g * ps
    return 0.1 + 0.899 / (1 + 0.15 / Math.max(this.zeta, 1e-9))
  }

  // Speex speex_compute_agc
  private computeGain(pframe: number, loudness: number): number {
    if (pframe > 0.3) {
      const rate = 0.03 * pframe * pframe
      this.loudness = (1 - rate) * this.loudness + rate * Math.pow(AMP_SCALE * loudness, LOUDNESS_EXP)
      this.loudnessAccum = (1 - rate) * this.loudnessAccum + rate
      if (this.initMax < this.maxGain && this.nbAdapt > 20) this.initMax *= 1 + 0.1 * pframe * pframe
    }
    let target = AMP_SCALE * this.level * Math.pow(this.loudness / (1e-4 + this.loudnessAccum), -1 / LOUDNESS_EXP)
    if ((pframe > 0.5 && this.nbAdapt > 20) || target < this.gain) {
      if (target > this.maxIncrease * this.gain) target = this.maxIncrease * this.gain
      if (target < this.maxDecrease * this.gain && loudness < 10 * this.prevLoudness)
        target = this.maxDecrease * this.gain
      if (target > this.maxGain) target = this.maxGain
      if (target > this.initMax) target = this.initMax
      this.gain = target
    }
    this.prevLoudness = loudness
    return this.gain
  }
}

/**
 * SpeexAgc on a stream that comes in blocks of any size (an AudioWorklet's 128 samples), with its gate (1 while a
 * transmission plays): the voice comes out one 10 ms frame late, the gate delayed alike. The SITAC's player runs it on
 * a saved recording's track, every voice of a side mixed in it (VMCT FEAT-SITAC-FLIGHT-RECORDING 10).
 */
export class StreamAgc {
  private readonly agc: SpeexAgc
  private readonly voiceIn: Float32Array
  private readonly gateIn: Float32Array
  private readonly voiceOut: Float32Array
  private readonly gateOut: Float32Array
  private pos = 0
  private voice = new Float32Array(0)
  private gate = new Float32Array(0)

  constructor(sampleRate: number, settings: AgcSettings = SRS_AGC) {
    this.agc = new SpeexAgc(sampleRate, settings)
    const n = this.agc.frameSize
    this.voiceIn = new Float32Array(n)
    this.gateIn = new Float32Array(n)
    this.voiceOut = new Float32Array(n)
    this.gateOut = new Float32Array(n)
  }

  /** The block, gain applied, one frame late; the arrays returned are reused by the next call. */
  process(voice: Float32Array, gate: Float32Array): [Float32Array, Float32Array] {
    if (this.voice.length !== voice.length) {
      this.voice = new Float32Array(voice.length)
      this.gate = new Float32Array(voice.length)
    }
    const n = this.voiceIn.length
    for (let i = 0; i < voice.length; i++) {
      this.voice[i] = this.voiceOut[this.pos]
      this.gate[i] = this.gateOut[this.pos]
      this.voiceIn[this.pos] = voice[i]
      this.gateIn[this.pos] = gate[i] ?? 0
      if (++this.pos === n) {
        this.agc.process(this.voiceIn)
        this.voiceOut.set(this.voiceIn)
        this.gateOut.set(this.gateIn)
        this.pos = 0
      }
    }
    return [this.voice, this.gate]
  }
}

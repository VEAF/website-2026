// Browser audio of the live radio: Opus decoding per speaker (WebCodecs), automatic gain per speaker (speexAgc.ts),
// radio effects per radio (radioDsp.ts in an AudioWorklet), one volume and one stereo position per radio
// (Web Audio), microphone capture and Opus encoding for push-to-talk.
// The SITAC's player plays its recorded radio through the same radios (`ReplayAudio`, VMCT FEAT-SITAC-FLIGHT-RECORDING 10):
// the same effects and automatic gain, not a second audio chain.
import { FRAME_SAMPLES, Framer, Resampler, SAMPLE_RATE } from '@/utils/liveRadio'
import type { FxAssets, FxModulation } from '@/utils/radioDsp'
import type { FxMessage } from '@/utils/radioFxWorklet'
import { SpeexAgc } from '@/utils/speexAgc'
import fxWorkletUrl from '@/utils/radioFxWorklet?worker&url'

export interface LiveAudio {
  // One Opus frame from `speaker`, heard on these radios
  play(speaker: number, opus: Uint8Array, radios: number[]): void
  // volume 0..1 (0 = muted), pan -1 (left) .. 1 (right)
  setRadio(index: number, volume: number, pan: number): void
  // Frequency and modulation of a radio: they set its noise and its NATO tone
  setBand(index: number, freqMhz: number, modulation: FxModulation): void
  // Radio effects (filters, noise, tone, clicks) and automatic gain, both on by default like SRS
  setEffects(on: boolean): void
  setAgc(on: boolean): void
  // Echo cancellation of the microphone, off by default like SRS: for a listener on loudspeakers
  setEchoCancellation(on: boolean): Promise<void>
  // Asks for the microphone once; `onFrame` gets each 40 ms Opus frame while transmitting
  startMic(onFrame: (opus: Uint8Array) => void): Promise<void>
  readonly micReady: boolean
  // Resolves once the last frame of a transmission went out; `radio` gets SRS's transmit clicks
  setTransmitting(on: boolean, radio?: number): Promise<void>
  close(): void
}

/**
 * What the SITAC's player needs of the live radio's audio to play its recorded radio. A radio here is one frequency of
 * the period replayed (its noise and NATO tone follow it, as on the live radio).
 */
export interface ReplayAudio {
  setRadio(index: number, volume: number, pan: number): void
  setBand(index: number, freqMhz: number, modulation: FxModulation): void
  setEffects(on: boolean): void
  setAgc(on: boolean): void
  /** A transmission of a buffer as the gateway stored it (Ogg Opus), decoded once. */
  decode(data: ArrayBuffer): Promise<AudioBuffer>
  /**
   * Plays `clip` on radio `index` from `offsetS` (its seconds) at `rate`: the automatic gain is kept per `sender`, as
   * SRS keeps it; returns what stops it.
   */
  playClip(index: number, clip: AudioBuffer, offsetS: number, rate: number, sender: string): () => void
  /** A saved recording's track (every voice of a side mixed) heard on radio `index`, its automatic gain on the radio. */
  attachTrack(index: number, element: HTMLMediaElement): void
  /** Whether a transmission plays on the track at the moment shown: the clicks and noise follow it. */
  setGate(index: number, on: boolean): void
  close(): void
}

// Playout delay that absorbs network jitter; frames later than this restart the speaker's playout
const JITTER_S = 0.08
// Beyond this backlog a speaker's frames are dropped: latency stays bounded
const MAX_BACKLOG_S = 0.4
const SPEAKER_IDLE_MS = 30_000
// A speaker's automatic gain is forgotten after 10 minutes of silence (a pilot who left)
const AGC_IDLE_MS = 600_000
const FRAME_US = 40_000
// Start and end clicks and NATO tone of the SRS client (public/audio/srs, GPL-3.0: see the README there)
const ASSET_DIR = '/audio/srs/'

// Microphone tap: posts each input block to the page while transmitting
const MIC_WORKLET = `
class VeafMic extends AudioWorkletProcessor {
  constructor() {
    super()
    this.on = false
    this.port.onmessage = (e) => { this.on = e.data }
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (this.on && ch) this.port.postMessage(ch.slice(0))
    return true
  }
}
registerProcessor('veaf-mic', VeafMic)
`

interface Speaker {
  id: number
  decoder: AudioDecoder
  // Decoded frames come out in order: the radios of each frame, keyed by its timestamp
  radios: Map<number, number[]>
  seq: number
  playhead: number
  lastAt: number
}

interface RadioOutput {
  // Voice (channel 0) and gate (channel 1) of every speaker heard on this radio
  input: GainNode
  // Effects worklet once loaded; before that, channel 0 goes straight to the volume
  fx: AudioWorkletNode | null
  split: ChannelSplitterNode
  gain: GainNode
  pan: StereoPannerNode
  band: { freqHz: number; modulation: FxModulation }
  // a saved recording's track plays here: the automatic gain runs in the effects worklet (StreamAgc)
  trackAgc: boolean
}

// A saved recording's track, routed into a radio with its gate
interface Track {
  index: number
  gate: ConstantSourceNode
}

export class WebAudioRadio implements LiveAudio, ReplayAudio {
  private readonly ctx: AudioContext
  private readonly outputs: RadioOutput[] = []
  private readonly speakers = new Map<number, Speaker>()
  // Gain state per speaker, kept when an idle speaker's decoder goes: SRS keeps it as long as the sender is connected
  // Kept across a speaker's silences, as SRS keeps its Speex preprocessor; dropped after AGC_IDLE_MS
  private readonly agcs = new Map<number, { agc: SpeexAgc; lastAt: number }>()
  private assetsSent = false
  private effects = true
  private agc = true
  private assets: FxAssets | null = null
  private stream: MediaStream | null = null
  private mic: AudioWorkletNode | null = null
  private micSource: MediaStreamAudioSourceNode | null = null
  private micOpening: Promise<void> | null = null
  // Echo cancellation wanted, and the one the open microphone was opened with
  private echo = false
  private streamEcho = false
  private encoder: AudioEncoder | null = null
  private resampler: Resampler | null = null
  private readonly framer = new Framer()
  private encodedAt = 0
  // The replayed radio: automatic gain per sender, and the clips as they are played (voice and gate), per gain setting
  private readonly clipAgcs = new Map<string, SpeexAgc>()
  private readonly clipBuffers = new WeakMap<AudioBuffer, { agc: boolean; buffer: AudioBuffer }>()
  private readonly tracks = new Map<HTMLMediaElement, Track>()
  // close() may come while the browser asks for the microphone: checked after every await
  private closed = false

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' })
    // Created on a click: allowed to play
    void this.ctx.resume()
    void this.loadEffects()
  }

  get micReady(): boolean {
    return this.encoder !== null
  }

  // Without the worklet or the files, the radio still plays, without effects
  private async loadEffects() {
    try {
      const [, start, end, natoTone] = await Promise.all([
        this.ctx.audioWorklet.addModule(fxWorkletUrl),
        this.loadAsset('RADIO_TRANS_START.wav'),
        this.loadAsset('RADIO_TRANS_END.wav'),
        this.loadAsset('NATO_TONE.wav'),
      ])
      if (this.closed) return
      this.assets = { start, end, natoTone }
      this.outputs.forEach((out) => this.attachFx(out))
    } catch (e) {
      console.warn('Radio en direct : effets radio indisponibles', e)
    }
  }

  private async loadAsset(name: string): Promise<Float32Array> {
    const res = await fetch(ASSET_DIR + name)
    if (!res.ok) throw new Error(`${name} : ${res.status}`)
    // Resampled to the context's rate
    const buffer = await this.ctx.decodeAudioData(await res.arrayBuffer())
    return buffer.getChannelData(0)
  }

  private post(out: RadioOutput, m: FxMessage) {
    out.fx?.port.postMessage(m)
  }

  private attachFx(out: RadioOutput) {
    if (out.fx || !this.assets || this.closed) return
    const fx = new AudioWorkletNode(this.ctx, 'veaf-radio-fx', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
      outputChannelCount: [1],
    })
    out.fx = fx
    // Once per context: the worklet keeps them for every radio
    if (!this.assetsSent) {
      this.post(out, { type: 'assets', assets: this.assets })
      this.assetsSent = true
    }
    this.post(out, { type: 'radio', ...out.band })
    this.post(out, { type: 'enabled', on: this.effects })
    if (out.trackAgc) this.post(out, { type: 'agc', on: this.agc })
    out.input.disconnect()
    out.input.connect(fx).connect(out.gain)
  }

  private output(index: number): RadioOutput {
    let out = this.outputs[index]
    if (!out) {
      const input = this.ctx.createGain()
      input.channelCount = 2
      input.channelCountMode = 'explicit'
      input.channelInterpretation = 'discrete'
      const split = this.ctx.createChannelSplitter(2)
      const gain = this.ctx.createGain()
      const pan = this.ctx.createStereoPanner()
      input.connect(split).connect(gain, 0)
      gain.connect(pan).connect(this.ctx.destination)
      out = this.outputs[index] = { input, fx: null, split, gain, pan, band: { freqHz: 251e6, modulation: 'AM' }, trackAgc: false }
      this.attachFx(out)
    }
    return out
  }

  setRadio(index: number, volume: number, pan: number) {
    const out = this.output(index)
    out.gain.gain.value = Math.max(0, Math.min(1, volume))
    out.pan.pan.value = Math.max(-1, Math.min(1, pan))
  }

  setBand(index: number, freqMhz: number, modulation: FxModulation) {
    const out = this.output(index)
    out.band = { freqHz: freqMhz * 1e6, modulation }
    this.post(out, { type: 'radio', ...out.band })
  }

  setEffects(on: boolean) {
    this.effects = on
    for (const out of this.outputs) if (out) this.post(out, { type: 'enabled', on })
  }

  setAgc(on: boolean) {
    this.agc = on
    for (const out of this.outputs) if (out?.trackAgc) this.post(out, { type: 'agc', on })
  }

  // --- the SITAC's replayed radio

  decode(data: ArrayBuffer): Promise<AudioBuffer> {
    return this.ctx.decodeAudioData(data)
  }

  // The clip as played: its voice, gain applied for its sender when the automatic gain is on, and its gate
  private clipBuffer(clip: AudioBuffer, sender: string): AudioBuffer {
    const known = this.clipBuffers.get(clip)
    if (known && known.agc === this.agc) return known.buffer
    const samples = new Float32Array(clip.length)
    clip.copyFromChannel(samples, 0)
    if (this.agc) {
      let agc = this.clipAgcs.get(sender)
      if (!agc || agc.sampleRate !== clip.sampleRate) this.clipAgcs.set(sender, (agc = new SpeexAgc(clip.sampleRate)))
      agc.process(samples)
    }
    const buffer = this.ctx.createBuffer(2, samples.length, clip.sampleRate)
    buffer.copyToChannel(samples, 0)
    buffer.getChannelData(1).fill(1)
    this.clipBuffers.set(clip, { agc: this.agc, buffer })
    return buffer
  }

  playClip(index: number, clip: AudioBuffer, offsetS: number, rate: number, sender: string): () => void {
    void this.ctx.resume()
    const source = this.ctx.createBufferSource()
    source.buffer = this.clipBuffer(clip, sender)
    source.playbackRate.value = rate
    source.connect(this.output(index).input)
    source.start(this.ctx.currentTime, Math.max(0, offsetS))
    return () => {
      try {
        source.stop()
      } catch {
        // already ended
      }
      source.disconnect()
    }
  }

  attachTrack(index: number, element: HTMLMediaElement) {
    void this.ctx.resume()
    if (this.tracks.has(element)) return
    const out = this.output(index)
    out.trackAgc = true
    this.post(out, { type: 'agc', on: this.agc })
    // the track on channel 0 (mixed down to one channel), its gate on channel 1
    const merger = this.ctx.createChannelMerger(2)
    this.ctx.createMediaElementSource(element).connect(merger, 0, 0)
    const gate = this.ctx.createConstantSource()
    gate.offset.value = 0
    gate.connect(merger, 0, 1)
    gate.start()
    merger.connect(out.input)
    this.tracks.set(element, { index, gate })
  }

  setGate(index: number, on: boolean) {
    for (const track of this.tracks.values()) {
      if (track.index === index) track.gate.offset.setValueAtTime(on ? 1 : 0, this.ctx.currentTime)
    }
  }

  private speaker(id: number): Speaker {
    let s = this.speakers.get(id)
    if (s) return s
    const speaker: Speaker = {
      id,
      decoder: new AudioDecoder({
        output: (data) => this.schedule(speaker, data),
        // A broken stream: start again with a fresh decoder on the next frame
        error: () => this.dropSpeaker(id),
      }),
      radios: new Map(),
      seq: 0,
      playhead: 0,
      lastAt: 0,
    }
    speaker.decoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1 })
    this.speakers.set(id, speaker)
    s = speaker
    return s
  }

  private dropSpeaker(id: number) {
    const s = this.speakers.get(id)
    this.speakers.delete(id)
    if (s && s.decoder.state !== 'closed') s.decoder.close()
  }

  play(speakerId: number, opus: Uint8Array, radios: number[]) {
    const now = performance.now()
    for (const [id, s] of this.speakers) if (now - s.lastAt > SPEAKER_IDLE_MS) this.dropSpeaker(id)
    for (const [id, a] of this.agcs) if (now - a.lastAt > AGC_IDLE_MS) this.agcs.delete(id)
    const s = this.speaker(speakerId)
    s.lastAt = now
    const timestamp = s.seq++ * FRAME_US
    s.radios.set(timestamp, radios)
    s.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, data: opus }))
  }

  private schedule(s: Speaker, data: AudioData) {
    const radios = s.radios.get(data.timestamp) ?? []
    s.radios.delete(data.timestamp)
    try {
      const now = this.ctx.currentTime
      if (s.playhead < now + 0.01) s.playhead = now + JITTER_S
      if (s.playhead > now + MAX_BACKLOG_S || radios.length === 0) return
      // Chrome hands out 48 kHz whatever the configured rate: read it on every frame
      const samples = new Float32Array(data.numberOfFrames)
      data.copyTo(samples, { planeIndex: 0, format: 'f32-planar' })
      // Per speaker, before the radios, like SRS (one Speex preprocessor per sender)
      if (this.agc) {
        let entry = this.agcs.get(s.id)
        if (!entry || entry.agc.sampleRate !== data.sampleRate) {
          this.agcs.set(s.id, (entry = { agc: new SpeexAgc(data.sampleRate), lastAt: 0 }))
        }
        entry.lastAt = performance.now()
        const agc = entry.agc
        agc.process(samples)
      }
      // Channel 1 tells the effects that a transmission is playing (start and end clicks, noise)
      const buffer = this.ctx.createBuffer(2, samples.length, data.sampleRate)
      buffer.copyToChannel(samples, 0)
      buffer.getChannelData(1).fill(1)
      const source = this.ctx.createBufferSource()
      source.buffer = buffer
      for (const r of radios) source.connect(this.output(r).input)
      source.start(s.playhead)
      s.playhead += buffer.duration
    } finally {
      data.close()
    }
  }

  // One opening at a time: a second press while the browser asks for the microphone waits for the same one
  startMic(onFrame: (opus: Uint8Array) => void): Promise<void> {
    if (this.encoder) return Promise.resolve()
    this.micOpening ??= this.openMic(onFrame).catch((e) => {
      this.micOpening = null
      throw e
    })
    return this.micOpening
  }

  private async openMic(onFrame: (opus: Uint8Array) => void) {
    const echo = this.echo
    const stream = await navigator.mediaDevices.getUserMedia({ audio: this.micConstraints(echo) })
    this.stream = stream
    this.streamEcho = echo
    this.releaseIfClosed()
    const url = URL.createObjectURL(new Blob([MIC_WORKLET], { type: 'application/javascript' }))
    try {
      await this.ctx.audioWorklet.addModule(url)
    } finally {
      URL.revokeObjectURL(url)
    }
    this.releaseIfClosed()
    // The context runs at the device's rate (Firefox refuses a 16 kHz context on a microphone): resample here
    this.resampler = new Resampler(this.ctx.sampleRate, SAMPLE_RATE)
    const encoder = new AudioEncoder({
      output: (chunk) => {
        const bytes = new Uint8Array(chunk.byteLength)
        chunk.copyTo(bytes)
        onFrame(bytes)
      },
      error: (e) => console.warn('Radio en direct : encodeur Opus', e),
    })
    // 24 kbit/s: the default (about 64) makes frames SRS clients handle badly; 40 ms frames like SRS
    encoder.configure({
      codec: 'opus',
      sampleRate: SAMPLE_RATE,
      numberOfChannels: 1,
      bitrate: 24000,
      opus: { frameDuration: FRAME_US, application: 'voip' },
    } as AudioEncoderConfig)
    const mic = new AudioWorkletNode(this.ctx, 'veaf-mic')
    mic.port.onmessage = (e: MessageEvent<Float32Array>) => this.encode(e.data)
    this.micSource = this.ctx.createMediaStreamSource(this.stream)
    this.micSource.connect(mic)
    // Silent output: keeps the node running in every browser
    mic.connect(this.ctx.destination)
    this.mic = mic
    this.encoder = encoder
    // Switched while the browser asked for the microphone: the open one already works, a failure here only
    // keeps the old setting
    if (this.echo !== this.streamEcho) this.reopenMic().catch((e) => console.warn("Radio en direct : annulation d'écho non appliquée", e))
  }

  // Like the SRS client's microphone: noise suppression on (Speex denoise, -30 dB), automatic gain off
  // (SpeexProcessor turns it off), no echo cancellation unless the listener asks for it (SRS has none)
  private micConstraints(echo: boolean): MediaTrackConstraints {
    return { channelCount: 1, echoCancellation: echo, noiseSuppression: true, autoGainControl: false }
  }

  async setEchoCancellation(on: boolean) {
    this.echo = on
    if (this.mic && this.stream && on !== this.streamEcho) await this.reopenMic()
  }

  // Browsers do not reliably switch echo cancellation on a live track: open the microphone again with the
  // new setting and feed the same encoder from it
  private async reopenMic() {
    const echo = this.echo
    const stream = await navigator.mediaDevices.getUserMedia({ audio: this.micConstraints(echo) })
    if (this.closed || !this.mic || this.echo !== echo) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    this.micSource?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = stream
    this.streamEcho = echo
    this.micSource = this.ctx.createMediaStreamSource(stream)
    this.micSource.connect(this.mic)
  }

  // The radio was closed during an await: free the microphone (its indicator goes off) and stop there
  private releaseIfClosed() {
    if (!this.closed) return
    this.stream?.getTracks().forEach((t) => t.stop())
    this.stream = null
    throw new Error('radio fermée')
  }

  private encode(block: Float32Array) {
    if (!this.encoder || !this.resampler || this.encoder.state !== 'configured') return
    for (const frame of this.framer.push(this.resampler.push(block))) {
      const data = new AudioData({
        format: 'f32',
        sampleRate: SAMPLE_RATE,
        numberOfFrames: FRAME_SAMPLES,
        numberOfChannels: 1,
        timestamp: this.encodedAt,
        data: frame,
      })
      this.encodedAt += FRAME_US
      this.encoder.encode(data)
      data.close()
    }
  }

  async setTransmitting(on: boolean, radio?: number) {
    this.mic?.port.postMessage(on)
    const out = radio === undefined ? undefined : this.outputs[radio]
    if (out) this.post(out, { type: 'transmit', on })
    if (on) return
    this.framer.reset()
    this.resampler?.reset()
    if (this.encoder?.state === 'configured') await this.encoder.flush().catch(() => undefined)
  }

  close() {
    this.closed = true
    for (const track of this.tracks.values()) track.gate.stop()
    this.tracks.clear()
    for (const id of [...this.speakers.keys()]) this.dropSpeaker(id)
    this.mic?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close()
    this.encoder = null
    void this.ctx.close()
  }
}

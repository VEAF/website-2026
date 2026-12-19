// AudioWorklet of one page radio: runs RadioFx (radioDsp.ts) on its input.
// Input: 2 channels, 0 = voice, 1 = gate (1 while a transmission plays); output: 1 channel.
// A radio of the SITAC's player that plays a saved recording's track (every voice of a side mixed) also runs the
// automatic gain here, before the effects (`agc`); the live radio and the buffer's transmissions run it per speaker.
// Loaded by liveRadioAudio.ts through Vite's `?worker&url`, which bundles radioDsp.ts in.
import { RadioFx, type FxAssets, type FxModulation } from '@/utils/radioDsp'
import { StreamAgc } from '@/utils/speexAgc'

declare const sampleRate: number
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

export type FxMessage =
  | { type: 'assets'; assets: FxAssets }
  | { type: 'radio'; freqHz: number; modulation: FxModulation }
  | { type: 'enabled'; on: boolean }
  | { type: 'transmit'; on: boolean }
  | { type: 'agc'; on: boolean }

// The sounds are the same for every radio: sent once, to the first radio, and kept for all the radios of the
// context (one AudioWorkletGlobalScope per context), instead of a copy of the NATO tone per radio
let sharedAssets: FxAssets | null = null

class VeafRadioFx extends AudioWorkletProcessor {
  private readonly fx = new RadioFx(sampleRate)
  private silence = new Float32Array(128)
  private assets: FxAssets | null = null
  private agc: StreamAgc | null = null

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent<FxMessage>) => {
      const m = e.data
      if (m.type === 'assets') sharedAssets = m.assets
      else if (m.type === 'radio') this.fx.setRadio(m.freqHz, m.modulation)
      else if (m.type === 'enabled') {
        if (this.fx.enabled !== m.on) this.fx.reset()
        this.fx.enabled = m.on
      } else if (m.type === 'transmit') this.fx.transmit(m.on)
      else if (m.type === 'agc') this.agc = m.on ? (this.agc ?? new StreamAgc(sampleRate)) : null
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const out = outputs[0][0]
    const input = inputs[0]
    if (this.silence.length !== out.length) this.silence = new Float32Array(out.length)
    if (this.assets !== sharedAssets && sharedAssets !== null) this.fx.setAssets((this.assets = sharedAssets))
    // No source playing: the input has no channel
    let voice = input[0] ?? this.silence
    let gate = input[1] ?? null
    if (this.agc && gate) [voice, gate] = this.agc.process(voice, gate)
    this.fx.process(voice, gate, out)
    return true
  }
}

registerProcessor('veaf-radio-fx', VeafRadioFx)

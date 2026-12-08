// AudioWorklet of one page radio: runs RadioFx (radioDsp.ts) on its input.
// Input: 2 channels, 0 = voice, 1 = gate (1 while a transmission plays); output: 1 channel.
// Loaded by liveRadioAudio.ts through Vite's `?worker&url`, which bundles radioDsp.ts in.
import { RadioFx, type FxAssets, type FxModulation } from '@/utils/radioDsp'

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

// The sounds are the same for every radio: sent once, to the first radio, and kept for all the radios of the
// context (one AudioWorkletGlobalScope per context), instead of a copy of the NATO tone per radio
let sharedAssets: FxAssets | null = null

class VeafRadioFx extends AudioWorkletProcessor {
  private readonly fx = new RadioFx(sampleRate)
  private silence = new Float32Array(128)
  private assets: FxAssets | null = null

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
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    const out = outputs[0][0]
    const input = inputs[0]
    if (this.silence.length !== out.length) this.silence = new Float32Array(out.length)
    if (this.assets !== sharedAssets && sharedAssets !== null) this.fx.setAssets((this.assets = sharedAssets))
    // No source playing: the input has no channel
    const voice = input[0] ?? this.silence
    this.fx.process(voice, input[1] ?? null, out)
    return true
  }
}

registerProcessor('veaf-radio-fx', VeafRadioFx)

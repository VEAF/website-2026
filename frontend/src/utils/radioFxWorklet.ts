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

class VeafRadioFx extends AudioWorkletProcessor {
  private readonly fx = new RadioFx(sampleRate)
  private silence = new Float32Array(128)

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent<FxMessage>) => {
      const m = e.data
      if (m.type === 'assets') this.fx.setAssets(m.assets)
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
    // No source playing: the input has no channel
    const voice = input[0] ?? this.silence
    this.fx.process(voice, input[1] ?? null, out)
    return true
  }
}

registerProcessor('veaf-radio-fx', VeafRadioFx)

// Wire format of the SRS gateway's web client (gateway API.md, "client web"), little-endian.
// Downlink, type 1: u8 type, u16 radio mask, u32 speaker id, u32 packet number, then one Opus frame (16 kHz,
// mono, 40 ms). Type 2 adds a u16 mask of the radios that heard it on their guard watch, after the radio mask.
// Uplink, type 2: u8 type, u16 mask of the radios sending on their frequency, u16 mask of the radios sending on
// their guard frequency, then one Opus frame.

export const FRAME_VOICE = 1
export const FRAME_VOICE_MULTI = 2
export const DOWN_HEADER_SIZE = 11
export const DOWN_GUARD_HEADER_SIZE = 13
export const UP_HEADER_SIZE = 5
// Opus at 16 kHz in 40 ms frames: what SRS expects
export const SAMPLE_RATE = 16000
export const FRAME_SAMPLES = 640

export interface DownFrame {
  mask: number
  // Radios (within `mask`) that heard it on their guard watch
  guardMask: number
  speaker: number
  number: number
  opus: Uint8Array
}

export function parseDownFrame(buffer: ArrayBuffer): DownFrame | null {
  const view = new DataView(buffer)
  const type = buffer.byteLength > 0 ? view.getUint8(0) : 0
  if (type === FRAME_VOICE && buffer.byteLength > DOWN_HEADER_SIZE) {
    return {
      mask: view.getUint16(1, true),
      guardMask: 0,
      speaker: view.getUint32(3, true),
      number: view.getUint32(7, true),
      opus: new Uint8Array(buffer, DOWN_HEADER_SIZE),
    }
  }
  if (type === FRAME_VOICE_MULTI && buffer.byteLength > DOWN_GUARD_HEADER_SIZE) {
    return {
      mask: view.getUint16(1, true),
      guardMask: view.getUint16(3, true),
      speaker: view.getUint32(5, true),
      number: view.getUint32(9, true),
      opus: new Uint8Array(buffer, DOWN_GUARD_HEADER_SIZE),
    }
  }
  return null
}

// One transmission on several radios at once: one SRS packet with one segment per frequency (gateway side)
export function buildUpFrame(mask: number, guardMask: number, opus: Uint8Array): Uint8Array {
  const frame = new Uint8Array(UP_HEADER_SIZE + opus.byteLength)
  const view = new DataView(frame.buffer)
  view.setUint8(0, FRAME_VOICE_MULTI)
  view.setUint16(1, mask, true)
  view.setUint16(3, guardMask, true)
  frame.set(opus, UP_HEADER_SIZE)
  return frame
}

// Uplink frame of a gateway older than protocol 2: one radio, no guard
export function buildUpFrameV1(radio: number, opus: Uint8Array): Uint8Array {
  const frame = new Uint8Array(2 + opus.byteLength)
  frame[0] = FRAME_VOICE
  frame[1] = radio
  frame.set(opus, 2)
  return frame
}

export function radiosInMask(mask: number, count: number): number[] {
  const radios: number[] = []
  for (let i = 0; i < count; i++) if (mask & (1 << i)) radios.push(i)
  return radios
}

// Linear resampling of the microphone (the AudioContext runs at the device's rate) to 16 kHz.
// Good enough for voice through a radio filter; `carry` keeps the fractional position between blocks.
export class Resampler {
  private pos = 0
  private last = 0

  constructor(
    private readonly from: number,
    private readonly to: number = SAMPLE_RATE,
  ) {}

  push(input: Float32Array): Float32Array {
    if (this.from === this.to) return input
    const step = this.from / this.to
    const out: number[] = []
    // `pos` counts from the sample before `input[0]` (kept in `last`)
    while (this.pos < input.length) {
      const i = Math.floor(this.pos)
      const frac = this.pos - i
      const a = i === 0 ? this.last : input[i - 1]
      const b = input[i]
      out.push(a + (b - a) * frac)
      this.pos += step
    }
    this.pos -= input.length
    this.last = input[input.length - 1] ?? this.last
    return Float32Array.from(out)
  }

  reset() {
    this.pos = 0
    this.last = 0
  }
}

// Cuts a stream of samples into 40 ms frames
export class Framer {
  private buffer: Float32Array<ArrayBuffer> = new Float32Array(FRAME_SAMPLES)
  private filled = 0

  push(samples: Float32Array): Float32Array<ArrayBuffer>[] {
    const frames: Float32Array<ArrayBuffer>[] = []
    let offset = 0
    while (offset < samples.length) {
      const n = Math.min(FRAME_SAMPLES - this.filled, samples.length - offset)
      this.buffer.set(samples.subarray(offset, offset + n), this.filled)
      this.filled += n
      offset += n
      if (this.filled === FRAME_SAMPLES) {
        frames.push(this.buffer)
        this.buffer = new Float32Array(FRAME_SAMPLES)
        this.filled = 0
      }
    }
    return frames
  }

  reset() {
    this.filled = 0
  }
}

// Why the gateway refused a transmission
export const TX_DENIED: Record<string, string> = {
  no_right: "Vous n'avez pas le droit d'émettre.",
  expired: 'Session radio expirée : reconnexion en cours.',
  not_tuned: "Cette radio n'est pas réglée.",
  frame_too_big: 'Trame audio trop grosse.',
  guard: 'La garde est réservée aux administrateurs.',
  not_connected: "La passerelle n'est pas connectée au serveur SRS.",
  rate: "Trop d'émissions en une minute, patientez un peu.",
  too_long: 'Émission coupée : trop longue.',
  too_many: 'Trop de fréquences dans une même émission.',
}

// The gateway closes a session after `max_session_s` (2 h): the page asks for a new ticket and reconnects
export const CLOSE_EXPIRED = 4408

// Why the gateway closed the connection
export const CLOSE_REASONS: Record<number, string> = {
  4400: 'La passerelle a refusé une trame : connexion fermée.',
  4401: 'Ticket refusé ou expiré : reconnectez-vous.',
  4408: 'Session radio expirée : reconnectez-vous.',
  4409: 'La radio a été ouverte dans un autre onglet.',
  4410: 'Votre accès à la radio a été coupé.',
  4429: "Trop d'auditeurs pour le moment, réessayez plus tard.",
  4503: 'Le serveur SRS est indisponible.',
  1001: 'La passerelle redémarre : reconnectez-vous dans un instant.',
}

// WebCodecs (Opus in and out) and AudioWorklet: Chrome, Edge, Safari 26+, Firefox 130+
export function liveRadioSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'AudioDecoder' in window &&
    'AudioEncoder' in window &&
    'AudioWorkletNode' in window &&
    !!navigator.mediaDevices?.getUserMedia
  )
}

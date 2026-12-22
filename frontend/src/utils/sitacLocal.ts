// A SITAC recording opened from the visitor's PC (VMCT FEAT-SITAC-FLIGHT-RECORDING 04, D19): the zip of an export,
// read by the browser alone. Nothing of it is sent to the site nor stored: the player asks this reader what it asks
// the backend for a recording on the site (its time axis, a window of one view, its radio).
//
// The reading is the backend's own (`sitac_store.window`, `scan`, `flight_segments`), ported: the same file gives the
// same replay. The zip is read with fflate (a few kB gzipped, no dependency): the browser has no zip reader, and its
// DecompressionStream does not say where one gzip member of a chunk ends.
import { Gunzip, strFromU8, unzipSync } from 'fflate'
import { applyChange, layFrame } from '@/utils/sitacReplay'
import type {
  ReplayInfo,
  ReplayLine,
  ReplayMission,
  ReplayMark,
  ReplayObjects,
  ReplayRadioTrack,
  ReplaySegment,
  ReplayTransmission,
  ReplayView,
  ReplayWindow,
} from '@/types/sitacReplay'
import { REPLAY_VIEWS } from '@/types/sitacReplay'

export const FORMAT = 'veaf-sitac-recording'
/** The newest version of the format this page reads (`sitac_store.FORMAT_VERSION` of the backend). */
export const FORMAT_VERSION = 1
/** A file larger than this would not fit in the tab's memory: a 3 h evening with its radio is about 100 MB. */
export const LOCAL_MAX_BYTES = 1024 * 1024 * 1024
/** The longest window the player asks (`sitac_replay.WINDOW_MAX_S`). */
export const WINDOW_S = 600
/** The longest text of a mark (`sitac_store.MARK_TEXT_MAX`) */
const MARK_TEXT_MAX = 80
/** A pause shorter than this is not a gap (`sitac_store.GAP_SECONDS`). */
const GAP_SECONDS = 30

const CHUNK = /^chunks\/chunk-(\d{13})\.jsonl\.gz$/
const RADIO = /^radio\/[A-Za-z0-9_-]{1,48}\.ogg$/
const TRANSMISSIONS = 'radio/transmissions.json'
const MANIFEST = 'manifest.json'

/** Why a file does not open: `key` is a message of the campaign map's catalogue (`play.local.*`). */
export class LocalRecordingError extends Error {
  constructor(
    readonly key: string,
    readonly params: Record<string, string | number> = {},
  ) {
    super(key)
  }
}

interface Chunk {
  start: number // epoch seconds
  data: Uint8Array // gzip
}

/** The text of a chunk's whole gzip members, as the backend reads them (`sitac_store.iter_chunk`): each member ends a
 * line; a member cut short by a crash of the recorder is skipped whole, and so is all that follows a damaged one.
 * fflate gives the bytes of a member as they come and says where the next one starts; the last one is whole when no
 * error came and the size its trailer gives is the size read. */
export function chunkText(data: Uint8Array): string {
  const pieces: Uint8Array[] = []
  let read = 0
  const starts: number[] = [0] // where each member's output starts
  const gunzip = new Gunzip((piece) => {
    if (piece.length) pieces.push(piece)
    read += piece.length
  })
  gunzip.onmember = () => starts.push(read)
  let whole = true
  try {
    gunzip.push(data, true)
  } catch {
    whole = false
  }
  const last = starts[starts.length - 1]
  if (whole && data.length >= 4) {
    const size = (data[data.length - 4] | (data[data.length - 3] << 8) | (data[data.length - 2] << 16) | (data[data.length - 1] << 24)) >>> 0
    whole = size === (read - last) >>> 0
  }
  const out = new Uint8Array(whole ? read : last)
  let at = 0
  for (const piece of pieces) {
    if (at >= out.length) break
    const part = piece.subarray(0, out.length - at)
    out.set(part, at)
    at += part.length
  }
  const ends = [...starts.slice(1).filter((b) => b <= out.length), ...(whole ? [read] : [])]
  let text = ''
  let from = 0
  for (const end of ends) {
    if (end <= from) continue
    const member = strFromU8(out.subarray(from, end))
    text += member.endsWith('\n') ? member : `${member}\n`
    from = end
  }
  return text
}

/** The whole lines of a chunk, in order; a line that is not JSON ends the reading, as in the backend. */
export function chunkLines(data: Uint8Array): ReplayLine[] {
  const out: ReplayLine[] = []
  for (const raw of chunkText(data).split('\n')) {
    if (!raw) continue
    let line: unknown
    try {
      line = JSON.parse(raw)
    } catch {
      break
    }
    if (line && typeof line === 'object' && typeof (line as ReplayLine).t === 'number') out.push(line as ReplayLine)
  }
  return out
}

/** The stretches of a recording between its gaps, the short ones not counted (`sitac_store.flight_segments`). */
export function flightSegments(first: number | null, last: number | null, gaps: [number, number][]): [number, number][] {
  if (first === null || last === null) return []
  const out: [number, number][] = [[first, last]]
  for (const [since, until] of [...gaps].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const tail = out[out.length - 1]
    if (until - since < GAP_SECONDS || !(tail[0] <= since && since < tail[1])) continue
    const end = tail[1]
    tail[1] = since
    if (until < end) out.push([until, end])
  }
  return out.filter(([a, b]) => b >= a)
}

function iso(t: number): string {
  return new Date(Math.round(t * 1000)).toISOString()
}

function stringOr(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

export class LocalRecording {
  readonly name: string
  readonly manifest: Record<string, unknown>
  private readonly chunks: Chunk[]
  private readonly radioFiles: Map<string, Uint8Array>
  private readonly transmissionsRaw: unknown
  private readonly urls: string[] = []
  private scanned: {
    first: number | null
    last: number | null
    gaps: [number, number][]
    marks: ReplayMark[]
    mission: ReplayMission | null
  } | null =
    null

  private constructor(
    name: string,
    manifest: Record<string, unknown>,
    chunks: Chunk[],
    radio: Map<string, Uint8Array>,
    transmissions: unknown,
  ) {
    this.name = name
    this.manifest = manifest
    this.chunks = chunks
    this.radioFiles = radio
    this.transmissionsRaw = transmissions
  }

  /** Read a file chosen on the PC; refused with a LocalRecordingError when it is not a recording this page reads. */
  static async open(file: Blob & { name?: string }): Promise<LocalRecording> {
    if (file.size > LOCAL_MAX_BYTES) throw new LocalRecordingError('play.local.tooLarge')
    const bytes = new Uint8Array(await file.arrayBuffer())
    return LocalRecording.read(bytes, file.name ?? '')
  }

  static read(bytes: Uint8Array, name = ''): LocalRecording {
    let files: Record<string, Uint8Array>
    try {
      // only a recording's entries are unpacked; the chunks and the radio are stored, so this is a copy at most
      files = unzipSync(bytes, {
        filter: (f) => f.name === MANIFEST || f.name === TRANSMISSIONS || CHUNK.test(f.name) || RADIO.test(f.name),
      })
    } catch {
      throw new LocalRecordingError('play.local.notAZip')
    }
    const raw = files[MANIFEST]
    if (!raw) throw new LocalRecordingError('play.local.notARecording')
    let manifest: unknown
    try {
      manifest = JSON.parse(strFromU8(raw))
    } catch {
      throw new LocalRecordingError('play.local.corrupted')
    }
    if (!manifest || typeof manifest !== 'object' || (manifest as { format?: unknown }).format !== FORMAT) {
      throw new LocalRecordingError('play.local.notARecording')
    }
    const version = (manifest as { version?: unknown }).version
    if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
      throw new LocalRecordingError('play.local.notARecording')
    }
    if (version > FORMAT_VERSION) {
      throw new LocalRecordingError('play.local.newerVersion', { version, supported: FORMAT_VERSION })
    }
    const chunks: Chunk[] = []
    const radio = new Map<string, Uint8Array>()
    for (const [entry, data] of Object.entries(files)) {
      const match = CHUNK.exec(entry)
      if (match) chunks.push({ start: Number(match[1]) / 1000, data })
      else if (RADIO.test(entry)) radio.set(entry, data)
    }
    if (!chunks.length) throw new LocalRecordingError('play.local.empty')
    chunks.sort((a, b) => a.start - b.start)
    let transmissions: unknown = []
    if (files[TRANSMISSIONS]) {
      try {
        transmissions = JSON.parse(strFromU8(files[TRANSMISSIONS]))
      } catch {
        transmissions = []
      }
    }
    return new LocalRecording(name, manifest as Record<string, unknown>, chunks, radio, transmissions)
  }

  /** The time axis, read once whole (`sitac_store.scan`): only the time and the type of a line are decoded, but for
   * the gaps, the marks and the missions. */
  private scan() {
    if (this.scanned) return this.scanned
    let first: number | null = null
    let last: number | null = null
    let mission: ReplayMission | null = null
    const gaps: [number, number][] = []
    const marks: { t: number; text: string; by: string | null }[] = []
    const head = /^\{"t":(-?[0-9.eE+-]+),"type":"(\w+)"/
    for (const chunk of this.chunks) {
      for (const raw of chunkText(chunk.data).split('\n')) {
        if (!raw) continue
        let t: number
        let type: string
        let line: ReplayLine | null = null
        const m = head.exec(raw)
        if (m) {
          t = Number(m[1])
          type = m[2]
        } else {
          try {
            line = JSON.parse(raw) as ReplayLine
          } catch {
            break
          }
          if (typeof line?.t !== 'number') continue
          t = line.t
          type = String(line.type)
        }
        if (!Number.isFinite(t)) continue
        first = first === null ? t : Math.min(first, t)
        last = last === null ? t : Math.max(last, t)
        if (type === 'gap' || type === 'mission' || type === 'mark') {
          try {
            line = line ?? (JSON.parse(raw) as ReplayLine)
          } catch {
            break
          }
          if (type === 'gap' && typeof line.since === 'number') gaps.push([line.since, t])
          else if (type === 'mission') mission = { name: line.name ?? null, theatre: line.theatre ?? null }
          else if (type === 'mark' && typeof line.text === 'string' && line.text)
            // a file from elsewhere: the text kept at the site's length, shown escaped by the page
            marks.push({ t, text: line.text.slice(0, MARK_TEXT_MAX), by: typeof line.by === 'string' ? line.by : null })
        }
      }
    }
    marks.sort((a, b) => a.t - b.t)
    this.scanned = { first, last, gaps, marks: marks.map((m) => ({ ...m, t: iso(m.t) })), mission }
    return this.scanned
  }

  /** What the player needs to open it, as `GET /sitac-replay/recordings/{id}` answers for one on the site. */
  info(): ReplayInfo {
    const found = this.scan()
    const m = this.manifest
    const server = (m.server ?? {}) as Record<string, unknown>
    const manifestMission = (m.mission ?? {}) as Record<string, unknown>
    const segments: ReplaySegment[] = flightSegments(found.first, found.last, found.gaps).map(([a, b]) => ({
      since: iso(a),
      until: iso(b),
    }))
    const views = (Array.isArray(m.views) ? m.views : REPLAY_VIEWS).filter((v): v is ReplayView =>
      (REPLAY_VIEWS as readonly unknown[]).includes(v),
    )
    const tracks = this.radioTracks()
    return {
      kind: 'recording',
      id: 0,
      server_name: stringOr(server.name) ?? this.name,
      key: stringOr(server.dcsbot_name) ? `server:${server.dcsbot_name}` : null,
      mission: found.mission?.name ?? stringOr(manifestMission.name),
      theatre: found.mission?.theatre ?? stringOr(manifestMission.theatre),
      status: 'saved',
      origin: stringOr(m.origin),
      by: stringOr(m.by),
      since: found.first !== null ? iso(found.first) : null,
      until: found.last !== null ? iso(found.last) : null,
      segments,
      views: views.length ? views : [...REPLAY_VIEWS],
      radio: tracks.length ? 'saved' : 'none',
      radio_note: null,
      can_save: false,
      marks: found.marks,
      window_s: WINDOW_S,
    }
  }

  /** A period for one view (`sitac_store.window`): the state at `since`, and the lines after it up to `until`, the
   * other views' frames and the players' UCIDs (`presence`) left out, as the backend serves it. */
  window(view: ReplayView, since: number, until: number): ReplayWindow {
    let objects: ReplayObjects = { zones: [], notes: [], cards: [] }
    let frame: Record<string, unknown> | null = null
    let frameAt: number | null = null
    let mission: ReplayMission | null = null
    const lines: ReplayLine[] = []
    let base = 0
    this.chunks.forEach((c, index) => {
      if (c.start <= since) base = index
    })
    reading: for (const chunk of this.chunks.slice(base)) {
      if (chunk.start > until) break
      for (const line of chunkLines(chunk.data)) {
        const t = line.t
        if (t > until) break reading
        if (t <= since) {
          if (line.type === 'objects' && line.data && typeof line.data === 'object') objects = line.data as unknown as ReplayObjects
          else if (line.type === 'change') objects = applyChange(objects, line)
          else if (line.type === 'frame' && line.data && typeof line.data === 'object' && line.view === view) {
            frame = line.full ? line.data : frame ? layFrame(frame, line) : null
            frameAt = t
          } else if (line.type === 'mission') mission = { name: line.name ?? null, theatre: line.theatre ?? null }
        } else if (line.type === 'presence') {
          continue
        } else if (line.type !== 'frame' || line.view === view) {
          lines.push(line)
        }
      }
    }
    return { since, until, objects, frame, frame_t: frame && frameAt, mission, lines }
  }

  /** The radio tracks named by the manifest and present in the file, each as a link to its bytes in the tab. */
  radioTracks(): ReplayRadioTrack[] {
    const out: ReplayRadioTrack[] = []
    const listed = Array.isArray(this.manifest.radio) ? this.manifest.radio : []
    for (const track of listed as Record<string, unknown>[]) {
      const file = track && typeof track.file === 'string' ? track.file : null
      const data = file ? this.radioFiles.get(file) : undefined
      if (!file || !data) continue
      out.push({ side: String(track.side), since: String(track.since), until: String(track.until), url: file })
    }
    return out
  }

  /** The radio, as `GET …/radio` answers: the tracks behind links of the tab (`blob:`), and who spoke when. */
  radio(): { tracks: ReplayRadioTrack[]; transmissions: ReplayTransmission[] } {
    const tracks = this.radioTracks().map((track) => {
      const url = URL.createObjectURL(new Blob([this.radioFiles.get(track.url) as BlobPart], { type: 'audio/ogg' }))
      this.urls.push(url)
      return { ...track, url }
    })
    const read = Array.isArray(this.transmissionsRaw) ? this.transmissionsRaw : []
    const transmissions: ReplayTransmission[] = []
    for (const t of read as Record<string, unknown>[]) {
      if (!t || typeof t.id !== 'number' || typeof t.started_at !== 'string' || typeof t.ended_at !== 'string') continue
      transmissions.push({
        id: t.id,
        started_at: t.started_at,
        ended_at: t.ended_at,
        coalition: typeof t.coalition === 'number' ? t.coalition : null,
        sender: stringOr(t.sender),
        unit: stringOr(t.unit),
        frequency_mhz: typeof t.frequency_mhz === 'number' ? t.frequency_mhz : null,
        modulation: stringOr(t.modulation),
        kind: stringOr(t.kind),
      })
    }
    return { tracks, transmissions }
  }

  /** The links of the tab to the radio are given back. */
  dispose(): void {
    for (const url of this.urls) URL.revokeObjectURL(url)
    this.urls.length = 0
  }
}

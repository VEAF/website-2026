import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gzipSync, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { chunkLines, chunkText, flightSegments, LocalRecording, LocalRecordingError } from './sitacLocal'
import type { ReplayView } from '@/types/sitacReplay'

// An export of the backend's demo recording (4 min, a pause, chunks of 1 min, a radio track), and what the backend
// itself reads of it: `__fixtures__/make_sitac_demo.py` writes both.
const ZIP = new Uint8Array(readFileSync(resolve(__dirname, '__fixtures__/sitac-demo.zip')))
const EXPECTED = JSON.parse(readFileSync(resolve(__dirname, '__fixtures__/sitac-demo.expected.json'), 'utf-8'))

function rezip(change: (files: Record<string, Uint8Array>) => void): Uint8Array {
  const files = unzipSync(ZIP)
  change(files)
  return zipSync(files)
}

function refused(read: () => unknown): LocalRecordingError {
  try {
    read()
  } catch (e) {
    expect(e).toBeInstanceOf(LocalRecordingError)
    return e as LocalRecordingError
  }
  throw new Error('not refused')
}

describe('LocalRecording reads an export as the backend does', () => {
  const recording = LocalRecording.read(ZIP, 'sitac-demo.zip')

  it('gives the same time axis', () => {
    const info = recording.info()
    expect(Date.parse(info.since!) / 1000).toBeCloseTo(EXPECTED.first, 3)
    expect(Date.parse(info.until!) / 1000).toBeCloseTo(EXPECTED.last, 3)
    expect(info.segments.map((s) => [Date.parse(s.since) / 1000, Date.parse(s.until) / 1000])).toEqual(
      EXPECTED.segments.map(([a, b]: number[]) => [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000]),
    )
    expect(info.mission).toBe(EXPECTED.mission.name)
    expect(info.theatre).toBe(EXPECTED.mission.theatre)
    expect(info.radio).toBe('saved')
    expect(info.key).toBe('server:VEAF Privé 1')
    expect(info.can_save).toBe(false)
  })

  it('gives the same marks', () => {
    const marks = recording.info().marks ?? []
    expect(marks.map((m) => [Date.parse(m.t) / 1000, m.text, m.by])).toEqual(
      EXPECTED.marks.map((m: { t: number; text: string; by: string }) => [m.t, m.text, m.by]),
    )
    expect(marks).toHaveLength(1)
  })

  it('gives the same windows, view by view, without the players’ UCIDs', () => {
    for (const w of EXPECTED.windows) {
      const read = recording.window(w.view as ReplayView, w.since, w.until)
      expect(read.objects).toEqual(w.objects)
      expect(read.frame).toEqual(w.frame)
      expect(read.mission).toEqual(w.mission)
      // the frame's own time: one of the recording's, the last one before the window
      expect(read.frame_t! <= w.since && read.frame_t! > w.since - 10).toBe(true)
      expect(read.lines).toEqual(w.lines)
      expect(read.lines.some((l) => l.type === 'presence')).toBe(false)
    }
  })

  it('gives the same radio, the tracks as links of the tab', () => {
    const radio = recording.radio()
    expect(radio.transmissions).toEqual(EXPECTED.transmissions)
    expect(radio.tracks).toHaveLength(1)
    expect(radio.tracks[0].side).toBe('blue')
    expect(radio.tracks[0].url.startsWith('blob:')).toBe(true)
    recording.dispose()
  })
})

describe('LocalRecording refuses', () => {
  it('a file that is not a zip', () => {
    expect(refused(() => LocalRecording.read(strToU8('hello'))).key).toBe('play.local.notAZip')
  })

  it('a zip that is not a recording', () => {
    expect(refused(() => LocalRecording.read(zipSync({ 'a.txt': strToU8('x') }))).key).toBe('play.local.notARecording')
  })

  it('a newer version, saying which', () => {
    const newer = rezip((files) => {
      const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']))
      files['manifest.json'] = strToU8(JSON.stringify({ ...manifest, version: 2 }))
    })
    const error = refused(() => LocalRecording.read(newer))
    expect(error.key).toBe('play.local.newerVersion')
    expect(error.params).toEqual({ version: 2, supported: 1 })
  })

  it('a recording without a single chunk', () => {
    const empty = rezip((files) => {
      for (const name of Object.keys(files)) if (name.startsWith('chunks/')) delete files[name]
    })
    expect(refused(() => LocalRecording.read(empty)).key).toBe('play.local.empty')
  })
})

describe('flightSegments', () => {
  it('cuts at the gaps longer than 30 s', () => {
    expect(flightSegments(0, 100, [[10, 20], [40, 80]])).toEqual([
      [0, 40],
      [80, 100],
    ])
  })
})

describe('chunkText reads the gzip members as the backend does', () => {
  // three flushes of the recorder, one gzip member each
  const members = ['{"t":1}\n{"t":2}\n', '{"t":3}\n{"t":4}\n', '{"t":5}\n{"t":6}\n'].map((m) => gzipSync(strToU8(m)))
  const join = (parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of parts) {
      out.set(p, at)
      at += p.length
    }
    return out
  }
  const times = (data: Uint8Array) => chunkLines(data).map((l) => l.t)

  it('reads every whole member', () => {
    expect(times(join(members))).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('skips the last member when its trailer is missing (a crash), though its data is all there', () => {
    const all = join(members)
    expect(times(all.subarray(0, all.length - 8))).toEqual([1, 2, 3, 4])
  })

  it('skips the last member cut in its middle', () => {
    const all = join(members)
    expect(times(all.subarray(0, all.length - 14))).toEqual([1, 2, 3, 4])
  })

  it('ends a line at the end of each member', () => {
    expect(chunkText(join([gzipSync(strToU8('{"t":1}')), gzipSync(strToU8('{"t":2}\n'))]))).toBe('{"t":1}\n{"t":2}\n')
  })
})

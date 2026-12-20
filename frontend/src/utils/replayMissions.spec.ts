import { describe, expect, it } from 'vitest'
import type { ReplayRecording } from '@/types/replays'
import type { ReplayItem } from '@/types/sitacReplay'
import { dayOf, groupByMission } from '@/utils/replayMissions'

// the site names a server « Public 1 », the bot (and so Tacview) « VEAF - Public 1 »
const SERVERS = [
  { name: 'Public 1', dcsbot_name: 'VEAF - Public 1' },
  { name: 'Privé', dcsbot_name: 'VEAF - Privé' },
]

function tacview(id: number, start: string, end: string | null, extra: Partial<ReplayRecording> = {}): ReplayRecording {
  // the bot's times: naive ISO in UTC
  return { id, server_name: 'VEAF - Public 1', title: 'Foothold', size: 1, duration: 3600, recorded_at: start, ended_at: end, aircraft: 2, ...extra }
}

function sitac(id: number, start: string, end: string | null, extra: Partial<ReplayItem> = {}): ReplayItem {
  return {
    id,
    server_name: 'Public 1',
    mission: 'Foothold',
    theatre: 'Syria',
    origin: 'buffer',
    status: end ? 'saved' : 'recording',
    started_at: start,
    ended_at: end,
    by: null,
    radio_status: 'saved',
    size_bytes: 1,
    keep: false,
    ...extra,
  }
}

const ids = (items: { id: number }[]) => items.map((i) => i.id)

describe('groupByMission', () => {
  it('puts a SITAC recording under the Tacview run of its server it overlaps, the server named as the site names it', () => {
    // GIVEN a run of 10:00 to 14:00 UTC and a recording of 11:00 to 12:00 on the same server
    const runs = groupByMission(
      [tacview(1, '2026-12-18T10:00:00', '2026-12-18T14:00:00')],
      [sitac(7, '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z')],
      SERVERS,
    )

    // THEN one run, the recording under it
    expect(runs).toHaveLength(1)
    expect(runs[0].tacview?.id).toBe(1)
    expect(runs[0].server).toBe('Public 1')
    expect(ids(runs[0].sitac)).toEqual([7])
  })

  it('does not match a recording of another server, nor one that only touches the run', () => {
    const runs = groupByMission(
      [tacview(1, '2026-12-18T10:00:00', '2026-12-18T14:00:00')],
      [
        sitac(7, '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z', { server_name: 'Privé' }),
        sitac(8, '2026-12-18T14:00:00Z', '2026-12-18T15:00:00Z'),
      ],
      SERVERS,
    )

    const run = runs.find((r) => r.tacview)!
    expect(run.sitac).toEqual([])
    expect(runs.filter((r) => !r.tacview).map((r) => r.server).sort()).toEqual(['Privé', 'Public 1'])
  })

  it('shows a recording that spans two runs under both', () => {
    const runs = groupByMission(
      [tacview(1, '2026-12-18T08:00:00', '2026-12-18T12:00:00'), tacview(2, '2026-12-18T12:05:00', '2026-12-18T16:00:00')],
      [sitac(7, '2026-12-18T11:00:00Z', '2026-12-18T13:00:00Z')],
      SERVERS,
    )

    expect(runs.map((r) => r.tacview?.id)).toEqual([2, 1])
    expect(ids(runs[0].sitac)).toEqual([7])
    expect(ids(runs[1].sitac)).toEqual([7])
  })

  it('puts the recordings with no Tacview file left under their server and day, one group each', () => {
    // GIVEN no Tacview file (gone after 14 days), two recordings of one day on Public 1 and one on Privé
    const runs = groupByMission(
      [],
      [
        sitac(9, '2026-11-20T15:00:00Z', '2026-11-20T16:00:00Z'),
        sitac(8, '2026-11-20T10:00:00Z', '2026-11-20T11:00:00Z'),
        sitac(10, '2026-11-20T12:00:00Z', '2026-11-20T13:00:00Z', { server_name: 'Privé' }),
      ],
      SERVERS,
    )

    // THEN two groups, the recordings of a group oldest first, spanning their recordings
    expect(runs).toHaveLength(2)
    const pub = runs.find((r) => r.server === 'Public 1')!
    expect(pub.tacview).toBeNull()
    expect(ids(pub.sitac)).toEqual([8, 9])
    expect(pub.start).toBe(Date.parse('2026-11-20T10:00:00Z'))
    expect(pub.end).toBe(Date.parse('2026-11-20T16:00:00Z'))
    expect(dayOf(pub.start!)).toBe(new Date('2026-11-20T10:00:00Z').toLocaleDateString('fr-FR'))
  })

  it('keeps a Tacview run with no SITAC recording', () => {
    const runs = groupByMission([tacview(1, '2026-12-18T10:00:00', '2026-12-18T14:00:00')], [], SERVERS)

    expect(runs).toHaveLength(1)
    expect(runs[0].sitac).toEqual([])
  })

  it('ends a run at start + flight time while the bot gives no end', () => {
    // GIVEN a run of 10:00 with 1 h of flight and no end: a recording at 11:30 is past it
    const runs = groupByMission(
      [tacview(1, '2026-12-18T10:00:00', null)],
      [sitac(7, '2026-12-18T10:30:00Z', '2026-12-18T10:45:00Z'), sitac(8, '2026-12-18T11:30:00Z', '2026-12-18T11:45:00Z')],
      SERVERS,
    )

    expect(ids(runs.find((r) => r.tacview)!.sitac)).toEqual([7])
  })

  it('runs a recording under way until now', () => {
    const now = Date.parse('2026-12-18T13:00:00Z')
    const runs = groupByMission(
      [tacview(1, '2026-12-18T12:30:00', '2026-12-18T13:00:00')],
      [sitac(7, '2026-12-18T11:00:00Z', null)],
      SERVERS,
      now,
    )

    expect(ids(runs[0].sitac)).toEqual([7])
  })

  it('matches by name a server the site does not know, and lists the newest first, an unknown start last', () => {
    const runs = groupByMission(
      [
        tacview(1, '2026-12-17T10:00:00', '2026-12-17T14:00:00', { server_name: 'Ailleurs' }),
        tacview(2, '2026-12-18T10:00:00', '2026-12-18T14:00:00'),
        tacview(3, '', null, { recorded_at: null }),
      ],
      [sitac(7, '2026-12-17T11:00:00Z', '2026-12-17T12:00:00Z', { server_name: 'Ailleurs' })],
      SERVERS,
    )

    expect(runs.map((r) => r.tacview?.id)).toEqual([2, 1, 3])
    expect(runs[1].server).toBe('Ailleurs')
    expect(ids(runs[1].sitac)).toEqual([7])
  })
})

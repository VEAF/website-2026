import type { ReplayRecording } from '@/types/replays'
import type { ReplayItem } from '@/types/sitacReplay'
import { botDate } from '@/utils/replays'

// The « Par mission » tab of the Replays page (VMCT FEAT-REPLAYS-ONE-PAGE 03): the Tacview files and the SITAC's
// recordings grouped by mission run. A Tacview file is one mission run of one server; a SITAC recording goes under each
// run of its server its time overlaps, so one that spans two runs shows under both. A SITAC recording with no Tacview
// file left (Tacview is kept as long as the bot's `delete_after` says, the SITAC 30 days) goes under its server and its day. The match is by server and time
// only. The two lists are what the visitor may see: a group holds nothing else, so none is empty.

/** A server as the site knows it: the SITAC names it `name`, Tacview (the bot) `dcsbot_name`. */
export interface ServerNames {
  name: string
  dcsbot_name: string | null
}

export interface MissionRun {
  key: string
  /** the server, by the site's name when it is known */
  server: string
  /** the run's Tacview file; null for the SITAC recordings of a day whose file is gone */
  tacview: ReplayRecording | null
  /** epoch ms; null when the bot gave no start */
  start: number | null
  end: number | null
  /** the SITAC recordings of the run, oldest first */
  sitac: ReplayItem[]
}

interface Span {
  start: number
  end: number
}

function tacviewSpan(r: ReplayRecording): Span | null {
  const start = botDate(r.recorded_at)?.getTime()
  if (start === undefined) return null
  // the end is the file's last write; while the bot does not give it, the flight time (pauses left out) is the
  // shortest the run can have lasted
  const end = botDate(r.ended_at)?.getTime()
  return { start, end: end !== undefined && end >= start ? end : start + r.duration * 1000 }
}

function sitacSpan(r: ReplayItem, now: number): Span | null {
  const start = Date.parse(r.started_at)
  if (Number.isNaN(start)) return null
  const end = r.ended_at ? Date.parse(r.ended_at) : now // a recording under way runs until now
  return { start, end: Number.isNaN(end) || end < start ? start : end }
}

/** The local day of a moment, as the key and the title of a group with no Tacview file. */
export function dayOf(ms: number): string {
  return new Date(ms).toLocaleDateString('fr-FR')
}

export function groupByMission(
  tacview: ReplayRecording[],
  sitac: ReplayItem[],
  servers: ServerNames[],
  now: number = Date.now(),
): MissionRun[] {
  const botName = new Map<string, string>()
  const siteName = new Map<string, string>()
  for (const s of servers) {
    if (!s.dcsbot_name) continue
    botName.set(s.name, s.dcsbot_name)
    siteName.set(s.dcsbot_name, s.name)
  }

  const runs: MissionRun[] = tacview.map((r) => {
    const span = tacviewSpan(r)
    const server = r.server_name ?? '—'
    return {
      key: `tacview:${r.id}`,
      server: siteName.get(server) ?? server,
      tacview: r,
      start: span?.start ?? null,
      end: span?.end ?? null,
      sitac: [],
    }
  })

  const days = new Map<string, MissionRun>()
  for (const item of sitac) {
    const span = sitacSpan(item, now)
    // a recording of a server the site does not know (an import from elsewhere) keeps its own name
    const server = botName.get(item.server_name) ?? item.server_name
    let matched = false
    if (span) {
      for (const run of runs) {
        if (run.start === null || run.end === null || run.tacview?.server_name !== server) continue
        if (span.start < run.end && span.end > run.start) {
          run.sitac.push(item)
          matched = true
        }
      }
    }
    if (matched) continue
    const start = span?.start ?? null
    const key = `day:${item.server_name}|${start === null ? '' : dayOf(start)}`
    const group = days.get(key)
    if (!group) {
      days.set(key, { key, server: item.server_name, tacview: null, start, end: span?.end ?? null, sitac: [item] })
      continue
    }
    group.sitac.push(item)
    if (span && (group.start === null || span.start < group.start)) group.start = span.start
    if (span && (group.end === null || span.end > group.end)) group.end = span.end
  }

  const all: MissionRun[] = [...runs, ...days.values()]
  for (const run of all) run.sitac.sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))
  // newest first; a run whose start is unknown goes last
  return all.sort((a, b) => {
    if (a.start === null || b.start === null) return (a.start === null ? 1 : 0) - (b.start === null ? 1 : 0)
    return b.start - a.start
  })
}

// What the SITAC's player plays (VMCT FEAT-SITAC-FLIGHT-RECORDING 03), shared by the player's screen
// (SitacReplayPlayer) and the timeshift of the live map (ticket 08, useTimeshift): the time axis of a recording or a
// buffer, its clock, the windows read around the clock, what the map shows at the clock, the SITAC's objects as they
// were, and the radio.
//
// Light (D16): the windows are WINDOW_MS long, the one after it read halfway through; never the whole recording. One
// window is read for the clock at a time, and a window shown always holds the clock (the latest seek wins: #340).
// A buffer's radio is listed for the whole time bar at once (ticket 11, drawn on it), then only what the buffer gained.
import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import axios from 'axios'
import { getBufferAudio, getBufferRadio, getRecordingRadio, getReplayInfo, getReplayWindow, type ReplaySource } from '@/api/sitacReplay'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignScope, type ScopeReplay } from '@/composables/useCampaignScope'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useReplayClock } from '@/composables/useReplayClock'
import { useReplayRadio } from '@/composables/useReplayRadio'
import { buildMapModel } from '@/utils/campaign'
import { mergeLive } from '@/utils/campaignLive'
import { spansOf } from '@/utils/bufferTimeline'
import { groupTransmissions } from '@/utils/radioTimeline'
import { placedFrame, ReplayMotion } from '@/utils/replayMotion'
import { controlObjects, framesAt, ReplayCursor, settle, windowFor, RADIO_MAX_SPEED } from '@/utils/sitacReplay'
import type { CampaignData, CampaignLive, CampaignSitac } from '@/types/campaign'
import type { CampaignZone, ContactCard, MapNote } from '@/types/campaignControl'
import type { ReplayInfo, ReplayRadioTrack, ReplayTransmission, ReplayView, ReplayWindow } from '@/types/sitacReplay'
import type { ReplayMoment } from '@/utils/sitacReplay'
import type { LocalRecording } from '@/utils/sitacLocal'

/** The length of a window: two minutes of one view are a few hundred kB of JSON, gzipped by the backend. */
export const WINDOW_MS = 120_000
/** A buffer's radio is read again from this far before the end of the last read: a transmission is listed by the
 * gateway once it is over, and the buffer is on disk a little late. */
export const RADIO_OVERLAP_S = 60
/** Past its end, the buffer's radio is asked this far: the transmission that runs on past it (the backend's slack). */
export const RADIO_TAIL_S = 30
/** The whole buffer's radio is listed again this often: the backend lets a transmission be heard for an hour after it
 * was listed (HEARD_SECONDS). */
export const RADIO_FULL_READ_MS = 30 * 60_000

export interface PlaybackOptions {
  kind: 'recording' | 'buffer' | 'file'
  /** the recording's id, or the server's for a buffer */
  id: () => number | null
  local?: LocalRecording | null
  view: Ref<ReplayView>
  /** windows, audio and objects only while true (the timeshift, live): the time axis and a buffer's list of
   * transmissions, drawn on the bar, are read all the same */
  active?: Ref<boolean>
  /** the key the SITAC's objects are shown under: the live map's own for the timeshift; the recording's server else */
  objectsKey?: () => string | null
  /** the profile shown carries the controller's tools: what it shows of the objects is shown, read-only */
  controllerView?: () => boolean
}

export function useReplayPlayback(options: PlaybackOptions) {
  const { t } = useCampaignMessages()
  const active = options.active ?? ref(true)
  const scope = useCampaignScope()
  const local = options.local ?? null
  const source = (): ReplaySource => ({ kind: options.kind === 'buffer' ? 'buffer' : 'recording', id: Number(options.id()) })

  // what the player reads, from the site or from the file opened in the tab
  async function readInfo(): Promise<ReplayInfo> {
    return local ? local.info() : getReplayInfo(source())
  }
  async function readWindow(v: ReplayView, since: number, until: number): Promise<ReplayWindow> {
    return local ? local.window(v, since, until) : getReplayWindow(source(), v, since, until)
  }
  async function readSavedRadio(id: number): Promise<{ tracks: ReplayRadioTrack[]; transmissions: ReplayTransmission[] }> {
    return local ? local.radio() : getRecordingRadio(id)
  }

  const info = shallowRef<ReplayInfo | null>(null)
  const error = ref<string | null>(null)
  const spans = computed(() => spansOf(info.value?.segments ?? []))
  const marks = computed(() =>
    (info.value?.marks ?? [])
      .map((m) => ({ ...m, time: Date.parse(m.t) }))
      .filter((m) => Number.isFinite(m.time)),
  )
  const clock = useReplayClock(spans)
  const view = options.view

  // --- the radio's side: a side's view hears its side; the game master chooses
  const radioSide = ref<'blue' | 'red'>(view.value === 'red' ? 'red' : 'blue')
  watch(view, (v) => {
    if (v !== 'game_master') radioSide.value = v
  })
  const side = computed<'blue' | 'red' | null>(() => (view.value === 'game_master' ? null : view.value))

  // --- the windows: the one shown, and the one after it, read ahead
  //
  // A window takes seconds to come back from a busy site: asking another one at each tick meanwhile, and showing each
  // as it lands, put on the map windows that no longer held the clock, out of order, and the units jumped back and
  // forth (2026-12-19, the buffer of Privé 2: 567 windows asked in 3 minutes by one visitor, answered in any order).
  const current = shallowRef<ReplayCursor | null>(null)
  let ahead: ReplayCursor | null = null
  // the window shown before the one ahead took over: the radar's trail reads the recorded past in it
  let behind: ReplayCursor | null = null
  // the windows read and shown so far: the radar builds its trail again when one lands (FEAT-SITAC-REPLAY-LIVE-TOOLS)
  let reads = 0
  // the reads on their way: their period (s) and the generation they were asked in
  let asking: { since: number; until: number; generation: number } | null = null
  let askingAhead: { since: number; until: number; generation: number } | null = null
  let generation = 0
  const loadingWindow = ref(false)

  const covers = (range: { since: number; until: number; generation: number } | null, s: number) =>
    !!range && range.generation === generation && s >= range.since && s <= range.until

  async function read(since: number, until: number, gen: number): Promise<ReplayCursor | null> {
    const w = await readWindow(view.value, since, until)
    if (gen !== generation) return null
    return new ReplayCursor(w)
  }

  /** Keep a window on the clock: the one ahead becomes the one shown, a jump elsewhere reads a new one once the read
   * on its way is back. */
  async function follow(time: number, again = false) {
    if (!active.value || !spans.value.length) return
    const s = time / 1000
    // `again`: read once more for the clock, the window shown kept on the map until the new one lands
    if (!again) {
      if (current.value?.holds(s)) {
        readAhead()
        return
      }
      if (ahead?.holds(s)) {
        behind = current.value
        current.value = ahead
        ahead = null
        readAhead()
        return
      }
      // the window ahead, or one already asked, will hold the clock: wait for it
      if (covers(askingAhead, s) || covers(asking, s)) return
    }
    // one read at a time: the clock is looked at again when it is back
    if (asking && asking.generation === generation) return
    // with the radar on, the window starts as far back as its trail: right at once after a seek (FEAT-SITAC-REPLAY-LIVE-TOOLS)
    const range = windowFor(spans.value, time, WINDOW_MS, scope.on.value ? scope.settings.value.trailSeconds * 1000 : 0)
    const gen = generation
    const mine = { ...range, generation: gen }
    asking = mine
    loadingWindow.value = true
    let landed = false
    try {
      const cursor = await read(range.since, range.until, gen)
      landed = true
      // the clock may have gone elsewhere meanwhile (a jump, the slider): a window that no longer holds it is dropped
      if (cursor && cursor.holds(clock.time.value / 1000)) {
        behind = null
        reads++
        current.value = cursor
        if (ahead && ahead.window.since < cursor.window.since) ahead = null
        error.value = null
      }
    } catch (e) {
      if (gen === generation) error.value = reason(e)
    } finally {
      if (asking === mine) asking = null
      if (gen === generation) {
        loadingWindow.value = false
        // read for where the clock is now; after an error, at its next move
        if (landed) void follow(clock.time.value)
      }
    }
  }

  function readAhead() {
    const w = current.value?.window
    if (!w || ahead || (askingAhead && askingAhead.generation === generation)) return
    if (clock.time.value / 1000 < w.since + (w.until - w.since) / 2) return
    const last = spans.value[spans.value.length - 1]
    if (!last || w.until * 1000 >= last.until) return
    const start = settle(spans.value, w.until * 1000)
    const range = windowFor(spans.value, start, WINDOW_MS)
    const gen = generation
    const mine = { ...range, generation: gen }
    askingAhead = mine
    read(range.since, range.until, gen)
      .then((cursor) => {
        if (cursor && gen === generation) ahead = cursor
      })
      .catch(() => {}) // read again when the clock gets there
      .finally(() => {
        if (askingAhead === mine) askingAhead = null
        // the clock may already be past the window shown (a fast speed, a slow site): the one ahead takes over, or,
        // when it could not be read, the clock's own window is asked
        if (gen === generation && !current.value?.holds(clock.time.value / 1000)) void follow(clock.time.value)
      })
  }

  /** Drop the windows and read again from the clock: another view, or the timeshift taken again. */
  function restart() {
    generation++
    current.value = null
    ahead = null
    behind = null
    asking = null
    askingAhead = null
    loadingWindow.value = false
    void follow(clock.time.value)
  }
  watch(view, restart)
  watch(active, restart)
  // the radar switched on: the window is read again from as far back as its trail
  watch(
    () => scope.on.value,
    (on) => {
      // (a read on its way, asked without the trail, is dropped when back)
      if (!on || !active.value || (!current.value && !asking)) return
      generation++
      ahead = null
      behind = null
      asking = null
      askingAhead = null
      void follow(clock.time.value, true)
    },
  )
  watch(clock.time, (time) => void follow(time))

  // what the map shows now; the same object while no line passes. A jump back before the window shown keeps the map
  // as it was until the window for it is read: the window's first moment would be a later one.
  let shown: ReplayMoment | null = null
  const moment = computed(() => {
    const cursor = current.value
    if (!cursor) return (shown = null)
    const s = clock.time.value / 1000
    if (s < cursor.window.since && shown) return shown
    return (shown = cursor.at(s))
  })
  const theatre = computed(() => moment.value?.mission?.theatre ?? info.value?.theatre ?? null)

  const data = computed<CampaignData | null>(() => {
    const i = info.value
    if (!i) return null
    return {
      key: i.key ?? `replay:${i.kind}:${i.id}`,
      server_name: i.server_name,
      campaign: (moment.value?.mission?.name ?? i.mission) || t(i.kind === 'buffer' ? 'play.buffer' : 'play.title', { server: i.server_name }),
      theatre: theatre.value,
      kind: 'server',
      view: view.value === 'game_master' ? 'full' : 'advanced',
      realtime: false,
      private: true,
      action_role: null,
      join: null,
      radio: false,
      updated_at: null,
      age_seconds: null,
      stale: false,
      server_status: null,
      sitac: { live_only: true },
    } as CampaignData
  })

  function sitacOf(read: Record<string, unknown> | null | undefined): CampaignSitac {
    const base: CampaignSitac = { theatre: theatre.value ?? undefined, player_side: side.value ?? 'blue', live_only: true, zones: [] } as CampaignSitac
    const frame = read as Partial<CampaignLive> | null | undefined
    if (!frame) return base
    // a recorded frame was fresh when it was written: its tables are the moment's
    const live = {
      ...frame,
      players: frame.players ?? [],
      units: frame.units ?? [],
      players_age_seconds: frame.players_age_seconds ?? 0,
      units_age_seconds: frame.units_age_seconds ?? 0,
    } as CampaignLive
    return mergeLive(base, live)
  }
  const sitac = computed<CampaignSitac | null>(() => (data.value ? sitacOf(moment.value?.frame) : null))
  const model = computed(() => buildMapModel(sitac.value))
  const started = computed(() => (typeof sitac.value?.started === 'number' ? sitac.value.started : null))

  // --- the radar (FEAT-SITAC-REPLAY-LIVE-TOOLS 01): its time is the clock, its trails the pictures of the windows read.
  // Nothing of it is sent anywhere: it draws what was recorded
  let motion: { of: (ReplayCursor | null)[]; read: ReplayMotion } | null = null
  /** The aircraft's moves over the windows read around the clock. */
  function motionRead(): ReplayMotion {
    const of = [behind, current.value, ahead]
    if (!motion || of.some((cursor, i) => cursor !== motion!.of[i]))
      motion = { of, read: new ReplayMotion(of.flatMap((c) => (c ? [c.window] : []))) }
    return motion.read
  }
  const scopeReplay: ScopeReplay = {
    now: () => clock.time.value,
    past(times) {
      const windows = [behind, current.value].flatMap((c) => (c ? [c.window] : []))
      const moves = motionRead()
      return framesAt(windows, times).map((frame, i) =>
        frame ? sitacOf(placedFrame(frame, moves.places(frame, times[i] / 1000))) : null,
      )
    },
    reads: () => reads,
    playing: () => clock.playing.value,
    places() {
      const frame = moment.value?.frame
      return frame ? motionRead().places(frame, clock.exact() / 1000) : null
    },
  }
  watch(
    active,
    (on) => {
      if (on) scope.replay.value = scopeReplay
      else if (scope.replay.value === scopeReplay) scope.replay.value = null
    },
    { immediate: true },
  )

  // --- the SITAC's objects as they were, through the map's own state (read-only: no tool, nothing written)
  const control = useCampaignControl()
  watch(
    () =>
      [moment.value?.objects, side.value, started.value, theatre.value, info.value?.key, active.value, options.controllerView?.()] as const,
    () => showObjects(options.objectsKey?.() ?? info.value?.key ?? null),
  )
  function showObjects(key: string | null) {
    const objects = moment.value?.objects
    if (!active.value || !objects) return
    const shownObjects = controlObjects(objects, side.value, started.value)
    control.showRecorded(
      {
        key: key ?? 'replay',
        started: started.value,
        controller: options.controllerView?.() ?? false,
        advanced: true,
        side: side.value,
        theatre: theatre.value,
      },
      {
        zones: shownObjects.zones as unknown as CampaignZone[],
        notes: shownObjects.notes as unknown as MapNote[],
        cards: shownObjects.cards as unknown as ContactCard[],
      },
    )
  }

  // --- the radio
  const radio = useReplayRadio({
    time: clock.time,
    playing: clock.playing,
    speed: clock.speed,
    loadAudio: options.kind === 'buffer' ? (id) => getBufferAudio(Number(options.id()), id) : undefined,
  })
  const COALITIONS = { blue: [2, 0], red: [1, 0] } as const
  let savedTracks: ReplayRadioTrack[] = []
  let savedTransmissions: ReplayTransmission[] = []
  const radioNote = ref<string | null>(null)
  const hasRadio = computed(() => ['saved', 'gateway'].includes(info.value?.radio ?? ''))

  function applySavedRadio() {
    radio.reset()
    radio.tracks.value = savedTracks
      .filter((k) => k.side === radioSide.value)
      .map((k) => ({ since: Date.parse(k.since), until: Date.parse(k.until), url: k.url }))
    const heard: readonly number[] = COALITIONS[radioSide.value]
    radio.addTransmissions(savedTransmissions.filter((x) => x.coalition !== null && heard.includes(x.coalition)))
  }

  // the buffer's radio, per side: the whole time bar the first time, then from a little before the end of the last
  // read, at each read of the time axis; the whole of it again every RADIO_FULL_READ_MS
  let radioFor: { server: number | null; side: 'blue' | 'red' } | null = null
  let radioUntil: number | null = null // s, the end of what was listed
  let radioFullAt = 0 // ms (Date.now) of the last read of the whole bar
  let radioReading = false
  let radioGeneration = 0
  let disposed = false
  function forgetBufferRadio() {
    radio.reset()
    radioGeneration++
    radioUntil = null
  }
  async function readBufferRadio() {
    if (options.kind !== 'buffer' || disposed) return
    const server = options.id()
    if (radioFor?.server !== server || radioFor.side !== radioSide.value) {
      // another server (the timeshift's map changed), or the other side: a read on its way is dropped when back
      forgetBufferRadio()
      radioFor = { server, side: radioSide.value }
    }
    const first = spans.value[0]
    const last = spans.value[spans.value.length - 1]
    if (radioReading || !first || !last) return
    const whole = radioUntil === null || Date.now() - radioFullAt >= RADIO_FULL_READ_MS
    const since = whole ? first.since / 1000 : Math.max(first.since / 1000, radioUntil! - RADIO_OVERLAP_S)
    const until = last.until / 1000 + RADIO_TAIL_S
    if (until <= since) return
    const gen = radioGeneration
    radioReading = true
    try {
      const answer = await getBufferRadio(Number(server), since, until, radioFor.side)
      if (gen !== radioGeneration) return
      radio.addTransmissions(answer.transmissions)
      radioNote.value = answer.note
      // a note says the gateway could not answer: everything is asked again at the next read
      if (!answer.note) {
        radioUntil = last.until / 1000
        if (whole) radioFullAt = Date.now()
      }
    } catch {
      // asked again at the next read of the time axis
    } finally {
      radioReading = false
      // the side or the server changed meanwhile: read for the new one
      if (gen !== radioGeneration) void readBufferRadio()
    }
  }

  watch(radioSide, () => {
    if (options.kind !== 'buffer') applySavedRadio()
    else if (info.value?.radio === 'gateway') void readBufferRadio()
  })
  // ticket 11: the radio traffic drawn on the time bar
  const radioGroups = computed(() => groupTransmissions(radio.transmissions.value))
  const radioFast = computed(() => clock.playing.value && clock.speed.value > RADIO_MAX_SPEED)
  const speakers = computed(() => radio.speakers.value)

  function nextStretch() {
    const following = spans.value.find((s) => clock.time.value < s.since)
    if (following) clock.seek(following.since)
  }

  function reason(e: unknown): string {
    if (!axios.isAxiosError(e) && e instanceof Error && local) return t('play.local.corrupted')
    const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
    const key = typeof detail === 'object' && detail ? detail.reason : null
    if (typeof key === 'string') return t(key, {}, t('play.error'))
    return typeof detail === 'string' ? detail : t('play.error')
  }

  /** Read the time axis; the first time, the clock goes to `seekTo(info)` when it gives a moment, and a saved
   * recording's radio is read. */
  async function loadInfo(first: boolean, seekTo?: (read: ReplayInfo) => number | null) {
    try {
      const read = await readInfo()
      info.value = read
      error.value = null
      if (options.kind === 'buffer' && read.radio === 'gateway') void readBufferRadio()
      if (first) {
        const to = seekTo?.(read)
        if (to !== null && to !== undefined) clock.seek(to)
        void follow(clock.time.value)
        if (read.kind === 'recording' && read.radio === 'saved') {
          const answer = await readSavedRadio(read.id)
          savedTracks = answer.tracks
          savedTransmissions = answer.transmissions
          applySavedRadio()
        }
      }
    } catch (e) {
      if (first) error.value = reason(e)
    }
  }

  onBeforeUnmount(() => {
    if (scope.replay.value === scopeReplay) scope.replay.value = null
    generation++
    radioGeneration++
    disposed = true
    radio.reset()
  })

  return {
    info,
    error,
    spans,
    marks,
    clock,
    side,
    radioSide,
    current,
    moment,
    theatre,
    data,
    sitac,
    model,
    started,
    loadingWindow,
    radio,
    radioNote,
    hasRadio,
    radioFast,
    radioGroups,
    speakers,
    loadInfo,
    restart,
    nextStretch,
    reason,
  }
}

export type ReplayPlayback = ReturnType<typeof useReplayPlayback>

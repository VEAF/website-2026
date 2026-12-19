<script setup lang="ts">
// The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03), shown by SitacReplayView: a saved recording, or the buffer
// of a server, replayed on the campaign map as it was seen. The map draws the recorded frame of the moment through the
// same path as the live one (`mergeLive`), and the SITAC's objects (zones, tasks, cards) as they were then. Every view
// (D9): blue, red, the game master's. The radio plays along: the recording's own copy, or the buffer's straight from
// the SRS gateway (D14a).
//
// Light (D16): the player reads windows of WINDOW_MS, the one after it read halfway through; never the whole recording.
// From the buffer, ROLE_SITAC_RECORDER marks a start and an end while watching and saves that selection (D4).
//
// A file opened from the PC (ticket 04, D19) plays here too: `local` reads it in the tab (`utils/sitacLocal.ts`) and
// answers what the backend answers for a recording; nothing of it goes to the site.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import axios from 'axios'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import ReplayTimeBar from '@/components/campaign/ReplayTimeBar.vue'
import { getBufferAudio, getBufferRadio, getRecordingRadio, getReplayInfo, getReplayWindow, type ReplaySource } from '@/api/sitacReplay'
import { saveRecordingBuffer } from '@/api/sitacRecording'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useReplayClock } from '@/composables/useReplayClock'
import { useReplayRadio } from '@/composables/useReplayRadio'
import { useToast } from '@/composables/useToast'
import { buildMapModel } from '@/utils/campaign'
import { mergeLive } from '@/utils/campaignLive'
import { lengthLabel, offsetOf, spansOf } from '@/utils/bufferTimeline'
import { clockLabel, controlObjects, ReplayCursor, settle, windowFor, RADIO_MAX_SPEED } from '@/utils/sitacReplay'
import type { CampaignData, CampaignLive, CampaignSitac } from '@/types/campaign'
import type { CampaignZone, ContactCard, MapNote } from '@/types/campaignControl'
import type { ReplayInfo, ReplayRadioTrack, ReplayTransmission, ReplayView, ReplayWindow } from '@/types/sitacReplay'
import type { ReplayMoment } from '@/utils/sitacReplay'
import type { LocalRecording } from '@/utils/sitacLocal'

const props = defineProps<{ kind: 'recording' | 'buffer' | 'file'; id?: string | number; local?: LocalRecording | null }>()

/** The length of a window: two minutes of one view are a few hundred kB of JSON, gzipped by the backend. */
const WINDOW_MS = 120_000
/** The buffer goes on: what it holds is read again this often. */
const BUFFER_REFRESH_MS = 30_000

const { t, locale } = useCampaignMessages()
const toast = useToast()
const source = computed<ReplaySource>(() => ({ kind: props.kind === 'buffer' ? 'buffer' : 'recording', id: Number(props.id) }))

// what the player reads, from the site or from the file opened in the tab
async function readInfo(): Promise<ReplayInfo> {
  return props.local ? props.local.info() : getReplayInfo(source.value)
}
async function readWindow(v: ReplayView, since: number, until: number): Promise<ReplayWindow> {
  return props.local ? props.local.window(v, since, until) : getReplayWindow(source.value, v, since, until)
}
async function readSavedRadio(id: number): Promise<{ tracks: ReplayRadioTrack[]; transmissions: ReplayTransmission[] }> {
  return props.local ? props.local.radio() : getRecordingRadio(id)
}

const info = shallowRef<ReplayInfo | null>(null)
const error = ref<string | null>(null)
const spans = computed(() => spansOf(info.value?.segments ?? []))
const clock = useReplayClock(spans)

// --- the view (D9) and the radio's side: a side's view hears its side; the game master chooses
const view = ref<ReplayView>('game_master')
const radioSide = ref<'blue' | 'red'>('blue')
watch(view, (v) => {
  if (v !== 'game_master') radioSide.value = v
})
const side = computed<'blue' | 'red' | null>(() => (view.value === 'game_master' ? null : view.value))

// --- the windows: the one shown, and the one after it, read ahead
//
// One window is read for the clock at a time, and a window shown always holds the clock. A window takes seconds to
// come back from a busy site: asking another one at each tick meanwhile, and showing each as it lands, put on the
// map windows that no longer held the clock, out of order, and the units jumped back and forth (2026-12-19, the
// buffer of Privé 2: 567 windows asked in 3 minutes by one visitor, answered in any order).
const current = shallowRef<ReplayCursor | null>(null)
let ahead: ReplayCursor | null = null
// the reads on their way: their period (s) and the view they were asked for
let asking: { since: number; until: number; generation: number } | null = null
let askingAhead: { since: number; until: number; generation: number } | null = null
let generation = 0
const loadingWindow = ref(false)

const covers = (range: { since: number; until: number; generation: number } | null, s: number) =>
  !!range && range.generation === generation && s >= range.since && s <= range.until

async function read(since: number, until: number, gen: number): Promise<ReplayCursor | null> {
  const w = await readWindow(view.value, since, until)
  if (gen !== generation) return null
  if (props.kind === 'buffer') void readBufferRadio(w.since, w.until)
  return new ReplayCursor(w)
}

/** Keep a window on the clock: the one ahead becomes the one shown, a jump elsewhere reads a new one once the read
 * on its way is back. */
async function follow(time: number) {
  const s = time / 1000
  if (current.value?.holds(s)) {
    readAhead()
    return
  }
  if (ahead?.holds(s)) {
    current.value = ahead
    ahead = null
    readAhead()
    return
  }
  // the window ahead, or one already asked, will hold the clock: wait for it
  if (covers(askingAhead, s) || covers(asking, s)) return
  // one read at a time: the clock is looked at again when it is back
  if (asking && asking.generation === generation) return
  const range = windowFor(spans.value, time, WINDOW_MS)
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

function restart() {
  generation++
  current.value = null
  ahead = null
  asking = null
  askingAhead = null
  void follow(clock.time.value)
}
watch(view, restart)
watch(clock.time, (time) => void follow(time))

// what the map shows now; the same object while no line passes. A jump back before the window shown keeps the map as
// it was until the window for it is read: the window's first moment would be a later one.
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

const sitac = computed<CampaignSitac | null>(() => {
  if (!data.value) return null
  const base: CampaignSitac = { theatre: theatre.value ?? undefined, player_side: side.value ?? 'blue', live_only: true, zones: [] } as CampaignSitac
  const frame = moment.value?.frame as Partial<CampaignLive> | null | undefined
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
})
const model = computed(() => buildMapModel(sitac.value))
const started = computed(() => (typeof sitac.value?.started === 'number' ? sitac.value.started : null))

// --- the SITAC's objects as they were, through the map's own state (read-only: no tool, nothing written)
const control = useCampaignControl()
watch(
  () => [moment.value?.objects, side.value, started.value, theatre.value, info.value?.key] as const,
  ([objects, workedSide, runStarted, notesTheatre, key]) => {
    if (!objects) return
    const shown = controlObjects(objects, workedSide, runStarted)
    control.showRecorded(
      { key: key ?? 'replay', started: runStarted, controller: false, advanced: true, side: workedSide, theatre: notesTheatre },
      {
        zones: shown.zones as unknown as CampaignZone[],
        notes: shown.notes as unknown as MapNote[],
        cards: shown.cards as unknown as ContactCard[],
      },
    )
  },
)

// --- the radio
const radio = useReplayRadio({
  time: clock.time,
  playing: clock.playing,
  speed: clock.speed,
  loadAudio:
    props.kind === 'buffer' ? (id) => getBufferAudio(Number(props.id), id).then((blob) => URL.createObjectURL(blob)) : undefined,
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

// the buffer's radio, read with each window, per side
const radioRead = new Set<string>()
async function readBufferRadio(since: number, until: number) {
  const askedSide = radioSide.value
  const key = `${askedSide}:${since}`
  if (radioRead.has(key)) return
  radioRead.add(key)
  try {
    const answer = await getBufferRadio(Number(props.id), since, until, askedSide)
    if (askedSide !== radioSide.value) return
    radio.addTransmissions(answer.transmissions)
    radioNote.value = answer.note
  } catch {
    radioRead.delete(key) // asked again with the next window
  }
}

watch(radioSide, () => {
  if (props.kind !== 'buffer') applySavedRadio()
  else {
    radio.reset()
    radioRead.clear()
    for (const w of [current.value?.window, ahead?.window]) if (w) void readBufferRadio(w.since, w.until)
  }
})
const radioFast = computed(() => clock.playing.value && clock.speed.value > RADIO_MAX_SPEED)

// --- the selection of the buffer (D4)
const marks = ref<{ since: number | null; until: number | null }>({ since: null, until: null })
const savedId = ref<number | null>(null)
const saving = ref(false)
function markStart() {
  marks.value = { since: clock.time.value, until: marks.value.until !== null && marks.value.until > clock.time.value ? marks.value.until : null }
}
function markEnd() {
  marks.value = { since: marks.value.since !== null && marks.value.since < clock.time.value ? marks.value.since : null, until: clock.time.value }
}
const selection = computed(() => {
  const { since, until } = marks.value
  if (since === null || until === null || until <= since) return null
  return { since, until, flight: offsetOf(spans.value, until) - offsetOf(spans.value, since) }
})
async function saveSelection() {
  const i = info.value
  if (!i?.key || !selection.value || saving.value) return
  saving.value = true
  try {
    savedId.value = await saveRecordingBuffer(i.key, {
      since: new Date(selection.value.since).toISOString(),
      until: new Date(selection.value.until).toISOString(),
    })
    toast.success(t('play.saved'))
    marks.value = { since: null, until: null }
  } catch (e) {
    toast.warning(reason(e))
  } finally {
    saving.value = false
  }
}

function nextStretch() {
  const following = spans.value.find((s) => clock.time.value < s.since)
  if (following) clock.seek(following.since)
}

function reason(e: unknown): string {
  if (!axios.isAxiosError(e) && e instanceof Error && props.local) return t('play.local.corrupted')
  const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
  const key = typeof detail === 'object' && detail ? detail.reason : null
  if (typeof key === 'string') return t(key, {}, t('play.error'))
  return typeof detail === 'string' ? detail : t('play.error')
}

// --- loading
async function loadInfo(first: boolean) {
  try {
    const read = await readInfo()
    info.value = read
    error.value = null
    if (first) {
      // a buffer opens on its last ten minutes, a recording at its start
      const list = spansOf(read.segments)
      const end = list[list.length - 1]?.until
      clock.seek(read.kind === 'buffer' && end ? Math.max(list[0].since, end - 600_000) : (list[0]?.since ?? 0))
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

let refresh: ReturnType<typeof setInterval> | null = null
function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (event.code !== 'Space' || target?.closest('input, select, textarea, button, [contenteditable]')) return
  event.preventDefault()
  clock.toggle()
}
onMounted(() => {
  void loadInfo(true)
  if (props.kind === 'buffer') refresh = setInterval(() => void loadInfo(false), BUFFER_REFRESH_MS)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  if (refresh) clearInterval(refresh)
  window.removeEventListener('keydown', onKey)
  control.bind(null)
})

const timeLabel = (time: number) => clockLabel(time, locale.value)
// a recording without a single stretch of flight is said plainly
const empty = computed(() => !!info.value && spans.value.length === 0)
const speakers = computed(() => radio.speakers.value)
</script>

<template>
  <div class="h-full" data-testid="replay-page">
    <CampaignWorkspace
      v-if="data && sitac && !empty"
      :key="theatre ?? 'none'"
      :data="data"
      :sitac="sitac"
      :model="model"
      :fetched-at="0"
      :next-refresh-at="0"
      wide
      replay
      :replay-speakers="speakers"
      :own-side-only="view !== 'game_master'"
      :profile="view === 'game_master' ? 'full' : 'advanced'"
      :side="side"
    >
      <template #profile>
        <select
          v-model="view"
          class="bar-select ml-1"
          :aria-label="t('play.view')"
          :title="t('play.view')"
          autocomplete="off"
          data-1p-ignore
          data-testid="replay-view"
        >
          <option v-for="v in info?.views ?? []" :key="v" :value="v" class="text-gray-900">{{ t(`play.view.${v}`) }}</option>
        </select>
        <template v-if="hasRadio">
          <select
            v-model="radioSide"
            class="bar-select ml-1"
            :aria-label="t('play.radio')"
            :title="t('play.radio')"
            autocomplete="off"
            data-1p-ignore
            data-testid="replay-radio-side"
          >
            <option v-for="s in ['blue', 'red']" :key="s" :value="s" class="text-gray-900">{{ t(`play.radio.${s}`) }}</option>
          </select>
          <button
            class="tool-button ml-1"
            :title="t(radio.muted.value ? 'play.radio.unmute' : 'play.radio.mute')"
            :aria-label="t(radio.muted.value ? 'play.radio.unmute' : 'play.radio.mute')"
            :aria-pressed="radio.muted.value"
            data-testid="replay-mute"
            @click="radio.muted.value = !radio.muted.value"
          >
            <i :class="['fa-solid', radio.muted.value ? 'fa-volume-xmark' : 'fa-volume-high']"></i>
          </button>
        </template>
        <span v-else class="ml-1 text-xs text-white/70" :title="info?.radio_note ?? ''" data-testid="replay-no-radio">
          <i class="fa-solid fa-volume-xmark mr-1"></i>{{ t('play.radio.none') }}
        </span>
      </template>
      <template #banners>
        <div v-if="error" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm" data-testid="replay-error">{{ error }}</div>
        <div v-else-if="loadingWindow && !moment" class="rounded-sm bg-white/90 px-3 py-1 text-gray-700 shadow-sm">{{ t('play.loading') }}</div>
        <div v-if="radioFast && hasRadio" class="rounded-sm bg-gray-900/75 px-3 py-1 text-xs text-white shadow-sm" data-testid="replay-radio-fast">
          <i class="fa-solid fa-volume-xmark mr-1"></i>{{ t('play.radio.fast') }}
        </div>
        <div v-else-if="radioNote" class="rounded-sm bg-amber-50 px-3 py-1 text-xs text-amber-800 shadow-sm">{{ radioNote }}</div>
      </template>
      <template #timebar>
        <ReplayTimeBar
          :spans="spans"
          :time="clock.time.value"
          :offset="clock.offset.value"
          :total="clock.total.value"
          :playing="clock.playing.value"
          :speed="clock.speed.value"
          :marks="info?.can_save ? marks : null"
          @toggle="clock.toggle"
          @seek="clock.seek"
          @seek-offset="clock.seekOffset"
          @jump="clock.jump"
          @speed="clock.setSpeed"
          @next="nextStretch"
        >
          <div v-if="info?.can_save" class="flex flex-wrap items-center gap-1 text-xs" data-testid="replay-selection-tools">
            <button class="btn-secondary px-2 py-1 text-xs" data-testid="replay-mark-start" @click="markStart">
              <i class="fa-solid fa-flag mr-1"></i>{{ t('play.markStart') }}
            </button>
            <button class="btn-secondary px-2 py-1 text-xs" data-testid="replay-mark-end" @click="markEnd">
              <i class="fa-solid fa-flag-checkered mr-1"></i>{{ t('play.markEnd') }}
            </button>
            <template v-if="selection">
              <span class="text-gray-600" data-testid="replay-selection-text">{{
                t('play.selection', { since: timeLabel(selection.since), until: timeLabel(selection.until), flight: lengthLabel(selection.flight) })
              }}</span>
              <button class="btn-primary px-2 py-1 text-xs" :disabled="saving" data-testid="replay-save" @click="saveSelection">
                <i class="fa-solid fa-floppy-disk mr-1"></i>{{ t('play.save') }}
              </button>
              <button class="text-gray-500 hover:text-gray-800" :title="t('play.clearMarks')" @click="marks = { since: null, until: null }">
                <i class="fa-solid fa-xmark"></i>
              </button>
            </template>
            <RouterLink
              v-if="savedId !== null"
              :to="{ name: 'sitac-replay', params: { id: savedId } }"
              class="text-veaf-700 underline"
              data-testid="replay-saved-link"
            >{{ t('play.open') }}</RouterLink>
          </div>
        </ReplayTimeBar>
      </template>
    </CampaignWorkspace>
    <div v-else class="flex h-full items-center justify-center">
      <div v-if="error" class="card bg-red-50 text-red-700" data-testid="replay-load-error">
        {{ error }}
        <RouterLink :to="{ name: 'sitac-recordings' }" class="ml-2 text-sm text-veaf-600 hover:underline">{{ t('back') }}</RouterLink>
      </div>
      <div v-else-if="empty" class="card text-gray-600" data-testid="replay-empty">
        {{ t('play.empty') }}
        <RouterLink :to="{ name: 'sitac-recordings' }" class="ml-2 text-sm text-veaf-600 hover:underline">{{ t('back') }}</RouterLink>
      </div>
      <span v-else class="text-gray-500">{{ t('play.loading') }}</span>
    </div>
  </div>
</template>

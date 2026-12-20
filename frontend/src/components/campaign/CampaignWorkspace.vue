<script setup lang="ts">
// The campaign workspace: a top bar (campaign, resources, tools, freshness, language, profile), the map below it,
// and a rail of side panels on the right, one open at a time over the map. Two sizes, one interface: at the width
// of a site page (`wide` false), or the whole page under the site header (`wide`, route `campaign-fullscreen`); a
// button of the bar switches between them in the same tab.
// The tools (ruler, markpoints, settings) and their settings live here; the map only draws them.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { SITAC_RECORDINGS_LIST } from '@/router/links'
import ActionMenu from './ActionMenu.vue'
import CampaignMap from './CampaignMap.vue'
import FreshnessWidget from './FreshnessWidget.vue'
import LanguageSelect from './LanguageSelect.vue'
import MapSettings from './MapSettings.vue'
import ScopePanel from './ScopePanel.vue'
import RadioTool from './RadioTool.vue'
import RulerReadout from './RulerReadout.vue'
import PilotsPanel from './panels/PilotsPanel.vue'
import ObjectivesPanel from './panels/ObjectivesPanel.vue'
import MissionsPanel from './panels/MissionsPanel.vue'
import CampaignShopPanel from './panels/CampaignShopPanel.vue'
import EjectedPanel from './panels/EjectedPanel.vue'
import SupplyPanel from './panels/SupplyPanel.vue'
import NotesPanel from './panels/NotesPanel.vue'
import MarkpointsPanel from './panels/MarkpointsPanel.vue'
import TablesPanel from './panels/TablesPanel.vue'
import WeatherPanel from './panels/WeatherPanel.vue'
import { getCampaignPoint, runCampaignAction, type CampaignAction } from '@/api/campaign'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useConfirm, type ConfirmButton } from '@/composables/useConfirm'
import { useSharedLiveRadio } from '@/composables/useSharedLiveRadio'
import { useToast } from '@/composables/useToast'
import { applyRadioTarget, type MapRadioTarget } from '@/utils/radioShortcut'
import { missionsOnMap, sideColor, type MapMission, type MapModel, type Profile } from '@/utils/campaign'
import { PANEL_ICONS, panelsFor, type PanelId } from '@/utils/campaignPanels'
import {
  readMarkpoints,
  readPrefs,
  toolSettings,
  writeMarkpoints,
  writePrefs,
  type Markpoint,
  type ToolSettings,
} from '@/utils/campaignPrefs'
import { formatCoordinates } from '@/utils/mapTools'
import {
  actionErrorNotice,
  actionNotice,
  actionRole,
  awaitsNextSave,
  closeTaskText,
  markerCommands,
  profileRole,
  refusalReason,
  type MarkerCommand,
  type TaskEnd,
  type TaskFate,
} from '@/utils/campaignActions'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { bullseyeReadout, magneticVariation, ownBullseye } from '@/utils/campaignScope'
import type { CampaignData, CampaignSitac, LatLon } from '@/types/campaign'
import { useCampaignControl } from '@/composables/useCampaignControl'
import type { NoteKind, Side } from '@/types/campaignControl'
import type { Speaker } from '@/utils/campaignSpeaking'

const props = defineProps<{
  data: CampaignData
  sitac: CampaignSitac
  model: MapModel
  fetchedAt: number // when `data` arrived (ms), to age it between two refreshes
  nextRefreshAt: number // when the next automatic refresh runs (ms)
  refreshing?: boolean
  wide?: boolean // the whole page under the site header, instead of the width of a page
  // the airfields and airspaces of the players' side only: the profile shown is below the game master's (FEAT-SITAC-ATC-OWN-SIDE)
  ownSideOnly?: boolean
  // the profile shown: the commands of the map's menu and the set of layers follow it; none: the user's role alone
  profile?: Profile
  // the side the user works for on a server's live map: his commands run for it; null on a campaign
  side?: Side | null
  // the SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): a recording replayed, no refresh, no live radio; the
  // pilots who speak at the moment shown, from the recorded radio
  replay?: boolean
  replaySpeakers?: Speaker[]
  // the live map shifted into its buffer (ticket 08): a moment of the past, no refresh to show
  timeshift?: boolean
}>()
const emit = defineEmits<{ refresh: [] }>()
const { t } = useCampaignMessages()
// the mission's clock since the save, for the countdown of the zone timers: it ran only while the server runs the mission
const clock = computed(() => ({
  ageSeconds: props.data.age_seconds,
  fetchedAt: props.fetchedAt,
  running: props.data.server_status === 'Running',
}))
// the live radio tool: for the users who may listen on the campaign's server (the backend's `radio`: the server's rule
// or a hand-set role). What they may send is the live ticket's `transmit`: the talk buttons follow it
const toast = useToast()

// --- the radio shortcuts of the map: the "Radio" button of an airfield, an aircraft or a support aircraft's panel,
// offered while the live radio listens to the campaign's server
const live = props.data.radio ? useSharedLiveRadio() : null
const radioReady = computed(
  () => !!live && live.state.value === 'live' && !!props.data.server_name && live.server.value === props.data.server_name,
)
// who talks on the radios, for the map to light their pilot (#270) in the radio's colour (FEAT-SITAC-CARD-CONTENT 03),
// radio 1 first: only what this radio hears on the campaign's server; the live radio drops a speaker SPEAKING_MS after
// the last frame
const speakers = computed<Speaker[]>(() =>
  props.replaySpeakers
    ? props.replaySpeakers
    : live && radioReady.value
    ? live.radios.flatMap((r, i) =>
        r.speaking ? [{ name: r.speaking, guard: r.speakingGuard, colour: live.radioColours.value[i] }] : [],
      )
    : [],
)
function onRadioTarget(target: MapRadioTarget) {
  if (!live) return
  const result = applyRadioTarget(live, target)
  if (result.ok) toast.success(result.message)
  else toast.warning(result.message)
}

// --- panels
const scope = useCampaignScope()
const panels = computed(() => panelsFor(props.data.view, props.sitac, scope.on.value))
// the panels holding a wide table get more room
const WIDE_PANELS: PanelId[] = ['pilots', 'tables']
const open = ref<PanelId | null>(null)
// the task clicked on the map, shown in the missions panel it opened
const highlightedMission = ref<number | null>(null)
function toggle(panel: PanelId) {
  highlightedMission.value = null
  open.value = open.value === panel ? null : panel
}
// a panel the view no longer offers (the profile went down to Public) closes
const shown = computed(() => (open.value && panels.value.includes(open.value) ? open.value : null))

const map = ref<InstanceType<typeof CampaignMap> | null>(null)
// the map's column, left of the rail: the radio tool's panel stays inside it
const mapArea = ref<HTMLElement | null>(null)
function focus(pos: LatLon) {
  map.value?.focus(pos)
}

const cursor = ref<LatLon | null>(null)
// with the radar on, the cursor read from the players' side bullseye: « B 037/42 NM »
const bullseyeText = computed(() =>
  scope.on.value
    ? bullseyeReadout(
        ownBullseye(props.sitac),
        cursor.value,
        settings.value.unit,
        magneticVariation(props.sitac),
        scope.settings.value.magnetic,
      )
    : null,
)

// --- tools: one at a time; the settings are kept in the browser
const tool = ref<'ruler' | 'markpoint' | null>(null)
const settingsOpen = ref(false)
const settings = ref<ToolSettings>(toolSettings(readPrefs()))
function changeSettings(patch: Partial<ToolSettings>) {
  settings.value = { ...settings.value, ...patch }
  writePrefs(patch)
}
function pickTool(name: 'ruler' | 'markpoint') {
  tool.value = tool.value === name ? null : name
  // the ruler taken again starts a new measure
  if (tool.value === 'ruler') rulerPoints.value = []
  settingsOpen.value = false
}

const rulerPoints = ref<LatLon[]>([])
function closeRuler() {
  rulerPoints.value = []
  tool.value = null
}
const markpoints = ref<Markpoint[]>(readMarkpoints(props.data.key))
const highlighted = ref<number | null>(null)
function setMarkpoints(list: Markpoint[]) {
  // the highlight is a place in the list: a removal shifts the places after it
  if (list.length < markpoints.value.length) highlighted.value = null
  markpoints.value = list
  writeMarkpoints(props.data.key, list)
}

// DCS's own answer for a point (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION): its terrain elevation, MGRS and lat/lon, asked
// to the campaign's server through the bot, for whoever acts on the campaign (the backend checks the role again)
const asksDcs = computed(() => actionRole(props.data.action_role) !== null)

/** Ask DCS for a new markpoint and keep its answer with it; without one (a visitor, no server, another map), the
 * markpoint keeps the site's own coordinates and says its altitude is unavailable. */
async function askMarkpoint(placed: Markpoint) {
  let answer: Markpoint
  try {
    if (!asksDcs.value) throw new Error('no campaign role')
    const point = await getCampaignPoint(props.data.key, placed.lat, placed.lon)
    answer = { ...placed, lat: point.latitude, lon: point.longitude, source: 'dcs', elevation: point.elevation }
    if (point.mgrs) answer.mgrs = point.mgrs
  } catch {
    answer = { ...placed, source: 'site' }
  }
  // the markpoint may have been renamed or removed meanwhile: found again by its place
  const index = markpoints.value.findIndex((m) => m.lat === placed.lat && m.lon === placed.lon && m.source === undefined)
  if (index < 0) return
  setMarkpoints(markpoints.value.map((m, i) => (i === index ? { ...answer, label: m.label } : m)))
}

function onMapClick(pos: LatLon) {
  // a click elsewhere on the map closes the menu of a point, and does nothing else
  const menuWasOpen = menu.value !== null
  menu.value = null
  if (tool.value === 'ruler') rulerPoints.value = [...rulerPoints.value, pos]
  else if (tool.value === 'markpoint') {
    const placed: Markpoint = { lat: pos[0], lon: pos[1], label: t('markpointDefault', { n: markpoints.value.length + 1 }) }
    setMarkpoints([...markpoints.value, placed])
    highlighted.value = markpoints.value.length - 1
    open.value = 'markpoints'
    // one click, one markpoint: the tool lets go so the next click explores the map again
    tool.value = null
    void askMarkpoint(placed)
  } else if (!menuWasOpen && asksDcs.value) {
    // an empty point of the map: its coordinates and terrain elevation, from DCS (a visitor's click does nothing)
    void map.value?.showPoint(pos[0], pos[1], getCampaignPoint(props.data.key, pos[0], pos[1]))
  } else if (!menuWasOpen && (props.replay || props.timeshift)) {
    // a past moment (FEAT-SITAC-REPLAY-LIVE-TOOLS 07): nothing is asked of DCS; the site's coordinates, and the bearing
    // and range from the players' side bullseye
    const fromBullseye = bullseyeReadout(
      ownBullseye(props.sitac),
      pos,
      settings.value.unit,
      magneticVariation(props.sitac),
      scope.settings.value.magnetic,
    )
    map.value?.showSitePoint(pos[0], pos[1], fromBullseye ? [fromBullseye] : [])
  }
}
function onMarkpointClick(index: number) {
  highlighted.value = index
  open.value = 'markpoints'
}

// --- a website user's actions in the mission (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): the marker commands of a right
// click on the map and the campaign menu's orders, for the user's campaign role; the mission checks each as in game
const { confirm } = useConfirm()
const liveOnly = computed(() => props.sitac.live_only === true)
const commands = computed(() =>
  markerCommands(profileRole(actionRole(props.data.action_role), props.profile ?? 'full'), !liveOnly.value),
)
// the tactical notes of a server's map (VMCT FEAT-SITAC-LIVE-FEEDBACK)
const control = useCampaignControl()
const writesNotes = computed(() => liveOnly.value && control.binding.value?.controller === true)
// a sheet's « some fields are hidden » line (FEAT-SITAC-CARD-CONTENT): the Radar panel, which opens on its « Fiches »
// tab, for who has the tab; « Réglages » for the others
watch(
  () => scope.sheetSettingsRequest.value,
  (asked) => {
    if (!asked) return
    if ((control.binding.value?.controller || control.binding.value?.reviews) && panels.value.includes('scope')) {
      settingsOpen.value = false
      highlightedMission.value = null
      open.value = 'scope'
    } else {
      settingsOpen.value = true
      scope.sheetSettingsRequest.value = false
    }
  },
)
const highlightedNote = ref<number | null>(null)
function onNoteClick(id: number) {
  highlightedNote.value = id
  open.value = 'notes'
}
const MENU_WIDTH = 288 // the menu's `w-72`
const menu = ref<{ pos: LatLon; at: { x: number; y: number }; id: number } | null>(null)
// each opening is a new menu: the form begun at another point does not follow
let menus = 0
const menuEl = ref<{ $el?: HTMLElement } | null>(null)
const acting = ref(false)
// the answer to the last command of the menu, shown in it until another is chosen
type Notice = { ok: boolean; text: string }
const menuNotice = ref<Notice | null>(null)
function onMapMenu(pos: LatLon, at: { x: number; y: number }) {
  if (commands.value.length === 0) return
  menuNotice.value = null
  // the menu stays inside the map's column
  const box = mapArea.value?.getBoundingClientRect()
  const x = box ? Math.max(4, Math.min(at.x, box.width - MENU_WIDTH - 4)) : at.x
  menu.value = { pos, at: { x, y: at.y }, id: ++menus }
  // its height depends on the role: measured once shown, and lifted only as much as it overflows
  if (!box) return
  void nextTick(() => {
    const height = menuEl.value?.$el?.offsetHeight ?? 0
    if (menu.value && height) menu.value.at.y = Math.max(4, Math.min(at.y, box.height - height - 4))
  })
}
function errorNotice(e: unknown): Notice {
  return { ok: false, text: actionErrorNotice(refusalReason(e), t) }
}
/** Ask for what costs or destroys, send, and answer what became of it; null when the user declined. */
async function act(
  send: () => Promise<Notice>,
  question: string | null,
  button: ConfirmButton = { label: t('action.validate'), icon: 'fa-solid fa-check', tone: 'primary' },
): Promise<Notice | null> {
  if (acting.value) return null
  if (question && !(await confirm(question, { button }))) return null
  acting.value = true
  try {
    return await send()
  } catch (e) {
    return errorNotice(e)
  } finally {
    acting.value = false
  }
}
async function runAction(action: CampaignAction): Promise<Notice> {
  const notice = actionNotice(await runCampaignAction(props.data.key, action), t)
  // the map shows what changed (credits, a task) at the next read
  if (notice.ok) emit('refresh')
  return notice
}
function toastNotice(notice: Notice) {
  if (notice.ok) toast.success(notice.text)
  else toast.warning(notice.text)
}
/** The answer stays in the menu it was asked from; a menu closed meanwhile leaves it to a toast. */
async function actFromMenu(send: () => Promise<Notice>, question: string | null) {
  const asked = menu.value
  const notice = await act(send, question)
  if (!notice) return
  if (menu.value && menu.value === asked) menuNotice.value = notice
  else toastNotice(notice)
}
async function onMenuRun(text: string, command: MarkerCommand | null) {
  const at = menu.value?.pos
  if (!at) return
  const question = command?.confirm ? t('action.confirm', { label: t(`action.${command.id}`) }) : null
  const side = props.side ? { side: props.side } : {}
  await actFromMenu(() => runAction({ kind: 'marker', lat: at[0], lon: at[1], text, ...side }), question)
}
async function onMenuNote(kind: NoteKind, text: string) {
  const at = menu.value?.pos
  if (!at) return
  await actFromMenu(async () => {
    const drawn = await control.saveMapNote({ kind, text, lat: at[0], lon: at[1] })
    return { ok: true, text: t(drawn ? 'note.saved' : 'note.savedSiteOnly') }
  }, null)
}
// every order of the campaign menu costs credits: confirmed first
async function onShopOrder(action: CampaignAction, label: string, price: number | undefined) {
  const question = price == null ? t('action.confirm', { label }) : t('action.confirmBuy', { label, price })
  const notice = await act(() => runAction(action), question)
  if (notice) toastNotice(notice)
}

// --- the game master ends the tasks he posted, from the missions panel (a click on one of the map opens it there)
const savedAt = computed(() => (props.data.age_seconds == null ? null : props.fetchedAt - props.data.age_seconds * 1000))
const closableMissions = computed(() =>
  actionRole(props.data.action_role) === 'game_master' && !props.ownSideOnly && !liveOnly.value
    ? missionsOnMap(props.sitac, props.model).flatMap((m) => (m.by === 'gm' && m.id != null ? [m.id] : []))
    : [],
)
// what he ended, and when: the map has it until a save written since is read
const ended = ref<Record<number, { fate: TaskFate; at: number }>>({})
const closing = computed<Record<number, TaskFate>>(() =>
  Object.fromEntries(
    closableMissions.value.flatMap((id) => {
      const end = ended.value[id]
      return end && awaitsNextSave(end.at, savedAt.value) ? [[id, end.fate]] : []
    }),
  ),
)
const closingIds = computed(() => Object.keys(closing.value).map(Number))
function onMissionClick(id: number) {
  highlightedMission.value = id
  open.value = 'missions'
}
async function onEndTask(mission: MapMission, how: TaskEnd) {
  const id = mission.id
  if (id == null) return
  // a marker command needs a point, which this one does not read
  const [lat, lon] = mission.pos ?? [0, 0]
  const question = t(`task.confirm.${how}`, { title: mission.title, reward: mission.reward ?? 0 })
  const button: ConfirmButton =
    how === 'paid'
      ? { label: t('task.paid'), icon: 'fa-solid fa-coins', tone: 'primary' }
      : { label: t('task.cancel'), icon: 'fa-solid fa-trash', tone: 'danger' }
  const notice = await act(
    async () => {
      const settle = (fate: TaskFate) => {
        ended.value = { ...ended.value, [id]: { fate, at: Date.now() } }
        emit('refresh')
      }
      try {
        const answer = await runCampaignAction(props.data.key, { kind: 'marker', lat, lon, text: closeTaskText(id, how) })
        if (answer.ok) settle(how)
        // most likely closed already: by another game master, or before this page was loaded
        else if (answer.reason === 'refused') settle('unsure')
        return actionNotice(answer, t)
      } catch (e) {
        // the mission may have run it and answered too late
        if (refusalReason(e) === 'no_answer') settle('unsure')
        throw e
      }
    },
    question,
    button,
  )
  if (notice) toastNotice(notice)
}

// Escape leaves the tool (the ruler keeps its measure until it is cleared or the tool taken again)
function onKey(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  if (menu.value) menu.value = null
  else if (tool.value) tool.value = null
  else settingsOpen.value = false
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

// --- header
// the players' side first, then the enemy when the view carries it
const sides = computed(() =>
  Object.entries(props.sitac.sides ?? {}).sort(([a], [b]) =>
    a === props.model.playerSide ? -1 : b === props.model.playerSide ? 1 : a.localeCompare(b),
  ),
)
</script>

<template>
  <div
    class="isolate flex w-full flex-col overflow-hidden bg-gray-100"
    :class="wide ? 'h-full' : 'h-[75vh] min-h-[540px] rounded-lg shadow-lg'"
    :data-size="wide ? 'wide' : 'page'"
    data-testid="campaign-workspace"
  >
    <!-- (`isolate`: the z-indexes inside stay under the site header's menus) -->
    <!-- top bar: the site's header colours. It wraps on two lines rather than pushing its right end out of the
         workspace, whose `overflow-hidden` would cut it: at the width of a page the bar is 1 248 px at most whatever
         the window, and a game master's controls take more than that with their words (measured 2026-12-14) -->
    <!-- z-1150, above the panel rail (z-1100): the bar's pop-ups (Marquer) open over it -->
    <header
      class="relative z-1150 flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1 text-white shadow-md"
      data-testid="campaign-bar"
      style="background: linear-gradient(#04519b, #033c73 60%, #02325f)"
    >
      <RouterLink
        :to="replay ? SITAC_RECORDINGS_LIST : { name: 'campaigns' }"
        class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white"
        :title="t('back')"
        :aria-label="t('back')"
        data-testid="back-to-list"
      >
        <i class="fa-solid fa-arrow-left"></i>
      </RouterLink>
      <!-- the campaign's name keeps some room: the bar wraps before it is crushed to nothing -->
      <div class="min-w-32 max-w-xs leading-tight" data-testid="campaign-name">
        <div class="truncate text-sm font-bold">{{ data.campaign || t('title') }}</div>
        <div class="truncate text-[11px] text-white/60">
          {{ data.theatre }}<template v-if="data.server_name"> · {{ data.server_name }}</template>
        </div>
      </div>
      <!-- what the user's role lets them see: a label with its explanation, not a button -->
      <span
        class="group relative inline-flex shrink-0 cursor-help items-center gap-1 rounded-sm text-[11px] text-white/70 outline-hidden focus-visible:ring-1 focus-visible:ring-white/60"
        tabindex="0"
        aria-describedby="campaign-view-level-hint"
        data-testid="view-level"
      ><i class="fa-solid fa-eye text-[10px]"></i><span class="bar-label">{{ t(`level.${data.view}`, {}, data.view) }}</span><span
          id="campaign-view-level-hint"
          role="tooltip"
          class="pointer-events-none invisible absolute right-0 top-full z-1200 mt-2 w-72 sm:left-0 sm:right-auto rounded-md bg-gray-900 px-3 py-2 text-xs font-normal leading-snug text-white opacity-0 shadow-lg transition-opacity group-hover:visible group-hover:opacity-100 group-focus:visible group-focus:opacity-100"
          data-testid="view-level-hint"
        >{{ t(`levelHint.${data.view}`, {}, '') }}</span></span>
      <!-- why the visitor acts on nothing, and the way in: join the VEAF on a private campaign, sign up (anonymous) on a public one -->
      <RouterLink
        v-if="data.join"
        :to="data.join === 'register' ? '/register' : '/discord'"
        class="shrink-0 text-[11px] text-white/80 underline hover:text-white"
        data-testid="join-hint"
      >{{ t(`join.${data.join}`) }}</RouterLink>

      <div class="hidden items-center gap-2 md:flex">
        <span
          v-for="[side, values] in sides"
          :key="side"
          class="inline-flex items-center gap-1.5 rounded-md bg-black/20 px-2 py-1 text-xs"
          data-testid="side-stock"
        >
          <span class="inline-block h-2.5 w-2.5 rounded-full" :style="{ background: sideColor(side) }"></span>
          <span class="font-semibold">{{ t(side === model.playerSide ? 'ownSide' : 'enemySide') }}</span>
          <span v-if="values.credits != null" :title="t('credits')"
            ><i class="fa-solid fa-coins ml-1 mr-0.5 text-amber-300"></i>{{ Math.round(values.credits) }}</span
          >
          <span v-if="values.resources != null" :title="t('stockGround')" data-testid="side-stock-ground"
            ><i class="fa-solid fa-boxes-stacked ml-1 mr-0.5 text-white/60"></i>{{ Math.round(values.resources) }}</span
          >
          <!-- the air stock, made by the side's airbases, pays everything its AI flies (VMCT FEAT-CAMPAIGN-AIR-ECONOMY) -->
          <span v-if="values.air != null" :title="t('stockAir')" data-testid="side-stock-air"
            ><i class="fa-solid fa-plane ml-1 mr-0.5 text-white/60"></i>{{ Math.round(values.air) }}</span
          >
        </span>
      </div>

      <div class="ml-auto flex flex-wrap items-center justify-end gap-1">
        <!-- map tools -->
        <div class="relative flex items-center rounded-md bg-black/20 p-0.5" role="toolbar" :aria-label="t('tools')">
          <button
            class="tool-button"
            :class="{ 'tool-button-active': tool === 'ruler' }"
            :title="t('tool.ruler')"
            :aria-pressed="tool === 'ruler'"
            data-testid="tool-ruler"
            @click="pickTool('ruler')"
          >
            <i class="fa-solid fa-ruler"></i>
          </button>
          <button
            class="tool-button"
            :class="{ 'tool-button-active': tool === 'markpoint' }"
            :title="t('tool.markpoint')"
            :aria-pressed="tool === 'markpoint'"
            data-testid="tool-markpoint"
            @click="pickTool('markpoint')"
          >
            <i class="fa-solid fa-location-pin"></i>
          </button>
          <button
            class="tool-button"
            :class="{ 'tool-button-active': settingsOpen }"
            :title="t('tool.settings')"
            :aria-expanded="settingsOpen"
            data-testid="tool-settings"
            @click="settingsOpen = !settingsOpen"
          >
            <i class="fa-solid fa-gear"></i>
          </button>
          <MapSettings
            v-if="settingsOpen"
            class="absolute right-0 top-10"
            :settings="settings"
            @change="changeSettings"
            @close="settingsOpen = false"
          />
          <RadioTool v-if="data.radio" :server-name="data.server_name" :area="mapArea" />
        </div>
        <!-- reserved: the real-time switch of FEAT-CAMPAIGN-SITAC-REALTIME goes here -->
        <div class="flex items-center" data-testid="toolbar-realtime-slot"><slot name="realtime" /></div>

        <FreshnessWidget
          v-if="!replay && !timeshift"
          :age-seconds="data.age_seconds"
          :fetched-at="fetchedAt"
          :next-refresh-at="nextRefreshAt"
          :refreshing="refreshing"
          @refresh="emit('refresh')"
        />

        <LanguageSelect />

        <slot name="profile" />

        <!-- page width <-> whole page, in the same tab (the browser's back button undoes it) -->
        <RouterLink
          v-if="!replay"
          :to="{ name: wide ? 'campaign' : 'campaign-fullscreen', params: { campaignKey: data.key } }"
          class="ml-1 flex h-8 w-8 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white"
          :title="t(wide ? 'narrow' : 'widen')"
          :aria-label="t(wide ? 'narrow' : 'widen')"
          data-testid="toggle-wide"
        >
          <i :class="['fa-solid', wide ? 'fa-compress' : 'fa-expand']"></i>
        </RouterLink>
      </div>
    </header>

    <div class="relative flex min-h-0 flex-1">
      <div ref="mapArea" class="relative min-w-0 flex-1">
        <CampaignMap
          ref="map"
          :sitac="sitac"
          fullscreen
          :clock="clock"
          :tool="tool"
          :ruler-points="rulerPoints"
          :markpoints="markpoints"
          :coord-format="settings.coordFormat"
          :unit="settings.unit"
          :saved-at="savedAt"
          :closable-missions="closableMissions"
          :closing-missions="closingIds"
          @cursor="cursor = $event"
          @map-click="onMapClick"
          @map-menu="onMapMenu"
          @markpoint-click="onMarkpointClick"
          @note-click="onNoteClick"
          @mission-click="onMissionClick"
          :radio-ready="radioReady"
          @radio-target="onRadioTarget"
          :speakers="speakers"
          :own-side-only="ownSideOnly"
          :controller-layers="profile === 'controller'"
        >
          <template #status>
            <!-- status bar: the point under the cursor, in the format of the settings; the map stacks it at its bottom
                 centre, above the controllers' zones tool -->
            <div
              class="rounded-md bg-gray-900/75 px-3 py-1 font-mono text-xs text-white shadow-sm"
              data-testid="cursor-coordinates"
            >
              <i class="fa-solid fa-crosshairs mr-1.5 text-white/60"></i
              >{{ cursor ? formatCoordinates(cursor[0], cursor[1], settings.coordFormat) : '—' }}<template v-if="bullseyeText">
                · <span data-testid="cursor-bullseye">{{ bullseyeText }}</span></template>
            </div>
          </template>
        </CampaignMap>

        <!-- banners of today (stopped, paused, failed refresh), over the map -->
        <div
          class="pointer-events-none absolute left-1/2 top-3 z-1000 flex -translate-x-1/2 flex-col items-center gap-1 text-sm"
        >
          <span
            v-if="tool"
            class="rounded-sm bg-gray-900/80 px-3 py-1 text-xs text-white shadow-sm"
            data-testid="tool-hint"
          >{{ t(tool === 'ruler' ? 'rulerHint' : 'markpointHint') }}</span>
          <slot name="banners" />
        </div>

        <!-- the recorded radio of the SITAC's player and of the timeshift (VMCT FEAT-SITAC-FLIGHT-RECORDING 10) -->
        <div class="pointer-events-none absolute top-24 left-3 z-1000" data-testid="map-overlay">
          <slot name="overlay" />
        </div>

        <!-- the commands at a point of the map (right click, long press) -->
        <ActionMenu
          v-if="menu"
          ref="menuEl"
          :key="menu.id"
          :commands="commands"
          :pos="menu.pos"
          :at="menu.at"
          :coord-format="settings.coordFormat"
          :busy="acting"
          :notes="writesNotes"
          :notice="menuNotice"
          @run="onMenuRun"
          @note="onMenuNote"
          @again="menuNotice = null"
          @close="menu = null"
        />

        <!-- the ruler's measure -->
        <RulerReadout
          v-if="tool === 'ruler' || rulerPoints.length"
          class="absolute bottom-12 left-3 z-1000"
          :points="rulerPoints"
          :speed="settings.speed"
          :unit="settings.unit"
          @undo="rulerPoints = rulerPoints.slice(0, -1)"
          @clear="rulerPoints = []"
          @close="closeRuler"
        />

        <!-- the open panel, over the map, against the rail -->
        <Transition
          enter-active-class="transition duration-150 ease-out"
          enter-from-class="translate-x-4 opacity-0"
          leave-active-class="transition duration-100 ease-in"
          leave-to-class="translate-x-4 opacity-0"
        >
          <aside
            v-if="shown"
            class="absolute bottom-0 right-0 top-0 z-1050 flex max-w-full flex-col bg-white shadow-2xl"
            :class="WIDE_PANELS.includes(shown) ? 'w-2xl' : 'w-md'"
            :data-testid="`drawer-${shown}`"
          >
            <div class="flex items-center gap-2 border-b border-gray-200 px-4 py-3">
              <i :class="['fa-solid text-veaf-600', PANEL_ICONS[shown]]"></i>
              <h2 class="font-semibold text-gray-900">{{ t(`panel.${shown}`) }}</h2>
              <button class="ml-auto text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="open = null">
                <i class="fa-solid fa-xmark"></i>
              </button>
            </div>
            <div class="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              <ObjectivesPanel v-if="shown === 'objectives'" :model="model" @focus="focus" />
              <MissionsPanel
                v-else-if="shown === 'missions'"
                :sitac="sitac"
                :model="model"
                :clock="clock"
                :closable="closableMissions"
                :closing="closing"
                :highlight="highlightedMission"
                :busy="acting"
                @focus="focus"
                @end="onEndTask"
              />
              <CampaignShopPanel v-else-if="shown === 'campaign'" :sitac="sitac" :busy="acting" @order="onShopOrder" />
              <PilotsPanel v-else-if="shown === 'pilots'" :sitac="sitac" :model="model" @focus="focus" />
              <EjectedPanel v-else-if="shown === 'ejected'" :model="model" :coord-format="settings.coordFormat" @focus="focus" />
              <SupplyPanel v-else-if="shown === 'supply'" :model="model" />
              <NotesPanel v-else-if="shown === 'notes'" :highlight="highlightedNote" @focus="focus" />
              <MarkpointsPanel
                v-else-if="shown === 'markpoints'"
                :markpoints="markpoints"
                :coord-format="settings.coordFormat"
                :highlight="highlighted"
                @update="setMarkpoints"
                @focus="focus"
                @add-tool="pickTool('markpoint')"
              />
              <WeatherPanel v-else-if="shown === 'weather'" :weather="sitac.weather" :unit="settings.unit" :live-only="!!sitac.live_only" />
              <TablesPanel v-else-if="shown === 'tables'" :sitac="sitac" :model="model" @focus="focus" />
              <ScopePanel v-else-if="shown === 'scope'" :sitac="sitac" :unit="settings.unit" />
            </div>
          </aside>
        </Transition>
      </div>

      <!-- panel rail -->
      <nav
        class="z-1100 flex w-16 shrink-0 flex-col items-center gap-1 border-l border-gray-200 bg-white py-2"
        :aria-label="t('panels')"
      >
        <button
          v-for="p in panels"
          :key="p"
          class="rail-button"
          :class="{ 'rail-button-active': shown === p }"
          :aria-pressed="shown === p"
          :data-testid="`rail-${p}`"
          @click="toggle(p)"
        >
          <i :class="['fa-solid text-base', PANEL_ICONS[p]]"></i>
          <span class="mt-0.5 text-[10px] leading-tight">{{ t(`panelShort.${p}`) }}</span>
        </button>
      </nav>
    </div>
    <!-- the SITAC's player: its time bar, across the whole width under the map -->
    <slot name="timebar" />
  </div>
</template>

<style scoped>
@reference '../../assets/css/main.css';
.rail-button {
  @apply flex w-14 flex-col items-center rounded-md px-1 py-2 text-gray-500 hover:bg-veaf-50 hover:text-veaf-700;
}
.rail-button-active {
  @apply bg-veaf-100 text-veaf-800 hover:bg-veaf-100;
}
</style>

<style>
@reference '../../assets/css/main.css';
/* the controls of the top bar, shared with the components placed in it (profile menu, language) */
/* a control's word beside its icon (« Temps réel », « Radar », « Historique des sauvegardes », the view): only on the
   whole page of a very wide screen, where the bar has room for it; elsewhere the icon alone, its name in its tooltip
   and for screen readers. A window's width says nothing of the bar's at the width of a page (1 248 px at most). */
.bar-label {
  @apply sr-only;
}
@media (min-width: 1800px) {
  [data-size='wide'] .bar-label {
    @apply not-sr-only;
  }
}
.tool-button {
  @apply flex h-8 w-8 items-center justify-center rounded text-sm text-white/80 hover:bg-white/15 hover:text-white;
}
.tool-button-active {
  @apply bg-white text-veaf-900 hover:bg-white hover:text-veaf-900;
}
.bar-select {
  @apply rounded-md border-0 bg-black/20 py-1 pl-2 pr-7 text-xs text-white focus:ring-1 focus:ring-white/50;
}
.panel-subtitle {
  @apply mb-1.5 mt-1 text-xs font-semibold uppercase tracking-wide text-gray-500;
}
.rank-medal {
  @apply inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold text-white;
}
.rank-1 {
  background: #d4a017;
}
.rank-2 {
  background: #9ca3af;
}
.rank-3 {
  background: #b87333;
}
</style>

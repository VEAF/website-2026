<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import axios from 'axios'
import { getCampaign } from '@/api/campaign'
import CampaignProfileMenu from '@/components/campaign/CampaignProfileMenu.vue'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { useCampaignProfile } from '@/composables/useCampaignProfile'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignRealtime } from '@/composables/useCampaignRealtime'
import { applyProfile, buildMapModel, freshnessState, hasControllerTools, isServerLiveKey, sideColor } from '@/utils/campaign'
import { mergeLive } from '@/utils/campaignLive'
import RadarToggle from '@/components/campaign/RadarToggle.vue'
import RecordingControl from '@/components/campaign/RecordingControl.vue'
import ReplayRadioPanel from '@/components/campaign/ReplayRadioPanel.vue'
import TimeshiftBar from '@/components/campaign/TimeshiftBar.vue'
import { useTimeshift } from '@/composables/useTimeshift'
import { delayLabel } from '@/utils/sitacReplay'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useToast } from '@/composables/useToast'
import { useAuthStore } from '@/stores/auth'
import type { CampaignData } from '@/types/campaign'
import type { RecordingStatus } from '@/types/sitacRecording'
import type { ReplayView } from '@/types/sitacReplay'
import type { Side } from '@/types/campaignControl'

// One workspace, two sizes: the width of a site page, or `wide`, the whole page under the site header (route
// `campaign-fullscreen`); both routes render this same view, so switching keeps the data and the refresh
const props = defineProps<{ campaignKey: string; wide?: boolean }>()

const REFRESH_MS = 30_000 // the bot saves every minute and the backend caches for 30 s

const { t, locale } = useCampaignMessages()
const toast = useToast()
const auth = useAuthStore()
// the save history is the game master's and the campaign admin's (the backend checks it again)
const canSeeHistory = computed(() => {
  // a game master previews Pilote and Contrôleur as they are: neither has it
  if (data.value?.view === 'full' && ['advanced', 'controller'].includes(profile.value)) return false
  // a server's live map has no save, hence no history
  if (isServerLiveKey(props.campaignKey)) return false
  const roles = auth.user?.roles ?? []
  return ['ROLE_ADMIN', 'ROLE_CAMPAIGN_ADMIN', 'ROLE_CAMPAIGN_GAMEMASTER'].some((role) => roles.includes(role))
})

// replaced whole at each read, never changed in place: not watched inside (a thousand units would each get a proxy)
const data = shallowRef<CampaignData | null>(null)
const loading = ref(true)
const refreshing = ref(false)
const error = ref<string | null>(null)
const fetchedAt = ref(Date.now()) // when `data` arrived, to age it between refreshes
const nextRefreshAt = ref(Date.now() + REFRESH_MS)
let timer: ReturnType<typeof setInterval> | null = null

function errorMessage(e: unknown): string {
  const reason = axios.isAxiosError(e) ? e.response?.data?.detail?.reason : null
  return t(typeof reason === 'string' ? reason : 'bot_error', {}, t('bot_error'))
}

async function load() {
  refreshing.value = true
  nextRefreshAt.value = Date.now() + REFRESH_MS
  try {
    const first = !data.value
    data.value = await getCampaign(props.campaignKey)
    // the live table, read every second, says it better while there is one; no side when the bot did not answer
    const read = data.value.sitac?.player_side
    if (read && !realtime.live.value) followSlot(read, !first)
    fetchedAt.value = Date.now()
    error.value = null
  } catch (e) {
    // keep the last map on screen when a refresh fails
    error.value = errorMessage(e)
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

function startTimer() {
  if (timer) clearInterval(timer)
  timer = setInterval(load, REFRESH_MS)
}

/** A click on the freshness widget: load now, and count the next automatic refresh from now. */
function refreshNow() {
  startTimer()
  load()
}

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString(locale.value) : ''
}

function formatAge(seconds: number | null): string {
  const minutes = Math.round((seconds ?? 0) / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} j`
}

// a server's live map (VMCT FEAT-SITAC-LIVE-ANY-MISSION): the real time is all there is to show
const liveOnly = computed(() => !!data.value?.sitac?.live_only)
const state = computed(() => (data.value ? freshnessState(data.value) : null))
const isController = computed(() => {
  const roles = auth.user?.roles ?? []
  return ['ROLE_CAMPAIGN_CONTROLLER', 'ROLE_CAMPAIGN_GAMEMASTER'].some((role) => roles.includes(role))
})
// The profile previewed (state of the page; a controller's is kept in the browser, never on the account) only FILTERS the
// block the server sent for the user's real level: it can show less than that level, never more
const profiles = useCampaignProfile(computed(() => data.value?.view), liveOnly, isController)
const { profile, allowed, capabilities, disabled } = profiles
// the controller's tools go with the profile (VMCT FEAT-SITAC-CONTROLLER-PROFILE): the role alone gives none under Pilote
const hasTools = computed(() => isController.value && hasControllerTools(profile.value))
// the radar's switch under Contrôleur is one of its own
watch(
  () => profile.value === 'controller',
  (on) => (useCampaignScope().controller.value = on),
  { immediate: true },
)
// On a server's map, the side the picture is cut for (VMCT FEAT-SITAC-LIVE-FEEDBACK): the controller and the game
// master choose it, under a profile with their tools; every other account has the side of the slot his DCS player holds there, blue without one (VMCT
// FEAT-SITAC-PILOT-SIDE-BY-SLOT). The backend decides: the page asks for no side, and follows the one it is answered.
// A campaign's is its players' side
const chosenSide = ref<Side>('blue')
const pilotSide = ref<Side>('blue')
const side = computed<Side | null>(() => (liveOnly.value ? (isController.value ? chosenSide.value : pilotSide.value) : null))
function chooseSide(event: Event) {
  chosenSide.value = (event.target as HTMLSelectElement).value as Side
  // the radar's selection and BRAA lines were drawn on the other side's picture
  useCampaignScope().clear()
  if (realtime.on.value) realtime.sideChanged()
}
// The real-time switch of the game master, the controller and the base pilots (`realtime`, the backend's choice): the live players and
// ground units take the place of the saved ones, before the profile filters the block; a capture pushed by the mission
// reloads the SITAC (zones)
const realtime = useCampaignRealtime(
  () => props.campaignKey,
  () => load(),
  () => (isController.value ? side.value : null),
)
const sitac = computed(() => {
  if (!data.value) return null
  const saved = side.value
    ? { ...data.value.sitac, player_side: realtime.live.value?.side ?? side.value }
    : data.value.sitac
  const block = data.value.realtime ? mergeLive(saved, realtime.live.value) : saved
  return allowed.value.length ? applyProfile(block, profile.value, disabled.value) : block
})
const model = computed(() => buildMapModel(sitac.value))
// A pilot's slot change: the live table says it within two seconds. In the same breath (`sync`) as its units replace the
// others', the radar drops what it held of the side left; the notes and the zones follow `side` (`control.bind`)
watch(
  () => realtime.live.value?.side,
  (read) => {
    if (read) followSlot(read)
  },
  { flush: 'sync' },
)
function followSlot(read: string, tell = true) {
  const now: Side = read === 'red' ? 'red' : 'blue'
  if (!liveOnly.value || isController.value || now === pilotSide.value) return
  pilotSide.value = now
  useCampaignScope().clear()
  if (tell) toast.info(t('side.followed', { side: t(`side.${now}`).toLowerCase() }))
}
// A server's mission may be a campaign's: the bot then reads for its players' side, whatever was asked. The page follows,
// the zones and the notes with it
watch(
  () => realtime.live.value?.side,
  (read) => {
    if (!read || !side.value || read === side.value || !isController.value) return
    chosenSide.value = read
    toast.info(t('side.campaign'))
  },
)
// the mission sent nothing a few seconds into the lease: VEAF scripts without the live feed. Kept once seen, so a
// renewed lease (its seconds back at 60) does not hide it; a paused server sends nothing either, its timers stopped
const noFeedSeen = ref(false)
watch(
  () => realtime.live.value,
  (live) => {
    if (!live || live.received !== false) noFeedSeen.value = false
    else if (live.lease_seconds_left < 55) noFeedSeen.value = true
  },
)
const noFeed = computed(() => noFeedSeen.value && data.value?.server_status !== 'Paused')
// switched on by itself, once, on a server's live map and under Contrôleur: the user may switch it off. A campaign whose
// server is stopped has nothing to read: it waits
let autoStarted = false
const startsLive = computed(
  () => !!data.value?.realtime && (liveOnly.value || (profile.value === 'controller' && state.value !== 'stopped')),
)
watch(startsLive, (starts) => {
  if (!starts || autoStarted) return
  autoStarted = true
  if (!realtime.on.value) realtime.toggle()
})
// the run's start: the save's for a campaign, the live table's for a server's map (`mergeLive`); a computed, so the
// cards are bound again only when it changes, not at each live read
const started = computed(() => (typeof sitac.value?.started === 'number' ? sitac.value.started : null))

// The contact cards, the VEAF flights and the zones (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER part C) follow the campaign
// and its mission run (`started`); the controller and the game master write them (the backend checks it again)
const control = useCampaignControl()
// his notes refused: he changed slot, and with the real time off nothing else says it before the next refresh
watch(control.sideRefused, load)
// The last theatre the server's mission gave: between two missions the bot gives none, and the map stays on the last
// one, its notes with it. Without this the notes left the page, with the text being typed
const theatre = ref<string | null>(null)

// The timeshift (VMCT FEAT-SITAC-FLIGHT-RECORDING 08): the recording's status says whether the visitor may watch the
// server's buffer (ROLE_SITAC_BUFFER) and which server it is. Shifted, everything the map draws is the buffer's moment:
// the live reads go on behind, to come back to them at once
const recordingStatus = ref<RecordingStatus | null>(null)
const bufferServer = computed(() =>
  recordingStatus.value?.can_watch_buffer && recordingStatus.value.server_id != null ? recordingStatus.value.server_id : null,
)
// the view of the past is the live one's: the game master's under Maître du jeu, the side shown else
const shiftView = computed<ReplayView>(() => {
  if (data.value?.view === 'full' && profile.value === 'full') return 'game_master'
  const shownSide = side.value ?? data.value?.sitac?.player_side
  return shownSide === 'red' ? 'red' : 'blue'
})
const timeshift = useTimeshift({
  serverId: bufferServer,
  view: shiftView,
  liveKey: () => props.campaignKey,
  controllerView: () => hasTools.value,
})
const shifted = computed(() => timeshift.shifted.value && !!timeshift.playback.sitac.value)
const shownData = computed<CampaignData | null>(() => {
  const live = data.value
  const past = timeshift.playback.data.value
  if (!live || !shifted.value || !past) return live
  // the live map's name, key and radio stay: only what the map draws goes back in time
  return { ...past, key: live.key, campaign: live.campaign, server_name: live.server_name, radio: live.radio }
})
const shownSitac = computed(() => (shifted.value ? timeshift.playback.sitac.value : sitac.value))
const shownModel = computed(() => (shifted.value ? timeshift.playback.model.value : model.value))
// a past moment on another theatre (the server loaded another map since) is drawn on its own: the map is built again
const shownTheatre = computed(() => (shifted.value ? (timeshift.playback.theatre.value ?? theatre.value) : theatre.value))
const canMark = computed(() => !!recordingStatus.value?.can_record)
const saveKey = computed(() => (canMark.value ? (timeshift.playback.info.value?.key ?? props.campaignKey) : null))
watch(
  () => data.value?.theatre,
  (read) => {
    if (read) theatre.value = read
  },
  { flush: 'sync' },
)
watch(
  () => [props.campaignKey, started.value, data.value?.view, hasTools.value, side.value, theatre.value, timeshift.shifted.value] as const,
  ([key, runStarted, view, controller, workedSide, notesTheatre, shifted], before) => {
    // shifted, the map shows the SITAC's objects as they were (`useReplayPlayback`): nothing is read nor written live,
    // and the live binding goes at once, not when the first window of the past lands (or never, if it fails)
    if (shifted) {
      if (!before?.[6]) control.bind(null)
      return
    }
    if (!view) return
    // back live: the binding the timeshift left (read-only, no poll) is replaced, even when its values are the same
    if (before?.[6]) control.bind(null)
    control.bind({
      key,
      started: runStarted,
      controller,
      advanced: view !== 'public',
      side: workedSide,
      // the notes belong to a theatre: a server that loads another map shows that map's
      theatre: workedSide ? notesTheatre : null,
    })
  },
)

onMounted(() => {
  load()
  startTimer()
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  control.bind(null)
  useCampaignScope().controller.value = false
})
watch(
  () => props.campaignKey,
  () => {
    if (realtime.on.value) realtime.toggle()
    timeshift.goLive()
    recordingStatus.value = null
    // the radar's selection and BRAA lines belong to the campaign left
    useCampaignScope().clear()
    data.value = null
    theatre.value = null
    loading.value = true
    autoStarted = false
    chosenSide.value = 'blue'
    pilotSide.value = 'blue'
    load()
  },
)
</script>

<template>
  <div :class="wide ? 'h-full' : ''" data-testid="campaign-page">
    <CampaignWorkspace
      v-if="data && shownData && shownSitac"
      :key="shownTheatre ?? 'none'"
      :data="shownData"
      :sitac="shownSitac"
      :model="shownModel"
      :fetched-at="fetchedAt"
      :next-refresh-at="nextRefreshAt"
      :refreshing="refreshing"
      :wide="wide"
      :own-side-only="profile !== 'full'"
      :profile="profile"
      :side="side"
      :timeshift="shifted"
      :replay-speakers="shifted ? timeshift.playback.speakers.value : undefined"
      @refresh="refreshNow"
    >
      <template #profile>
        <select
          v-if="liveOnly && hasTools"
          class="bar-select ml-1"
          :aria-label="t('side.label')"
          :title="t('side.label')"
          :value="chosenSide"
          autocomplete="off"
          data-1p-ignore
          data-testid="side-select"
          @change="chooseSide"
        >
          <option v-for="s in ['blue', 'red']" :key="s" :value="s" class="text-gray-900">{{ t(`side.${s}`) }}</option>
        </select>
        <span
          v-else-if="liveOnly && data.realtime"
          class="ml-1 flex h-8 items-center gap-1.5 whitespace-nowrap px-2 text-sm text-white"
          :title="t(isController ? 'side.byProfile' : 'side.bySlot')"
          data-testid="side-shown"
        >
          <span class="inline-block h-2.5 w-2.5 rounded-full ring-1 ring-white/60" :style="{ background: sideColor(side ?? 'blue') }"></span>
          {{ t('side.shown', { side: t(`side.${side}`) }) }}
        </span>
        <CampaignProfileMenu
          :profile="profile"
          :allowed="allowed"
          :capabilities="capabilities"
          :disabled="disabled"
          @select="profiles.setProfile"
          @toggle="profiles.toggle"
        />
      </template>
      <template #realtime>
        <button
          v-if="data.realtime"
          :class="[
            'ml-2 flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm',
            realtime.on.value ? 'bg-white text-veaf-900' : 'bg-black/20 text-white/80 hover:bg-white/15 hover:text-white',
          ]"
          :title="t('tool.realtime')"
          :aria-label="t('realtime')"
          :aria-pressed="realtime.on.value"
          data-testid="realtime-toggle"
          @click="realtime.toggle"
        >
          <i :class="['fa-solid fa-tower-broadcast', realtime.on.value && !realtime.lagging.value ? 'text-red-600' : '']"></i>
          <!-- the word only where the bar has room for it (`.bar-label`, CampaignWorkspace) -->
          <span class="bar-label">{{ t('realtime') }}</span>
        </button>
        <!-- in the timeshift, the radar draws the moment shown (FEAT-SITAC-REPLAY-LIVE-TOOLS 10), the real time on or not -->
        <RadarToggle :available="(!!data.realtime && realtime.on.value) || shifted" />
        <!-- the SITAC's recording (VMCT FEAT-SITAC-FLIGHT-RECORDING): its red dot for all, its panel for its roles -->
        <RecordingControl
          :campaign-key="campaignKey"
          :shown-at="shifted ? timeshift.playback.clock.time.value : null"
          @status="recordingStatus = $event"
          @marked="timeshift.load()"
        />
        <RouterLink
          v-if="canSeeHistory"
          :to="{ name: 'campaign-history', params: { campaignKey } }"
          class="ml-2 flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md bg-black/20 px-2 text-sm text-white/80 hover:bg-white/15 hover:text-white"
          :title="t('saveHistory')"
          :aria-label="t('saveHistory')"
          data-testid="save-history-link"
        >
          <i class="fa-solid fa-clock-rotate-left"></i>
          <span class="bar-label">{{ t('saveHistory') }}</span>
        </RouterLink>
      </template>
      <template #banners>
        <div
          v-if="shifted"
          class="pointer-events-auto flex items-center gap-2 rounded-sm bg-gray-900/85 px-3 py-1 text-white shadow-sm"
          data-testid="timeshift-banner"
        >
          <i class="fa-solid fa-clock-rotate-left text-amber-300"></i>
          <span class="font-mono tabular-nums">{{ t('shift.delay', { delay: delayLabel(timeshift.delayMs.value) }) }}</span>
          <span v-if="timeshift.playback.loadingWindow.value && !timeshift.playback.moment.value" class="text-xs text-white/70">{{
            t('shift.loading')
          }}</span>
          <button
            type="button"
            class="rounded bg-red-600 px-2 py-0.5 text-xs font-bold hover:bg-red-700"
            :title="t('shift.liveHint')"
            data-testid="timeshift-banner-live"
            @click="timeshift.goLive"
          >
            {{ t('shift.live') }}
          </button>
        </div>
        <div v-if="shifted && timeshift.playback.error.value" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm">
          {{ timeshift.playback.error.value }}
        </div>
        <template v-if="!shifted">
        <div v-if="realtime.error.value" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm" data-testid="realtime-error">
          {{ t('realtimeError', { reason: t(realtime.error.value, {}, t('bot_error')) }) }}
        </div>
        <div v-else-if="noFeed" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm" data-testid="realtime-no-feed">
          <i class="fa-solid fa-satellite-dish mr-1"></i>{{ t('realtimeNoFeed') }}
        </div>
        <div v-else-if="realtime.lagging.value" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm" data-testid="realtime-lagging">
          <i class="fa-solid fa-hourglass-half mr-1"></i>{{ t('realtimeLagging') }}
        </div>
        <div v-if="error" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm" data-testid="refresh-error">
          {{ error }}<template v-if="data.updated_at"> · {{ t('updatedAt', { date: formatDate(data.updated_at) }) }}</template>
        </div>
        <div v-if="state === 'stopped'" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm" data-testid="freshness">
          <i class="fa-solid fa-power-off mr-1"></i>{{ t('stopped', { date: formatDate(data.updated_at) }) }}
        </div>
        <div v-else-if="state === 'paused'" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm" data-testid="freshness">
          <i class="fa-solid fa-pause mr-1"></i>{{ t('paused', { date: formatDate(data.updated_at) }) }}
        </div>
        <div v-else-if="state === 'stale'" class="rounded-sm bg-amber-50 px-3 py-1 text-amber-800 shadow-sm" data-testid="freshness">
          <i class="fa-solid fa-clock mr-1"></i>{{ t('stale', { age: formatAge(data.age_seconds) }) }}
        </div>
        </template>
      </template>
      <template #overlay>
        <ReplayRadioPanel v-if="shifted && timeshift.playback.hasRadio.value" :radio="timeshift.playback.radio" />
      </template>
      <template #timebar>
        <TimeshiftBar :timeshift="timeshift" :save-key="saveKey" />
      </template>
    </CampaignWorkspace>
    <div v-else :class="['flex items-center justify-center', wide ? 'h-full' : 'h-64']">
      <span v-if="loading" class="text-gray-500">{{ t('loading') }}</span>
      <div v-else class="card bg-red-50 text-red-700" data-testid="load-error">
        {{ error }}
        <RouterLink :to="{ name: 'campaigns' }" class="ml-2 text-sm text-veaf-600 hover:underline">{{ t('back') }}</RouterLink>
      </div>
    </div>
  </div>
</template>

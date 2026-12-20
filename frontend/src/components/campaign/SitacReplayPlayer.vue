<script setup lang="ts">
// The SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03), shown by SitacReplayView: a saved recording, or the buffer
// of a server, replayed on the campaign map as it was seen. The map draws the recorded frame of the moment through the
// same path as the live one (`mergeLive`), and the SITAC's objects (zones, tasks, cards) as they were then. Every view
// (D9): blue, red, the game master's. The radio plays along: the recording's own copy, or the buffer's straight from
// the SRS gateway (D14a).
//
// What it plays, and how it reads it (D16, a window at a time), is `useReplayPlayback`, shared with the timeshift of
// the live map (ticket 08). The marks pilots dropped (ticket 07) show on its time bar.
// From the buffer, ROLE_SITAC_RECORDER marks a start and an end while watching and saves that selection (D4).
//
// A file opened from the PC (ticket 04, D19) plays here too: `local` reads it in the tab (`utils/sitacLocal.ts`) and
// answers what the backend answers for a recording; nothing of it goes to the site.
//
// The live map's tools that make sense on a past moment (VMCT FEAT-SITAC-REPLAY-LIVE-TOOLS): the radar and all it
// carries (sheets, follow, BRAA, its panel, the fuel and Winchester alerts), fed by the recorded frame at the clock;
// the profile menu, whose profile chooses the view (Maître de jeu: the game master's; else the side chosen). Nothing
// is sent to DCS.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { SITAC_RECORDINGS_LIST } from '@/router/links'
import CampaignProfileMenu from '@/components/campaign/CampaignProfileMenu.vue'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import RadarToggle from '@/components/campaign/RadarToggle.vue'
import MarkButton from '@/components/campaign/MarkButton.vue'
import ReplayRadioPanel from '@/components/campaign/ReplayRadioPanel.vue'
import ReplaySelectionTools from '@/components/campaign/ReplaySelectionTools.vue'
import ReplayTimeBar from '@/components/campaign/ReplayTimeBar.vue'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignProfile } from '@/composables/useCampaignProfile'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { useReplayPlayback } from '@/composables/useReplayPlayback'
import { addRecordingMark } from '@/api/sitacReplay'
import { dropMark } from '@/api/sitacRecording'
import { spansOf } from '@/utils/bufferTimeline'
import { applyProfile, buildMapModel, hasControllerTools } from '@/utils/campaign'
import { useAuthStore } from '@/stores/auth'
import type { ReplayView } from '@/types/sitacReplay'
import type { LocalRecording } from '@/utils/sitacLocal'

const props = defineProps<{ kind: 'recording' | 'buffer' | 'file'; id?: string | number; local?: LocalRecording | null }>()

/** The buffer goes on: what it holds is read again this often. */
const BUFFER_REFRESH_MS = 30_000

const { t } = useCampaignMessages()

// --- the view (D9), chosen by the profile (ticket 08): Maître de jeu sees the game master's view, the other profiles
// the side chosen. The radio's side: a side's view hears its side; the game master chooses
const auth = useAuthStore()
const isController = computed(() =>
  ['ROLE_CAMPAIGN_CONTROLLER', 'ROLE_CAMPAIGN_GAMEMASTER'].some((role) => (auth.user?.roles ?? []).includes(role)),
)
const views = ref<ReplayView[]>([])
// the level the views give: the game master's view is the full one
const level = computed(() => (views.value.length ? (views.value.includes('game_master') ? 'full' : 'advanced') : null))
const profiles = useCampaignProfile(level, ref(true), isController)
const { profile, allowed, capabilities, disabled } = profiles
const sideViews = computed(() => views.value.filter((v): v is 'blue' | 'red' => v !== 'game_master'))
const chosenSide = ref<'blue' | 'red'>('blue')
const view = computed<ReplayView>(() => {
  if ((profile.value === 'full' || !sideViews.value.length) && views.value.includes('game_master')) return 'game_master'
  return sideViews.value.includes(chosenSide.value) ? chosenSide.value : (sideViews.value[0] ?? 'game_master')
})
// the side seen is chosen under every profile but Maître de jeu, when the views give both
const choosesSide = computed(() => view.value !== 'game_master' && sideViews.value.length > 1)
const playback = useReplayPlayback({
  kind: props.kind,
  id: () => Number(props.id),
  local: props.local,
  view,
  controllerView: () => hasControllerTools(profile.value),
})
const { info, error, spans, marks, clock, side, radioSide, moment, theatre, data, loadingWindow, radio } = playback
const { radioNote, hasRadio, radioFast, radioGroups, speakers } = playback
watch(info, (read) => (views.value = read?.views ?? []), { immediate: true })
// what the map draws: the moment's picture, filtered by the profile as live
const sitac = computed(() => {
  const read = playback.sitac.value
  return read && allowed.value.length ? applyProfile(read, profile.value, disabled.value) : read
})
const model = computed(() => buildMapModel(sitac.value))

// the radar's own switch under Contrôleur, as live. Its switch is there from the start (`RadarToggle` also says it):
// the first window is read with the trail's past when the radar was left on
const scope = useCampaignScope()
scope.available.value = true
watch(
  () => profile.value === 'controller',
  (on) => (scope.controller.value = on),
  { immediate: true },
)
watch(view, () => scope.clear())

// --- the selection of the buffer (D4)
const selected = ref<{ since: number | null; until: number | null }>({ since: null, until: null })

let refresh: ReturnType<typeof setInterval> | null = null
function onKey(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (event.code !== 'Space' || target?.closest('input, select, textarea, button, [contenteditable]')) return
  event.preventDefault()
  clock.toggle()
}
onMounted(() => {
  // a buffer opens on its last ten minutes, a recording at its start
  void playback.loadInfo(true, (read) => {
    const list = spansOf(read.segments)
    const end = list[list.length - 1]?.until
    return read.kind === 'buffer' && end ? Math.max(list[0].since, end - 600_000) : (list[0]?.since ?? 0)
  })
  if (props.kind === 'buffer') refresh = setInterval(() => void playback.loadInfo(false), BUFFER_REFRESH_MS)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  if (refresh) clearInterval(refresh)
  window.removeEventListener('keydown', onKey)
  useCampaignControl().bind(null)
  scope.controller.value = false
  scope.available.value = false
})

// --- ticket 09: « Marquer » at the moment shown: in the buffer (through its map key), or added to the saved recording
function sendMark(text: string, at: number | null) {
  const read = info.value
  if (!read || at === null) return Promise.reject(new Error('no moment'))
  if (read.kind === 'buffer') return read.key ? dropMark(read.key, text, at) : Promise.reject(new Error('no key'))
  return addRecordingMark(read.id, text, at)
}

// a recording without a single stretch of flight is said plainly
const empty = computed(() => !!info.value && spans.value.length === 0)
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
      :own-side-only="profile !== 'full'"
      :profile="profile"
      :side="side"
    >
      <template #realtime>
        <!-- the radar, fed by the recorded frame at the clock (FEAT-SITAC-REPLAY-LIVE-TOOLS 01) -->
        <RadarToggle :available="true" />
      </template>
      <template #profile>
        <!-- the side seen, under every profile but Maître de jeu (ticket 08) -->
        <select
          v-if="choosesSide"
          v-model="chosenSide"
          class="bar-select ml-1"
          :aria-label="t('side.label')"
          :title="t('side.label')"
          autocomplete="off"
          data-1p-ignore
          data-testid="replay-side"
        >
          <option v-for="s in sideViews" :key="s" :value="s" class="text-gray-900">{{ t(`side.${s}`) }}</option>
        </select>
        <CampaignProfileMenu
          :profile="profile"
          :allowed="allowed"
          :capabilities="capabilities"
          :disabled="disabled"
          @select="profiles.setProfile"
          @toggle="profiles.toggle"
        />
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
        </template>
        <span v-else class="ml-1 text-xs text-white/70" :title="info?.radio_note ?? ''" data-testid="replay-no-radio">
          <i class="fa-solid fa-volume-xmark mr-1"></i>{{ t('play.radio.none') }}
        </span>
        <!-- ticket 09: a mark at the moment shown, in the buffer or added to the saved recording -->
        <MarkButton v-if="info?.can_mark" :shown-at="clock.time.value" :send="sendMark" @marked="playback.loadInfo(false)" />
      </template>
      <template #overlay>
        <ReplayRadioPanel v-if="hasRadio" :radio="radio" />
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
          :marks="info?.can_save ? selected : null"
          :timeline-marks="marks"
          :radio-groups="radioGroups"
          @toggle="clock.toggle"
          @seek="clock.seek"
          @seek-offset="clock.seekOffset"
          @jump="clock.jump"
          @speed="clock.setSpeed"
          @next="playback.nextStretch"
        >
          <ReplaySelectionTools
            v-if="info?.can_save && info.key"
            v-model="selected"
            :campaign-key="info.key"
            :spans="spans"
            :time="clock.time.value"
          />
        </ReplayTimeBar>
      </template>
    </CampaignWorkspace>
    <div v-else class="flex h-full items-center justify-center">
      <div v-if="error" class="card bg-red-50 text-red-700" data-testid="replay-load-error">
        {{ error }}
        <RouterLink :to="SITAC_RECORDINGS_LIST" class="ml-2 text-sm text-veaf-600 hover:underline">{{ t('back') }}</RouterLink>
      </div>
      <div v-else-if="empty" class="card text-gray-600" data-testid="replay-empty">
        {{ t('play.empty') }}
        <RouterLink :to="SITAC_RECORDINGS_LIST" class="ml-2 text-sm text-veaf-600 hover:underline">{{ t('back') }}</RouterLink>
      </div>
      <span v-else class="text-gray-500">{{ t('play.loading') }}</span>
    </div>
  </div>
</template>

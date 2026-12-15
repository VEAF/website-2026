<script setup lang="ts">
// The campaign map's radio tool: the live radio of the campaign's server, each radio with its text-to-speech message,
// in a panel the user opens and hides. Hidden, the radio keeps playing and the push-to-talk key keeps working: the
// engine is the one the radio page shares, and the keys belong to this button, always on the toolbar.
// The panel grows wider with the radios, side by side, up to the width of the map (`area`, left of the panels' rail);
// it scrolls past its maximum height.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import axios from 'axios'
import { getRadioServers } from '@/api/radio'
import RadioTuning from '@/components/radio/RadioTuning.vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useRadioHotkeys } from '@/composables/useRadioHotkeys'
import { useSharedLiveRadio } from '@/composables/useSharedLiveRadio'
import { useToast } from '@/composables/useToast'
import { liveRadioSupported } from '@/utils/liveRadio'
import type { RadioServer, RadioVoice } from '@/types/radio'

// The campaign's DCS server, as the bot names it
const props = defineProps<{
  serverName: string | null
  // The map, beside the panels' rail: the panel stays inside it
  area?: HTMLElement | null
}>()

const { t } = useCampaignMessages()
const toast = useToast()
const supported = liveRadioSupported()
const live = useSharedLiveRadio()
const { state, hello, server: liveServer } = live
useRadioHotkeys(live, (message) => toast.error(message))

const open = ref(false)
const loaded = ref(false)
const loading = ref(false)
const unavailable = ref<string | null>(null)
const servers = ref<RadioServer[]>([])
const voices = ref<RadioVoice[]>([])

// --- the panel: under its button, against the right edge of the map (`area`, so left of the panels' rail, which
// sits over it), inside the map; one column per radio (16 rem, up to 6), at least the width of the settings, at most
// the map's (fewer columns then). Without `area`, the window.
const MARGIN = 8
const button = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const top = ref(0)
const right = ref(MARGIN)
const room = ref<number | null>(null)
const bottom = ref<number | null>(null)
// The scroll bar's width (about 15 px with Windows' classic bars, 0 with overlay ones), read on the panel: it keeps
// its place (`scrollbar-gutter: stable`) and the panel is that much wider, so a scrolling panel keeps its columns
const scrollbar = ref(0)
function place() {
  top.value = Math.round((button.value?.getBoundingClientRect().bottom ?? 40) + MARGIN)
  const bounds = props.area?.getBoundingClientRect()
  const areaRight = bounds ? bounds.right : window.innerWidth
  right.value = Math.round(window.innerWidth - areaRight + MARGIN)
  room.value = bounds ? Math.floor(bounds.width - 2 * MARGIN) : null
  bottom.value = bounds ? Math.round(bounds.bottom - MARGIN) : null
  void nextTick(() => {
    if (panel.value && open.value) scrollbar.value = panel.value.offsetWidth - panel.value.clientWidth
  })
}
const columns = computed(() => Math.min(Math.max(live.radios.length, 1), 6))
const panelStyle = computed(() => {
  const n = columns.value
  const height = bottom.value === null ? `calc(100vh - ${top.value}px - 0.5rem)` : `${bottom.value - top.value}px`
  return {
    top: `${top.value}px`,
    right: `${right.value}px`,
    width: `max(26rem, calc(${n} * 16rem + ${n - 1} * 0.5rem + 2rem + 2px + ${scrollbar.value}px))`,
    scrollbarGutter: 'stable',
    maxWidth: room.value === null ? 'calc(100vw - 1rem)' : `${room.value}px`,
    maxHeight: `min(${height}, 75vh)`,
  }
})
// the page scrolled or resized, the map resized: the panel stays under its button, inside the map
const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => open.value && place())
watch(
  () => props.area,
  (area, before) => {
    if (before) resized?.unobserve(before)
    if (area) resized?.observe(area)
  },
  { immediate: true },
)
window.addEventListener('resize', place)
window.addEventListener('scroll', place, { capture: true, passive: true })
onBeforeUnmount(() => {
  resized?.disconnect()
  window.removeEventListener('resize', place)
  window.removeEventListener('scroll', place, { capture: true })
})

const server = computed(() => servers.value.find((s) => s.name === props.serverName))
const isLive = computed(() => state.value === 'live')
// The radio is open on another server (picked on the radio page)
const elsewhere = computed(() => liveServer.value !== null && liveServer.value !== props.serverName)

async function load() {
  if (loaded.value || loading.value) return
  loading.value = true
  try {
    const found = await getRadioServers()
    servers.value = found.servers
    voices.value = found.voices
    loaded.value = true
  } catch (e) {
    const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
    unavailable.value = typeof detail === 'string' ? detail : 'La radio est indisponible pour le moment.'
  } finally {
    loading.value = false
  }
}

function toggle() {
  open.value = !open.value
  if (open.value) {
    place()
    void load()
  }
}

// A closed panel no longer waits for a push-to-talk key
watch(open, (on) => {
  if (!on) live.pttCapture.value = false
})

function connect() {
  if (!props.serverName) return
  if (liveServer.value !== null) live.disconnect()
  void live.connect(props.serverName)
}
</script>

<template>
  <div class="relative flex items-center">
    <button
      ref="button"
      class="tool-button relative"
      :class="{ 'tool-button-active': open }"
      :title="t('tool.radio')"
      :aria-expanded="open"
      data-testid="tool-radio"
      @click="toggle"
    >
      <i class="fa-solid fa-headset"></i>
      <span
        v-if="isLive"
        class="absolute right-0.5 top-0.5 h-2 w-2 rounded-full"
        :class="live.txRadio.value !== null ? 'bg-red-500' : 'bg-green-400'"
        data-testid="radio-live-dot"
      ></span>
    </button>

    <div
      v-show="open"
      ref="panel"
      class="fixed z-1100 overflow-y-auto rounded-lg bg-white p-4 text-sm text-gray-800 shadow-xl"
      :style="panelStyle"
      :data-columns="columns"
      data-testid="radio-tool-panel"
    >
      <div class="mb-3 flex items-center gap-2">
        <span class="font-semibold"><i class="fa-solid fa-headset mr-1 text-gray-400"></i>{{ t('tool.radio') }}</span>
        <span v-if="isLive" class="truncate text-xs text-gray-500" data-testid="radio-callsign">
          {{ hello?.callsign }}
        </span>
        <button class="ml-auto text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="open = false">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>

      <p v-if="!supported" class="rounded-sm bg-red-50 p-2 text-red-700" data-testid="radio-unsupported">
        Ce navigateur ne sait pas lire la radio en direct. Utilisez un Chrome, Edge ou Firefox récent.
      </p>
      <p v-else-if="!serverName" class="text-gray-600" data-testid="radio-no-campaign-server">
        Cette campagne ne dit pas sur quel serveur DCS elle tourne.
      </p>
      <p v-else-if="loading" class="text-gray-500">Chargement...</p>
      <p v-else-if="unavailable" class="rounded-sm bg-red-50 p-2 text-red-700" data-testid="radio-unavailable">
        {{ unavailable }}
      </p>
      <p v-else-if="loaded && !server" class="text-gray-600" data-testid="radio-no-server">
        Le serveur de la campagne ({{ serverName }}) n'a pas de serveur SRS connu, ou il est arrêté.
      </p>

      <template v-else-if="server">
        <div v-if="elsewhere" class="mb-3 rounded-sm bg-amber-50 p-2 text-amber-800" data-testid="radio-elsewhere">
          La radio écoute un autre serveur ({{ liveServer }}).
          <button type="button" class="btn-secondary ml-1 text-xs" data-testid="radio-switch" @click="connect">
            Passer sur {{ server.label }}
          </button>
        </div>
        <div v-else-if="!isLive" class="mb-3 flex items-center gap-2">
          <button
            type="button"
            class="btn-primary"
            :disabled="state === 'connecting'"
            data-testid="radio-connect"
            @click="connect"
          >
            <i class="fa-solid fa-plug mr-1"></i>{{ state === 'connecting' ? 'Connexion...' : 'Se connecter' }}
          </button>
          <span class="text-gray-500">{{ server.label }} (SRS {{ server.srs_port }})</span>
        </div>

        <RadioTuning :live="live" :voices="voices" />
      </template>
    </div>
  </div>
</template>

<style scoped>
@reference '../../assets/css/main.css';
/* the toolbar's buttons (CampaignWorkspace) */
.tool-button {
  @apply flex h-8 w-8 items-center justify-center rounded text-sm text-white/80 hover:bg-white/15 hover:text-white;
}
.tool-button-active {
  @apply bg-white text-veaf-900 hover:bg-white hover:text-veaf-900;
}
</style>

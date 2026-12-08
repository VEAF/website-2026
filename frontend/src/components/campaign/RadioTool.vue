<script setup lang="ts">
// The campaign map's radio tool: the live radio of the campaign's server, each radio with its text-to-speech message,
// in a panel the user opens and hides. Hidden, the radio keeps playing and the push-to-talk key keeps working: the
// engine is the one the radio page shares, and the keys belong to this button, always on the toolbar.
// The panel grows wider with the radios, side by side, up to the window's width; it scrolls past its maximum height.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import axios from 'axios'
import { getRadioServers } from '@/api/radio'
import RadioTuning from '@/components/radio/RadioTuning.vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useRadioHotkeys } from '@/composables/useRadioHotkeys'
import { useSharedLiveRadio } from '@/composables/useSharedLiveRadio'
import { useToast } from '@/composables/useToast'
import { liveRadioSupported } from '@/utils/liveRadio'
import type { RadioServer, RadioVoice } from '@/types/radio'
import { pilotNamed } from '@/utils/radioChannels'
import type { MapModel } from '@/utils/campaign'

type MapPlayer = MapModel['players'][number]

// The campaign's DCS server, as the bot names it; `players`: the aircraft of the map flown by players
const props = withDefaults(defineProps<{ serverName: string | null; players?: MapPlayer[] }>(), { players: () => [] })
// A pilot of the SRS list to find on the map: his aircraft
const emit = defineEmits<{ locate: [player: MapPlayer] }>()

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

// --- the panel: under its button, on the right of the window; one column per radio (16 rem, up to 6), at least the
// width of the settings, at most the window's
const button = ref<HTMLElement | null>(null)
const top = ref(0)
function place() {
  top.value = Math.round((button.value?.getBoundingClientRect().bottom ?? 40) + 8)
}
const columns = computed(() => Math.min(Math.max(live.radios.length, 1), 6))
const panelStyle = computed(() => {
  const n = columns.value
  return {
    top: `${top.value}px`,
    width: `max(26rem, calc(${n} * 16rem + ${n - 1} * 0.5rem + 2rem + 2px))`,
    maxWidth: 'calc(100vw - 1rem)',
    maxHeight: `min(calc(100vh - ${top.value}px - 0.5rem), 75vh)`,
  }
})
// the page scrolled or resized: the panel stays under its button
window.addEventListener('resize', place)
window.addEventListener('scroll', place, { capture: true, passive: true })
onBeforeUnmount(() => {
  window.removeEventListener('resize', place)
  window.removeEventListener('scroll', place, { capture: true })
})

const server = computed(() => servers.value.find((s) => s.name === props.serverName))
const isLive = computed(() => state.value === 'live')
// The radio is open on another server (picked on the radio page)
const elsewhere = computed(() => liveServer.value !== null && liveServer.value !== props.serverName)

// The SRS pilot of each aircraft of the map, by the player's name (neither SRS nor the map carries the unit's id)
const aircraftOf = computed(() => {
  const found = new Map<string, MapPlayer>()
  if (!isLive.value || elsewhere.value) return found
  for (const player of props.players) {
    const pilot = pilotNamed(live.pilots.value, player.name, player.side)
    if (pilot) found.set(pilot.id, player)
  }
  return found
})
const onMap = computed(() => new Set(aircraftOf.value.keys()))
function locate(pilotId: string) {
  const player = aircraftOf.value.get(pilotId)
  if (player) emit('locate', player)
}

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
      class="fixed right-2 z-[1100] overflow-y-auto rounded-lg bg-white p-4 text-sm text-gray-800 shadow-xl"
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

      <p v-if="!supported" class="rounded bg-red-50 p-2 text-red-700" data-testid="radio-unsupported">
        Ce navigateur ne sait pas lire la radio en direct. Utilisez un Chrome, Edge ou Firefox récent.
      </p>
      <p v-else-if="!serverName" class="text-gray-600" data-testid="radio-no-campaign-server">
        Cette campagne ne dit pas sur quel serveur DCS elle tourne.
      </p>
      <p v-else-if="loading" class="text-gray-500">Chargement...</p>
      <p v-else-if="unavailable" class="rounded bg-red-50 p-2 text-red-700" data-testid="radio-unavailable">
        {{ unavailable }}
      </p>
      <p v-else-if="loaded && !server" class="text-gray-600" data-testid="radio-no-server">
        Le serveur de la campagne ({{ serverName }}) n'a pas de serveur SRS connu, ou il est arrêté.
      </p>

      <template v-else-if="server">
        <div v-if="elsewhere" class="mb-3 rounded bg-amber-50 p-2 text-amber-800" data-testid="radio-elsewhere">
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

        <RadioTuning :live="live" :voices="voices" :on-map="onMap" @locate="locate" />
      </template>
    </div>
  </div>
</template>

<style scoped>
/* the toolbar's buttons (CampaignWorkspace) */
.tool-button {
  @apply flex h-8 w-8 items-center justify-center rounded text-sm text-white/80 hover:bg-white/15 hover:text-white;
}
.tool-button-active {
  @apply bg-white text-veaf-900 hover:bg-white hover:text-veaf-900;
}
</style>

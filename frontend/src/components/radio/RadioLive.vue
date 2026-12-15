<script setup lang="ts">
// The live radio of the radio page: connection to the chosen server, then the settings (RadioTuning), each radio with
// its text-to-speech message. The engine is the one the campaign map's radio tool shares: coming from the map keeps
// the connection. As wide as the page, so the radios sit side by side.
import { computed, watch } from 'vue'
import RadioTuning from '@/components/radio/RadioTuning.vue'
import { useRadioHotkeys } from '@/composables/useRadioHotkeys'
import { useSharedLiveRadio } from '@/composables/useSharedLiveRadio'
import { useToast } from '@/composables/useToast'
import { liveRadioSupported } from '@/utils/liveRadio'
import type { RadioServer, RadioVoice } from '@/types/radio'

const props = withDefaults(defineProps<{ servers: RadioServer[]; serverName: string; voices?: RadioVoice[] }>(), {
  voices: () => [],
})

const toast = useToast()
const supported = liveRadioSupported()
const live = useSharedLiveRadio()
const { state, error, hello, server: liveServer } = live
useRadioHotkeys(live, (message) => toast.error(message))

const server = computed(() => props.servers.find((s) => s.name === props.serverName))
// The server the open session listens to (the form may now show another)
const listened = computed(() => props.servers.find((s) => s.name === liveServer.value))
const isLive = computed(() => state.value === 'live')

// Another server picked in the form: the session does not follow, it closes. No server chosen yet (the page is
// loading its list) changes nothing.
watch(
  () => props.serverName,
  (name) => {
    if (name && liveServer.value !== null && name !== liveServer.value) {
      live.disconnect()
      error.value = 'Serveur changé : connectez-vous pour écouter le nouveau.'
    }
  },
)
</script>

<template>
  <section class="card space-y-4 mt-6" data-test="radio-live">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-xl font-bold"><i class="fa-solid fa-headset mr-1"></i>Radio en direct</h2>
      <span v-if="isLive" class="text-sm text-gray-600" data-test="callsign">
        <template v-if="listened">{{ listened.label }} (SRS {{ listened.srs_port }}) · </template>
        Indicatif : <strong>{{ hello?.callsign }}</strong>
      </span>
    </div>

    <p v-if="!supported" class="text-sm text-red-700 bg-red-50 p-2 rounded-sm" data-test="unsupported">
      Ce navigateur ne sait pas lire la radio en direct. Utilisez un Chrome, Edge ou Firefox récent.
    </p>

    <template v-else>
      <p class="text-sm text-gray-600">
        Écoutez les fréquences du serveur SRS et parlez-y depuis le navigateur, en alternat. Les pilotes vous
        entendent sous votre indicatif. La radio reste ouverte sur la carte de la campagne.
      </p>

      <div v-if="!isLive" class="flex items-center gap-2">
        <button
          type="button"
          class="btn-primary"
          :disabled="!serverName || state === 'connecting'"
          data-test="live-connect"
          @click="live.connect(serverName)"
        >
          <i class="fa-solid fa-plug mr-1"></i>{{ state === 'connecting' ? 'Connexion...' : 'Se connecter' }}
        </button>
        <span v-if="server" class="text-sm text-gray-500">{{ server.label }} (SRS {{ server.srs_port }})</span>
      </div>

      <RadioTuning :live="live" :voices="voices" />
    </template>
  </section>
</template>

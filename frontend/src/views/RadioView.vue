<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import axios from 'axios'
import { getRadioServers } from '@/api/radio'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import RadioLive from '@/components/radio/RadioLive.vue'
import RadioMessageForm from '@/components/radio/RadioMessageForm.vue'
import { useSharedLiveRadio } from '@/composables/useSharedLiveRadio'
import { useAuthStore } from '@/stores/auth'
import type { RadioServer, RadioVoice } from '@/types/radio'

const auth = useAuthStore()
const route = useRoute()

// Same words as the backend's 403: a banned user is not told why
const NO_ACCESS = "Vous n'avez pas accès à la radio."

const servers = ref<RadioServer[]>([])
// The backend's list; '' = the gateway's default voice (French)
const voices = ref<RadioVoice[]>([])
const loading = ref(true)
// Set when the page cannot offer the form: feature not configured, bot down...
const unavailable = ref<string | null>(null)
const serverName = ref('')

function detailOf(e: unknown, fallback: string): string {
  const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
  return typeof detail === 'string' ? detail : fallback
}

onMounted(async () => {
  // No right to send (no role, listen-only, or banned): the page is the send form; a listener hears the radio from the
  // campaign map's radio tool
  if (auth.user && !auth.canSendRadio) {
    unavailable.value = NO_ACCESS
    loading.value = false
    return
  }
  try {
    const found = await getRadioServers()
    servers.value = found.servers
    voices.value = found.voices
    const known = (name: unknown): name is string => typeof name === 'string' && servers.value.some((s) => s.name === name)
    // The server the live radio already listens to (coming from a campaign map) first, so it stays connected; then
    // `?server=<DCS server name>` (the servers page's radio button); an unknown name is ignored
    const listened = useSharedLiveRadio().server.value
    const asked = route.query.server
    if (known(listened)) serverName.value = listened
    else if (known(asked)) serverName.value = asked
    else if (servers.value.length === 1) serverName.value = servers.value[0].name
  } catch (e) {
    unavailable.value = detailOf(e, 'La radio est indisponible pour le moment.')
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div>
    <AppBreadcrumb />
    <h1 class="text-2xl font-bold mb-2"><i class="fa-solid fa-tower-broadcast mr-1"></i>Message radio</h1>
    <p class="text-gray-600 mb-6 text-sm">
      Le texte est lu par une voix de synthèse sur les fréquences choisies du serveur SRS du serveur DCS. Chaque
      message est journalisé avec son auteur.
    </p>

    <div v-if="loading" class="text-gray-500">Chargement...</div>
    <div v-else-if="unavailable" class="card text-red-700 bg-red-50" data-test="unavailable">{{ unavailable }}</div>
    <div v-else-if="servers.length === 0" class="card text-center py-8 text-gray-500" data-test="no-server">
      Aucun serveur DCS démarré avec un serveur SRS connu.
    </div>
    <div v-else class="card max-w-2xl">
      <RadioMessageForm v-model:server-name="serverName" :servers="servers" :voices="voices" />
    </div>

    <RadioLive v-if="!loading && !unavailable && servers.length > 0" :servers="servers" :server-name="serverName" :voices="voices" />
  </div>
</template>

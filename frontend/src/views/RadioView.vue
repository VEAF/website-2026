<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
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

const servers = ref<RadioServer[]>([])
// the servers the user may speak on: the form's choice; the live radio offers every server listed
const sendServers = computed(() => servers.value.filter((s) => s.transmit !== false))
// a private server was left out: the user is neither cadet nor member, invited to join the VEAF
const join = ref(false)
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
  // A visitor: the page invites them to sign up, as the campaign map does
  if (!auth.user) {
    loading.value = false
    return
  }
  try {
    const found = await getRadioServers()
    servers.value = found.servers
    voices.value = found.voices
    join.value = found.join === 'join'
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
    <AppBreadcrumb own-title />
    <div class="card mb-6">
      <h1 class="text-2xl font-bold mb-2"><i class="fa-solid fa-tower-broadcast mr-1"></i>Message radio</h1>
      <p class="text-gray-600 text-sm">
        Le texte est lu par une voix de synthèse sur les fréquences choisies du serveur SRS du serveur DCS. Chaque
        message est journalisé avec son auteur.
      </p>
    </div>

    <div v-if="loading" class="text-gray-500">Chargement...</div>
    <div v-else-if="!auth.user" class="card text-center py-8 text-gray-700" data-test="register">
      La radio des serveurs publics est ouverte aux comptes du site.
      <RouterLink :to="{ name: 'register' }" class="text-veaf-600 underline">Inscrivez-vous sur le site</RouterLink>
      ou <RouterLink :to="{ name: 'login', query: { redirect: '/radio' } }" class="text-veaf-600 underline">connectez-vous</RouterLink>.
    </div>
    <div v-else-if="unavailable" class="card text-red-700 bg-red-50" data-test="unavailable">{{ unavailable }}</div>
    <div v-else-if="servers.length === 0" class="card text-center py-8 text-gray-500" data-test="no-server">
      Aucun serveur DCS démarré avec un serveur SRS connu.
    </div>
    <div v-else-if="sendServers.length > 0" class="card max-w-2xl">
      <RadioMessageForm v-model:server-name="serverName" :servers="sendServers" :voices="voices" />
    </div>
    <!-- the private servers: an anonymous visitor is left out of them too, and signing up alone gives nothing there -->
    <p v-if="join || (!loading && !auth.user)" class="mt-3 text-sm text-gray-600" data-test="join">
      Les serveurs privés sont réservés aux membres et cadets VEAF :
      <RouterLink :to="{ name: 'discord-voice' }" class="text-veaf-600 underline">Rejoignez la VEAF</RouterLink>.
    </p>

    <RadioLive v-if="!loading && !unavailable && servers.length > 0" :servers="servers" :server-name="serverName" :voices="voices" />
  </div>
</template>

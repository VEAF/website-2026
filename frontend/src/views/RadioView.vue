<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import axios from 'axios'
import { getRadioServers, sendRadioMessage } from '@/api/radio'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import RadioLive from '@/components/radio/RadioLive.vue'
import { useToast } from '@/composables/useToast'
import { useAuthStore } from '@/stores/auth'
import type { GuardChoice, Modulation, RadioServer, RadioVoice } from '@/types/radio'

const toast = useToast()
const auth = useAuthStore()
const route = useRoute()

// Same bounds as the backend and the SRS gateway
const MAX_TEXT = 1000
const MAX_FREQUENCIES = 10

const coalitions = [
  { value: 0, label: 'Tous (neutre)' },
  { value: 1, label: 'Rouge' },
  { value: 2, label: 'Bleu' },
] as const

// Guard frequencies (AM), heard by every radio that watches the guard: admins only, the backend checks the same
const guardChoices: { value: GuardChoice; label: string }[] = [
  { value: 'uhf', label: 'UHF (243.000 AM)' },
  { value: 'vhf', label: 'VHF (121.500 AM)' },
  { value: 'both', label: 'UHF et VHF' },
]

// Same words as the backend's 403: a banned user is not told why
const NO_ACCESS = "Vous n'avez pas accès à la radio."

const servers = ref<RadioServer[]>([])
// The backend's list; '' = the gateway's default voice (French)
const voices = ref<RadioVoice[]>([])
const loading = ref(true)
// Set when the page cannot offer the form: feature not configured, bot down...
const unavailable = ref<string | null>(null)
const sending = ref(false)

const serverName = ref('')
const frequencies = ref<{ mhz: number | null; modulation: Modulation }[]>([{ mhz: null, modulation: 'AM' }])
const coalition = ref<0 | 1 | 2>(0)
const text = ref('')
const voice = ref('')
const guardOn = ref(false)
const guard = ref<GuardChoice>('uhf')

const canSend = computed(
  () =>
    !sending.value &&
    !!serverName.value &&
    text.value.trim().length > 0 &&
    frequencies.value.every((f) => typeof f.mhz === 'number' && f.mhz > 0 && f.mhz <= 10000),
)

function detailOf(e: unknown, fallback: string): string {
  const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
  return typeof detail === 'string' ? detail : fallback
}

function addFrequency() {
  if (frequencies.value.length < MAX_FREQUENCIES) frequencies.value.push({ mhz: null, modulation: 'AM' })
}

function removeFrequency(index: number) {
  if (frequencies.value.length > 1) frequencies.value.splice(index, 1)
}

async function send() {
  if (!canSend.value) return
  sending.value = true
  try {
    const sent = await sendRadioMessage({
      server_name: serverName.value,
      frequencies: frequencies.value.map((f) => ({ mhz: f.mhz as number, modulation: f.modulation })),
      coalition: coalition.value,
      text: text.value.trim(),
      voice: voice.value || null,
      guard: auth.isAdmin && guardOn.value ? guard.value : null,
    })
    const ahead = sent.queued ? ` (${sent.queued} message(s) avant lui sur ces fréquences)` : ''
    toast.success(`Message envoyé à la passerelle SRS${ahead}`)
    text.value = ''
  } catch (e) {
    toast.error(detailOf(e, "Le message n'a pas pu être envoyé"))
  } finally {
    sending.value = false
  }
}

onMounted(async () => {
  // No role, or banned: the backend would answer the same 403
  if (auth.user && !auth.canSendRadio) {
    unavailable.value = NO_ACCESS
    loading.value = false
    return
  }
  try {
    const found = await getRadioServers()
    servers.value = found.servers
    voices.value = found.voices
    // `?server=<DCS server name>` (the servers page's radio button) picks it; an unknown name is ignored
    const asked = route.query.server
    if (typeof asked === 'string' && servers.value.some((s) => s.name === asked)) serverName.value = asked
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
    <form v-else class="card space-y-4 max-w-2xl" data-test="radio-form" @submit.prevent="send">
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1" for="radio-server">Serveur DCS</label>
        <select id="radio-server" v-model="serverName" class="input" required>
          <option value="" disabled>Choisir un serveur</option>
          <option v-for="s in servers" :key="s.name" :value="s.name">{{ s.label }} (SRS {{ s.srs_port }})</option>
        </select>
      </div>

      <div>
        <span class="block text-sm font-medium text-gray-700 mb-1">Fréquences (MHz)</span>
        <div v-for="(f, i) in frequencies" :key="i" class="flex items-center gap-2 mb-2" data-test="frequency">
          <input
            v-model.number="f.mhz"
            type="number"
            step="0.001"
            min="0.001"
            max="10000"
            required
            class="input w-40"
            placeholder="251.000"
            :aria-label="`Fréquence ${i + 1}`"
          />
          <select v-model="f.modulation" class="input w-24" :aria-label="`Modulation ${i + 1}`">
            <option value="AM">AM</option>
            <option value="FM">FM</option>
          </select>
          <button
            v-if="frequencies.length > 1"
            type="button"
            class="text-red-600 hover:text-red-800 text-sm"
            title="Retirer cette fréquence"
            @click="removeFrequency(i)"
          >
            <i class="fa-solid fa-trash"></i>
          </button>
        </div>
        <button
          v-if="frequencies.length < MAX_FREQUENCIES"
          type="button"
          class="btn-secondary text-sm"
          data-test="add-frequency"
          @click="addFrequency"
        >
          <i class="fa-solid fa-plus mr-1"></i>Ajouter une fréquence
        </button>
      </div>

      <div v-if="auth.isAdmin" data-test="guard">
        <label class="inline-flex items-center gap-2 text-sm font-medium text-gray-700">
          <input v-model="guardOn" type="checkbox" data-test="guard-on" />
          Émettre aussi sur la garde
        </label>
        <div v-if="guardOn" class="mt-2 flex flex-wrap gap-4 text-sm">
          <label v-for="g in guardChoices" :key="g.value" class="inline-flex items-center gap-1">
            <input v-model="guard" type="radio" name="radio-guard" :value="g.value" :data-test="`guard-${g.value}`" />
            {{ g.label }}
          </label>
        </div>
        <p class="text-xs text-gray-500 mt-1">
          Tout récepteur qui veille la garde entend le message (en rouge dans SRS). Réservé aux administrateurs.
        </p>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1" for="radio-coalition">Coalition</label>
        <select id="radio-coalition" v-model.number="coalition" class="input w-48">
          <option v-for="c in coalitions" :key="c.value" :value="c.value">{{ c.label }}</option>
        </select>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1" for="radio-text">Texte</label>
        <textarea id="radio-text" v-model="text" class="input" rows="4" :maxlength="MAX_TEXT" required></textarea>
        <p class="text-xs text-gray-500 mt-1">{{ text.length }} / {{ MAX_TEXT }} caractères</p>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1" for="radio-voice">Voix</label>
        <select id="radio-voice" v-model="voice" class="input w-72">
          <option value="">Voix par défaut (française)</option>
          <option v-for="v in voices" :key="v.id" :value="v.id">{{ v.label }}</option>
        </select>
      </div>

      <div class="flex justify-end">
        <button type="submit" class="btn-primary" :disabled="!canSend" data-test="send">
          <i class="fa-solid fa-paper-plane mr-1"></i>{{ sending ? 'Envoi...' : 'Envoyer' }}
        </button>
      </div>
    </form>

    <RadioLive v-if="!loading && !unavailable && servers.length > 0" :servers="servers" :server-name="serverName" />
  </div>
</template>

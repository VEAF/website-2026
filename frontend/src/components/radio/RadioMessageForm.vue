<script setup lang="ts">
// The text-to-speech message form: a text read by a synthetic voice on chosen frequencies of a server's SRS. Used by
// the radio page and by the campaign map's radio tool, where the server is the campaign's (`lockServer`).
import { computed, ref } from 'vue'
import axios from 'axios'
import { sendRadioMessage } from '@/api/radio'
import { useToast } from '@/composables/useToast'
import { useAuthStore } from '@/stores/auth'
import type { GuardChoice, Modulation, RadioServer, RadioVoice } from '@/types/radio'

const props = defineProps<{ servers: RadioServer[]; voices: RadioVoice[]; lockServer?: boolean }>()
const serverName = defineModel<string>('serverName', { required: true })

const toast = useToast()
const auth = useAuthStore()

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

const sending = ref(false)
const frequencies = ref<{ mhz: number | null; modulation: Modulation }[]>([{ mhz: null, modulation: 'AM' }])
const coalition = ref<0 | 1 | 2>(0)
const text = ref('')
const voice = ref('')
const guardOn = ref(false)
const guard = ref<GuardChoice>('uhf')

const lockedServer = computed(() => props.servers.find((s) => s.name === serverName.value))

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
</script>

<template>
  <form class="space-y-4" data-test="radio-form" @submit.prevent="send">
    <div v-if="!lockServer">
      <label class="block text-sm font-medium text-gray-700 mb-1" for="radio-server">Serveur DCS</label>
      <select data-1p-ignore autocomplete="off" id="radio-server" v-model="serverName" class="input" required>
        <option value="" disabled>Choisir un serveur</option>
        <option v-for="s in servers" :key="s.name" :value="s.name">{{ s.label }} (SRS {{ s.srs_port }})</option>
      </select>
    </div>
    <p v-else-if="lockedServer" class="text-sm text-gray-600" data-test="locked-server">
      Serveur : {{ lockedServer.label }} (SRS {{ lockedServer.srs_port }})
    </p>

    <div>
      <span class="block text-sm font-medium text-gray-700 mb-1">Fréquences (MHz)</span>
      <div v-for="(f, i) in frequencies" :key="i" class="flex items-center gap-2 mb-2" data-test="frequency">
        <input data-1p-ignore autocomplete="off"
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
        <select data-1p-ignore autocomplete="off" v-model="f.modulation" class="input w-24" :aria-label="`Modulation ${i + 1}`">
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
        <input data-1p-ignore autocomplete="off" v-model="guardOn" type="checkbox" data-test="guard-on" />
        Émettre aussi sur la garde
      </label>
      <div v-if="guardOn" class="mt-2 flex flex-wrap gap-4 text-sm">
        <label v-for="g in guardChoices" :key="g.value" class="inline-flex items-center gap-1">
          <input data-1p-ignore autocomplete="off" v-model="guard" type="radio" name="radio-guard" :value="g.value" :data-test="`guard-${g.value}`" />
          {{ g.label }}
        </label>
      </div>
      <p class="text-xs text-gray-500 mt-1">
        Tout récepteur qui veille la garde entend le message (en rouge dans SRS). Réservé aux administrateurs.
      </p>
    </div>

    <div>
      <label class="block text-sm font-medium text-gray-700 mb-1" for="radio-coalition">Coalition</label>
      <select data-1p-ignore autocomplete="off" id="radio-coalition" v-model.number="coalition" class="input w-48">
        <option v-for="c in coalitions" :key="c.value" :value="c.value">{{ c.label }}</option>
      </select>
    </div>

    <div>
      <label class="block text-sm font-medium text-gray-700 mb-1" for="radio-text">Texte</label>
      <textarea data-1p-ignore autocomplete="off" id="radio-text" v-model="text" class="input" rows="4" :maxlength="MAX_TEXT" required></textarea>
      <p class="text-xs text-gray-500 mt-1">{{ text.length }} / {{ MAX_TEXT }} caractères</p>
    </div>

    <div>
      <label class="block text-sm font-medium text-gray-700 mb-1" for="radio-voice">Voix</label>
      <select data-1p-ignore autocomplete="off" id="radio-voice" v-model="voice" class="input w-72 max-w-full">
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
</template>

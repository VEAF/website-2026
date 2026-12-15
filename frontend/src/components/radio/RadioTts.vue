<script setup lang="ts">
// The text-to-speech message of one live radio: a text read by a synthetic voice on that radio's frequency and
// modulation, for the coalition the live radio listens to. The radio page keeps its full form (several frequencies,
// the guard); this one sits under a radio's "Synthèse" button.
import { computed, ref } from 'vue'
import axios from 'axios'
import { sendRadioMessage } from '@/api/radio'
import { useToast } from '@/composables/useToast'
import type { Modulation, RadioVoice } from '@/types/radio'

const props = defineProps<{
  serverName: string
  coalition: 0 | 1 | 2
  freq: number | null
  modulation: Modulation
  voices: RadioVoice[]
  // "Radio 2", for the field's label
  label: string
  // Why the message cannot go now (settings not applied, as for "Parler"), or null
  problem?: string | null
}>()
const emit = defineEmits<{ sent: [] }>()

const toast = useToast()

// Same bounds as the backend and the SRS gateway
const MAX_TEXT = 1000

const text = ref('')
const voice = ref('')
const sending = ref(false)

const validFreq = computed(() => typeof props.freq === 'number' && props.freq > 0 && props.freq <= 10000)
const canSend = computed(
  () => !sending.value && !props.problem && validFreq.value && text.value.trim().length > 0,
)

async function send() {
  if (!canSend.value) return
  sending.value = true
  try {
    const sent = await sendRadioMessage({
      server_name: props.serverName,
      frequencies: [{ mhz: props.freq as number, modulation: props.modulation }],
      coalition: props.coalition,
      text: text.value.trim(),
      voice: voice.value || null,
    })
    const ahead = sent.queued ? ` (${sent.queued} message(s) avant lui sur cette fréquence)` : ''
    toast.success(`Message envoyé sur ${(props.freq as number).toFixed(3)} ${props.modulation}${ahead}`)
    text.value = ''
    emit('sent')
  } catch (e) {
    const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
    toast.error(typeof detail === 'string' ? detail : "Le message n'a pas pu être envoyé")
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <form class="space-y-1.5 rounded-sm bg-gray-50 p-2" data-test="radio-tts" @submit.prevent="send">
    <p class="text-xs text-gray-600">
      Synthèse vocale sur
      <strong>{{ validFreq ? `${(freq as number).toFixed(3)} ${modulation}` : '(fréquence invalide)' }}</strong>
    </p>
    <p v-if="problem" class="text-xs text-amber-800" data-test="tts-problem">{{ problem }}</p>
    <textarea
      v-model="text"
      data-1p-ignore
      autocomplete="off"
      class="input text-sm"
      rows="2"
      :maxlength="MAX_TEXT"
      :aria-label="`Texte lu sur la ${label}`"
      placeholder="Texte lu par la voix de synthèse"
      data-test="tts-text"
      @keydown.enter.ctrl.prevent="send"
    ></textarea>
    <div class="flex items-center gap-1.5">
      <select
        v-model="voice"
        data-1p-ignore
        autocomplete="off"
        class="input min-w-0 flex-1 text-xs"
        :aria-label="`Voix de la synthèse sur la ${label}`"
        data-test="tts-voice"
      >
        <option value="" title="Voix par défaut (française)">Voix française</option>
        <option v-for="v in voices" :key="v.id" :value="v.id">{{ v.label }}</option>
      </select>
      <button
        type="submit"
        class="btn-primary shrink-0 text-xs"
        :disabled="!canSend"
        :title="problem ?? undefined"
        data-test="tts-send"
      >
        <i class="fa-solid fa-paper-plane mr-1"></i>{{ sending ? 'Envoi...' : 'Envoyer' }}
      </button>
    </div>
  </form>
</template>

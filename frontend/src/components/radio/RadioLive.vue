<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useLiveRadio } from '@/composables/useLiveRadio'
import { liveRadioSupported } from '@/utils/liveRadio'
import type { RadioServer } from '@/types/radio'

const props = defineProps<{ servers: RadioServer[]; serverName: string }>()

const supported = liveRadioSupported()
const live = useLiveRadio()
const {
  state,
  error,
  hello,
  srsConnected,
  coalition,
  radios,
  tuned,
  txRadio,
  txDenied,
  tunedCoalition,
  server: liveServer,
  effects,
  agc,
} = live

const coalitions = [
  { value: 0, label: 'Neutre' },
  { value: 1, label: 'Rouge' },
  { value: 2, label: 'Bleu' },
] as const

// Space bar = push-to-talk on this radio
let keyRadio = 0

const server = computed(() => props.servers.find((s) => s.name === props.serverName))
// The server the open session listens to (the form may now show another)
const listened = computed(() => props.servers.find((s) => s.name === liveServer.value))
const isLive = computed(() => state.value === 'live')
// The page's settings differ from what the gateway applied
const dirty = computed(
  () =>
    tunedCoalition.value !== coalition.value ||
    tuned.value.length !== radios.length ||
    radios.some(
      (r, i) => Math.abs((r.freq_mhz ?? 0) - tuned.value[i].freq_mhz) > 0.0005 || r.modulation !== tuned.value[i].modulation,
    ),
)

function canTalk(i: number): boolean {
  if (!isLive.value || !hello.value?.transmit || dirty.value || i >= tuned.value.length) return false
  return hello.value.guard || !live.isGuard(radios[i].freq_mhz)
}

function talkTitle(i: number): string {
  if (!hello.value?.transmit) return "Vous n'avez pas le droit d'émettre"
  if (dirty.value) return "Appliquez d'abord les réglages"
  if (!hello.value.guard && live.isGuard(radios[i].freq_mhz)) return 'La garde est réservée aux administrateurs'
  return "Maintenir pour parler (ou la barre d'espace)"
}

function press(i: number) {
  if (!canTalk(i)) return
  keyRadio = i
  void live.startTx(i)
}

function release() {
  void live.stopTx()
}

// Typing in a field keeps the space bar; a slider or a list keeps push-to-talk
function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    !!target.closest('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]), textarea, [contenteditable]')
  )
}

// Another server picked in the form: the session does not follow, it closes
watch(
  () => props.serverName,
  (name) => {
    if (liveServer.value !== null && name !== liveServer.value) {
      live.disconnect()
      error.value = 'Serveur changé : connectez-vous pour écouter le nouveau.'
    }
  },
)

function onKeyDown(e: KeyboardEvent) {
  if (e.code !== 'Space' || e.repeat || typing(e.target) || !isLive.value) return
  e.preventDefault()
  press(keyRadio)
}

function onKeyUp(e: KeyboardEvent) {
  if (e.code !== 'Space' || typing(e.target)) return
  release()
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  // Leaving the tab while holding the key must not keep transmitting
  window.addEventListener('blur', release)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', release)
})
</script>

<template>
  <section class="card space-y-4 max-w-2xl mt-6" data-test="radio-live">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-xl font-bold"><i class="fa-solid fa-headset mr-1"></i>Radio en direct</h2>
      <span v-if="isLive" class="text-sm text-gray-600" data-test="callsign">
        <template v-if="listened">{{ listened.label }} (SRS {{ listened.srs_port }}) · </template>
        Indicatif : <strong>{{ hello?.callsign }}</strong>
      </span>
    </div>

    <p v-if="!supported" class="text-sm text-red-700 bg-red-50 p-2 rounded" data-test="unsupported">
      Ce navigateur ne sait pas lire la radio en direct. Utilisez un Chrome, Edge ou Firefox récent.
    </p>

    <template v-else>
      <p class="text-sm text-gray-600">
        Écoutez les fréquences du serveur SRS et parlez-y depuis le navigateur, en alternat. Les pilotes vous
        entendent sous votre indicatif.
      </p>

      <div class="flex flex-wrap gap-4 text-sm">
        <label
          class="inline-flex items-center gap-1"
          title="Filtres, souffle, tonalité FM et clics de début et de fin d'émission, comme dans le client SRS"
        >
          <input v-model="effects" type="checkbox" data-test="live-effects" />
          Effets radio
        </label>
        <label
          class="inline-flex items-center gap-1"
          title="Ramène chaque voix à un niveau régulier, comme le client SRS"
        >
          <input v-model="agc" type="checkbox" data-test="live-agc" />
          Gain automatique
        </label>
      </div>

      <div v-if="error" class="text-sm text-red-700 bg-red-50 p-2 rounded" data-test="live-error">{{ error }}</div>
      <div v-if="isLive && !srsConnected" class="text-sm text-amber-800 bg-amber-50 p-2 rounded" data-test="srs-down">
        La passerelle n'est pas connectée au serveur SRS pour le moment.
      </div>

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

      <template v-else>
        <div class="flex items-center gap-2">
          <label class="text-sm font-medium text-gray-700" for="live-coalition">Coalition</label>
          <select id="live-coalition" v-model.number="coalition" class="input w-32">
            <option v-for="c in coalitions" :key="c.value" :value="c.value">{{ c.label }}</option>
          </select>
        </div>

        <div
          v-for="(r, i) in radios"
          :key="i"
          class="border rounded p-2 space-y-2"
          :class="r.speaking ? 'border-green-500 bg-green-50' : 'border-gray-200'"
          data-test="live-radio"
        >
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-sm font-medium w-14">Radio {{ i + 1 }}</span>
            <input
              v-model.number="r.freq_mhz"
              type="number"
              step="0.001"
              min="0.001"
              max="10000"
              class="input w-32"
              placeholder="251.000"
              :aria-label="`Fréquence de la radio ${i + 1}`"
            />
            <select v-model="r.modulation" class="input w-20" :aria-label="`Modulation de la radio ${i + 1}`">
              <option value="AM">AM</option>
              <option value="FM">FM</option>
            </select>
            <button
              type="button"
              class="btn-secondary text-sm select-none"
              :class="txRadio === i ? '!bg-red-600 !text-white' : ''"
              :disabled="!canTalk(i)"
              :title="talkTitle(i)"
              :data-test="`talk-${i}`"
              @pointerdown.prevent="press(i)"
              @pointerup="release"
              @pointerleave="release"
              @pointercancel="release"
            >
              <i class="fa-solid fa-microphone mr-1"></i>{{ txRadio === i ? 'En émission' : 'Parler' }}
            </button>
            <button
              v-if="radios.length > 1"
              type="button"
              class="text-red-600 hover:text-red-800 text-sm"
              title="Retirer cette radio"
              @click="live.removeRadio(i)"
            >
              <i class="fa-solid fa-trash"></i>
            </button>
          </div>
          <div class="flex flex-wrap items-center gap-4 text-sm">
            <label class="inline-flex items-center gap-1">
              Volume
              <input
                v-model.number="r.volume"
                type="range"
                min="0"
                max="1"
                step="0.05"
                :aria-label="`Volume de la radio ${i + 1}`"
                @input="live.applyOutputs()"
              />
            </label>
            <label class="inline-flex items-center gap-1">
              G
              <input
                v-model.number="r.pan"
                type="range"
                min="-1"
                max="1"
                step="0.5"
                :aria-label="`Position gauche-droite de la radio ${i + 1}`"
                @input="live.applyOutputs()"
              />
              D
            </label>
            <span v-if="r.speaking" class="text-green-700 font-medium" :data-test="`speaking-${i}`">
              <i class="fa-solid fa-volume-high mr-1"></i>{{ r.speaking }}
            </span>
          </div>
        </div>

        <p v-if="txDenied" class="text-sm text-red-700" data-test="tx-denied">{{ txDenied }}</p>

        <div class="flex flex-wrap justify-between gap-2">
          <div class="flex gap-2">
            <button
              v-if="radios.length < (hello?.max_radios ?? 10)"
              type="button"
              class="btn-secondary text-sm"
              data-test="live-add"
              @click="live.addRadio()"
            >
              <i class="fa-solid fa-plus mr-1"></i>Ajouter une radio
            </button>
            <button
              type="button"
              class="btn-primary text-sm"
              :disabled="!dirty || txRadio !== null"
              data-test="live-tune"
              @click="live.tune()"
            >
              <i class="fa-solid fa-sliders mr-1"></i>Appliquer
            </button>
          </div>
          <button type="button" class="btn-secondary text-sm" data-test="live-disconnect" @click="live.disconnect()">
            <i class="fa-solid fa-power-off mr-1"></i>Se déconnecter
          </button>
        </div>
        <p class="text-xs text-gray-500">
          Barre d'espace : parler sur la dernière radio utilisée. Émission limitée à {{ hello?.max_tx_s }} s.
        </p>
      </template>
    </template>
  </section>
</template>

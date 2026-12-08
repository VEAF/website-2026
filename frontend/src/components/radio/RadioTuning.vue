<script setup lang="ts">
// The settings of the live radio once connected: coalition, the SRS pilots (follow one, find him on the map), the
// radios (frequency, the mission's channels and the airfields in one list, guard, simultaneous transmission, volume,
// a text-to-speech message on its frequency), the push-to-talk key. Shown by the radio page and by the campaign
// map's radio tool, on the same shared engine. The radios sit side by side as long as the width allows.
import { computed, ref, watch } from 'vue'
import RadioTts from '@/components/radio/RadioTts.vue'
import { OLD_GATEWAY, keyLabel } from '@/composables/useLiveRadio'
import { talkProblem } from '@/composables/useRadioHotkeys'
import type { LiveRadio } from '@/composables/useSharedLiveRadio'
import type { Modulation, RadioPilot, RadioVoice } from '@/types/radio'
import { channelAt, channelsFor, groupChannels } from '@/utils/radioChannels'

const props = withDefaults(
  defineProps<{
    live: LiveRadio
    // The voices of the text-to-speech messages; the "Synthèse" button of each radio needs the server's name only
    voices?: RadioVoice[]
    // The SRS pilots flying an aircraft of the campaign map (their ids): a plane icon, and the "find him" button.
    // Null off the map (the radio page).
    onMap?: Set<string> | null
  }>(),
  { voices: () => [], onMap: null },
)
const emit = defineEmits<{ locate: [pilotId: string] }>()

const coalitions = [
  { value: 0, label: 'Neutre' },
  { value: 1, label: 'Rouge' },
  { value: 2, label: 'Bleu' },
] as const

const live = props.live
const {
  state,
  error,
  hello,
  srsConnected,
  coalition,
  radios,
  tuned,
  selected,
  txRadio,
  txMask,
  txOnGuard,
  txDenied,
  effects,
  agc,
  echo,
  dirty,
  pttKey,
  pttCapture,
  pilots,
  following,
  followLost,
  airbases,
  airbasesError,
  channels,
  channelsError,
} = live

const isLive = computed(() => state.value === 'live')
const ptt = computed(() => keyLabel(pttKey.value))

// The pilots, by side: blue, red, then the others (the gateway sorts them so already within a side)
const SIDE_ORDER: Record<number, number> = { 2: 0, 1: 1 }
const sortedPilots = computed(() =>
  [...pilots.value].sort((a, b) => (SIDE_ORDER[a.coalition] ?? 2) - (SIDE_ORDER[b.coalition] ?? 2)),
)
const followedName = computed(() => pilots.value.find((p) => p.id === following.value)?.name ?? 'ce pilote')

function coalitionDot(coalition: number): string {
  return coalition === 2 ? 'bg-blue-500' : coalition === 1 ? 'bg-red-500' : 'bg-gray-400'
}

function pilotLabel(p: RadioPilot): string {
  return p.unit && p.unit !== p.name ? `${p.name} (${p.unit})` : p.name
}

// The text-to-speech form open under one radio at most; it follows its radio when one before it is removed
const server = live.server
const ttsReady = computed(() => !!server.value)
const ttsOpen = ref<number | null>(null)
function removeRadio(i: number) {
  const before = radios.length
  live.removeRadio(i)
  // refused while transmitting
  if (radios.length === before) return
  if (ttsOpen.value === i) ttsOpen.value = null
  else if (ttsOpen.value !== null && ttsOpen.value > i) ttsOpen.value -= 1
}
watch(state, (s) => {
  if (s !== 'live') ttsOpen.value = null
})

function canTalk(i: number, onGuard = false): boolean {
  return isLive.value && talkProblem(live, i, onGuard) === null
}

function talkTitle(i: number): string {
  const others = radios.filter((r, j) => r.simul && j !== i).length
  const hint = others ? ` avec ${others} radio${others > 1 ? 's' : ''} en simultané` : ''
  return talkProblem(live, i) ?? `Maintenir pour parler${hint} (ou la touche ${ptt.value} si la radio est choisie)`
}

function guardTitle(i: number): string {
  const guard = tuned.value[i]?.guard_mhz
  return talkProblem(live, i, true) ?? `Maintenir pour parler sur la garde (${guard?.toFixed(3)})`
}

function guardLabel(i: number): string {
  const guard = live.guardFrequency(radios[i])
  return guard === null ? 'Garde' : `Garde ${guard.toFixed(1)}`
}

function press(i: number, onGuard = false) {
  if (canTalk(i, onGuard)) void live.startTx(i, onGuard)
}

function release() {
  void live.stopTx()
}

function transmitting(i: number): boolean {
  return txRadio.value !== null && (txMask.value & (1 << i)) !== 0
}

// The "Canal" list of each radio: the mission's channels of the coalition chosen, by heading, then the airfields'
// VHF (DCS's frequencies). Each entry a key, its frequency and modulation.
interface ChannelOption {
  key: string
  label: string
  freq: number
  modulation: Modulation
}
// The mission's channels of the coalition chosen: the list, the channel names and the "no channel" line read these
const sideChannels = computed(() => channelsFor(channels.value, coalition.value))
const channelGroups = computed(() => {
  const groups: { label: string; options: ChannelOption[] }[] = groupChannels(sideChannels.value).map((g) => ({
    label: g.label,
    options: g.channels.map((c, j) => ({
      key: `${g.kind}-${j}`,
      label: `${c.name} ${c.freq_mhz.toFixed(3)} ${c.modulation}`,
      freq: c.freq_mhz,
      modulation: c.modulation,
    })),
  }))
  const vhf = airbases.value.flatMap((a) =>
    a.vhf_mhz.map((mhz) => ({
      key: `dcs-${a.name}-${mhz}`,
      label: `${a.name} ${mhz.toFixed(3)}`,
      freq: mhz,
      modulation: 'AM' as Modulation,
    })),
  )
  if (vhf.length) groups.push({ label: 'Aérodromes (VHF de DCS)', options: vhf })
  return groups
})
const channelOptions = computed(() => new Map(channelGroups.value.flatMap((g) => g.options.map((o) => [o.key, o]))))

// The name of the coalition's channel a radio is on, "Manuel" for another frequency; nothing when the mission
// publishes no channel for that coalition
function channelLabel(i: number): string | null {
  if (!sideChannels.value.length) return null
  return channelAt(sideChannels.value, radios[i].freq_mhz, radios[i].modulation)?.name ?? 'Manuel'
}

// A channel picked from the list: the radio takes its frequency and modulation, then the list shows its title again;
// "Appliquer" sends it, as for a frequency typed by hand
function pickChannel(i: number, event: Event) {
  const select = event.target as HTMLSelectElement
  const option = channelOptions.value.get(select.value)
  select.value = ''
  if (!option) return
  radios[i].freq_mhz = option.freq
  radios[i].modulation = option.modulation
}
</script>

<template>
  <div class="space-y-3" data-test="radio-tuning">
    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
      <label
        class="inline-flex items-center gap-1"
        title="Filtres, souffle, tonalité FM et clics de début et de fin d'émission, comme dans le client SRS"
      >
        <input data-1p-ignore autocomplete="off" v-model="effects" type="checkbox" data-test="live-effects" />
        Effets radio
      </label>
      <label class="inline-flex items-center gap-1" title="Ramène chaque voix à un niveau régulier, comme le client SRS">
        <input data-1p-ignore autocomplete="off" v-model="agc" type="checkbox" data-test="live-agc" />
        Gain automatique
      </label>
      <label
        class="inline-flex items-center gap-1"
        title="Retire du micro le son des haut-parleurs. Inutile au casque ; coupée par défaut, comme dans SRS"
      >
        <input data-1p-ignore autocomplete="off" v-model="echo" type="checkbox" data-test="live-echo" />
        Annulation d'écho (haut-parleurs)
      </label>
      <label v-if="isLive" class="inline-flex items-center gap-1" for="live-coalition">
        <span class="font-medium text-gray-700">Coalition</span>
        <select data-1p-ignore autocomplete="off" id="live-coalition" v-model.number="coalition" class="input w-28 py-1">
          <option v-for="c in coalitions" :key="c.value" :value="c.value">{{ c.label }}</option>
        </select>
      </label>
    </div>

    <div v-if="error" class="text-sm text-red-700 bg-red-50 p-2 rounded" data-test="live-error">{{ error }}</div>
    <div v-if="isLive && !srsConnected" class="text-sm text-amber-800 bg-amber-50 p-2 rounded" data-test="srs-down">
      La passerelle n'est pas connectée au serveur SRS pour le moment.
    </div>
    <div v-if="isLive && !live.multiTx()" class="text-sm text-amber-800 bg-amber-50 p-2 rounded" data-test="old-gateway">
      {{ OLD_GATEWAY }} : une radio par émission, sans garde.
    </div>

    <template v-if="isLive">
      <div class="space-y-1" data-test="follow">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-sm font-medium text-gray-700">
            Pilotes dans SRS<template v-if="pilots.length"> ({{ pilots.length }})</template>
          </span>
          <button
            v-if="following !== null"
            type="button"
            class="btn-secondary py-0.5 text-xs"
            data-test="unfollow"
            @click="live.unfollow()"
          >
            <i class="fa-solid fa-link-slash mr-1"></i>Ne plus suivre
          </button>
        </div>
        <p v-if="!pilots.length" class="text-xs text-gray-500" data-test="no-pilot">Aucun pilote dans SRS.</p>
        <ul
          v-else
          class="max-h-36 overflow-y-auto rounded border border-gray-200 text-sm"
          :class="{ 'sm:columns-2 sm:gap-0': pilots.length > 6 }"
          data-test="pilot-list"
        >
          <li
            v-for="p in sortedPilots"
            :key="p.id"
            class="flex break-inside-avoid items-center gap-1.5 px-2 py-0.5"
            :class="following === p.id ? 'bg-veaf-50' : 'hover:bg-gray-50'"
            :data-test="`pilot-${p.id}`"
          >
            <span class="h-2 w-2 shrink-0 rounded-full" :class="coalitionDot(p.coalition)"></span>
            <span class="truncate font-medium" :title="pilotLabel(p)">{{ p.name }}</span>
            <i
              v-if="onMap?.has(p.id)"
              class="fa-solid fa-plane text-xs text-veaf-600"
              title="En vol sur la carte"
              :data-test="`on-map-${p.id}`"
            ></i>
            <span class="truncate text-xs text-gray-500">{{ p.unit }}</span>
            <span class="ml-auto flex shrink-0 items-center gap-0.5">
              <button
                v-if="onMap?.has(p.id)"
                type="button"
                class="pilot-action"
                title="Le retrouver sur la carte"
                :data-test="`locate-${p.id}`"
                @click="emit('locate', p.id)"
              >
                <i class="fa-solid fa-location-crosshairs"></i>
              </button>
              <button
                type="button"
                class="pilot-action"
                :class="{ '!text-veaf-700': following === p.id }"
                :title="following === p.id ? 'Ne plus suivre' : 'Suivre : les radios prennent ses fréquences'"
                :aria-pressed="following === p.id"
                :data-test="`follow-${p.id}`"
                @click="following === p.id ? live.unfollow() : live.follow(p.id)"
              >
                <i class="fa-solid" :class="following === p.id ? 'fa-link' : 'fa-headset'"></i>
              </button>
            </span>
          </li>
        </ul>
        <p v-if="following !== null" class="text-xs text-gray-500" data-test="following-hint">
          Les radios prennent les fréquences de {{ followedName }} et suivent ses changements. Changer une radio à la
          main arrête le suivi.
        </p>
        <p v-if="followLost" class="text-xs text-amber-800" data-test="follow-lost">{{ followLost }}</p>
      </div>

      <div class="radio-grid" data-test="radio-grid">
        <div
          v-for="(r, i) in radios"
          :key="i"
          class="min-w-0 space-y-1.5 rounded border p-2"
          :class="
            r.speaking
              ? r.speakingGuard
                ? 'border-red-500 bg-red-50'
                : 'border-green-500 bg-green-50'
              : selected === i
                ? 'border-veaf-400'
                : 'border-gray-200'
          "
          data-test="live-radio"
        >
          <div class="flex items-center gap-2">
            <label
              class="inline-flex shrink-0 items-center gap-1 text-sm font-medium"
              :title="`Radio de la touche ${ptt} (touche ${(i + 1) % 10})`"
            >
              <input data-1p-ignore autocomplete="off" v-model="selected" type="radio" name="live-selected" :value="i" :data-test="`select-${i}`" />
              Radio {{ i + 1 }}
            </label>
            <span
              v-if="channelLabel(i)"
              class="truncate text-xs"
              :class="channelLabel(i) === 'Manuel' ? 'text-gray-400' : 'font-medium text-veaf-700'"
              :data-test="`channel-${i}`"
              >{{ channelLabel(i) }}</span
            >
            <button
              v-if="radios.length > 1"
              type="button"
              class="ml-auto text-sm text-red-600 hover:text-red-800"
              title="Retirer cette radio"
              @click="removeRadio(i)"
            >
              <i class="fa-solid fa-trash"></i>
            </button>
          </div>
          <div class="flex items-center gap-1">
            <input data-1p-ignore autocomplete="off"
              v-model.number="r.freq_mhz"
              type="number"
              step="0.001"
              min="0.001"
              max="10000"
              class="input w-24 shrink-0 px-2 py-1"
              placeholder="251.000"
              :aria-label="`Fréquence de la radio ${i + 1}`"
            />
            <select data-1p-ignore autocomplete="off" v-model="r.modulation" class="input w-16 shrink-0 px-1 py-1" :aria-label="`Modulation de la radio ${i + 1}`">
              <option value="AM">AM</option>
              <option value="FM">FM</option>
            </select>
            <select data-1p-ignore autocomplete="off"
              v-if="channelGroups.length"
              class="input min-w-0 flex-1 px-1 py-1"
              :aria-label="`Canal de la radio ${i + 1}`"
              :data-test="`preset-${i}`"
              @change="pickChannel(i, $event)"
            >
              <option value="">Canal</option>
              <optgroup v-for="g in channelGroups" :key="g.label" :label="g.label">
                <option v-for="o in g.options" :key="o.key" :value="o.key">{{ o.label }}</option>
              </optgroup>
            </select>
          </div>
          <div class="flex flex-wrap items-center gap-1">
            <button
              type="button"
              class="btn-secondary select-none px-2 py-1 text-sm"
              :class="transmitting(i) && !txOnGuard ? '!bg-red-600 !text-white' : ''"
              :disabled="!canTalk(i)"
              :title="talkTitle(i)"
              :data-test="`talk-${i}`"
              @pointerdown.prevent="press(i)"
              @pointerup="release"
              @pointerleave="release"
              @pointercancel="release"
            >
              <i class="fa-solid fa-microphone mr-1"></i>{{ transmitting(i) && !txOnGuard ? 'En émission' : 'Parler' }}
            </button>
            <button
              v-if="r.guard && live.guardFrequency(r) !== null"
              type="button"
              class="btn-secondary select-none px-2 py-1 text-sm !text-red-700"
              :class="transmitting(i) && txOnGuard ? '!bg-red-600 !text-white' : ''"
              :disabled="!canTalk(i, true)"
              :title="guardTitle(i)"
              :data-test="`talk-guard-${i}`"
              @pointerdown.prevent="press(i, true)"
              @pointerup="release"
              @pointerleave="release"
              @pointercancel="release"
            >
              <i class="fa-solid fa-triangle-exclamation mr-1"></i>{{ guardLabel(i) }}
            </button>
            <button
              v-if="ttsReady"
              type="button"
              class="btn-secondary px-2 py-1 text-sm"
              :class="{ '!bg-veaf-100': ttsOpen === i }"
              :title="`Envoyer un message en synthèse vocale sur la fréquence de la radio ${i + 1}`"
              :aria-expanded="ttsOpen === i"
              :data-test="`tts-${i}`"
              @click="ttsOpen = ttsOpen === i ? null : i"
            >
              <i class="fa-solid fa-comment-dots mr-1"></i>Synthèse
            </button>
          </div>
          <RadioTts
            v-if="ttsReady && ttsOpen === i"
            :server-name="server as string"
            :coalition="coalition"
            :freq="r.freq_mhz"
            :modulation="r.modulation"
            :voices="voices"
            :label="`radio ${i + 1}`"
          />
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <label
              class="inline-flex items-center gap-1"
              :class="live.guardFrequency(r) === null ? 'text-gray-400' : 'text-red-700'"
              :title="
                live.guardFrequency(r) === null
                  ? 'Pas de veille de la garde en FM (comme les radios FM de SRS)'
                  : !live.multiTx()
                    ? OLD_GATEWAY
                    : `Écouter aussi la garde ${live.guardFrequency(r)?.toFixed(1)}, affichée en rouge (comme SRS)`
              "
            >
              <input data-1p-ignore autocomplete="off"
                v-model="r.guard"
                type="checkbox"
                :disabled="live.guardFrequency(r) === null || !live.multiTx()"
                :data-test="`guard-${i}`"
              />
              Veille garde
            </label>
            <label
              class="inline-flex items-center gap-1"
              :title="
                live.canSimul(i)
                  ? 'Émettre aussi sur cette radio quand une autre parle (émission simultanée de SRS)'
                  : !live.multiTx()
                    ? OLD_GATEWAY
                    : `${(hello?.max_tx_frequencies ?? 4) - 1} radios en simultané au plus`
              "
            >
              <input data-1p-ignore autocomplete="off" v-model="r.simul" type="checkbox" :disabled="!live.canSimul(i)" :data-test="`simul-${i}`" />
              Simultané
            </label>
          </div>
          <div class="flex items-center gap-1 text-xs">
            <i class="fa-solid fa-volume-low text-gray-400" title="Volume"></i>
            <input data-1p-ignore autocomplete="off"
              v-model.number="r.volume"
              type="range"
              min="0"
              max="1"
              step="0.05"
              class="min-w-0 flex-1"
              :aria-label="`Volume de la radio ${i + 1}`"
              @input="live.applyOutputs()"
            />
            <span class="ml-1 text-gray-500">G</span>
            <input data-1p-ignore autocomplete="off"
              v-model.number="r.pan"
              type="range"
              min="-1"
              max="1"
              step="0.5"
              class="w-14 shrink-0"
              :aria-label="`Position gauche-droite de la radio ${i + 1}`"
              @input="live.applyOutputs()"
            />
            <span class="text-gray-500">D</span>
          </div>
          <div
            v-if="r.speaking"
            class="truncate text-xs font-medium"
            :class="r.speakingGuard ? 'text-red-700' : 'text-green-700'"
            :data-test="`speaking-${i}`"
          >
            <i class="fa-solid fa-volume-high mr-1"></i>{{ r.speaking
            }}<template v-if="r.speakingGuard"> (garde)</template>
          </div>
        </div>
      </div>

      <p v-if="channelsError" class="text-xs text-gray-500" data-test="channels-error">{{ channelsError }}</p>
      <p v-else-if="!sideChannels.length" class="text-xs text-gray-500" data-test="no-channels">
        {{
          channels.length
            ? 'Pas de canaux publiés pour cette coalition par cette mission'
            : 'Pas de canaux publiés par cette mission'
        }}
        : fréquences à la main, ou aérodromes (VHF de DCS).
      </p>
      <p v-if="airbasesError" class="text-xs text-gray-500" data-test="airbases-error">{{ airbasesError }}</p>
      <p v-if="txDenied" class="text-sm text-red-700" data-test="tx-denied">{{ txDenied }}</p>

      <div class="flex flex-wrap items-center gap-2">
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
        <span class="flex items-center gap-1 text-sm" data-test="ptt">
          <span class="text-gray-700">Touche pour parler :</span>
          <kbd class="rounded border border-gray-300 bg-gray-50 px-1.5 font-mono text-xs" data-test="ptt-key">{{ ptt }}</kbd>
          <button
            type="button"
            class="btn-secondary py-0.5 text-xs"
            :class="pttCapture ? '!bg-veaf-100' : ''"
            data-test="ptt-change"
            @click="pttCapture = !pttCapture"
          >
            {{ pttCapture ? 'Appuyez sur une touche (Échap : annuler)' : 'Changer' }}
          </button>
        </span>
        <button type="button" class="btn-secondary ml-auto text-sm" data-test="live-disconnect" @click="live.disconnect()">
          <i class="fa-solid fa-power-off mr-1"></i>Se déconnecter
        </button>
      </div>
      <p class="text-xs text-gray-500">
        Touche {{ ptt }} : parler sur la radio choisie et sur les radios en simultané, même panneau fermé. Touches 1 à
        0 : choisir la radio 1 à 10. Sans effet pendant la saisie dans un champ. Émission limitée à
        {{ hello?.max_tx_s }} s.
      </p>
    </template>
  </div>
</template>

<style scoped>
/* the radios side by side as long as the width allows, stacked on a narrow screen */
.radio-grid {
  display: grid;
  gap: 0.5rem;
  grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
}
.pilot-action {
  @apply flex h-6 w-6 items-center justify-center rounded text-xs text-gray-400 hover:bg-gray-200 hover:text-gray-800;
}
</style>

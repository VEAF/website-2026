<script setup lang="ts">
// The settings of the live radio once connected: coalition, the pilot followed, the radios (frequency, the
// mission's channels and the airfields in one list, guard, simultaneous transmission, volume, a text-to-speech
// message on its frequency), the push-to-talk key. Shown by the radio page and by the campaign
// map's radio tool, on the same shared engine. The radios sit side by side as long as the width allows.
import { computed, ref, watch } from 'vue'
import RadioTts from '@/components/radio/RadioTts.vue'
import { OLD_GATEWAY, keyLabel } from '@/composables/useLiveRadio'
import { NOT_APPLIED, talkProblem } from '@/composables/useRadioHotkeys'
import type { LiveRadio } from '@/composables/useSharedLiveRadio'
import type { Modulation, RadioPilot, RadioVoice } from '@/types/radio'
import { channelAt, channelsFor, groupChannels } from '@/utils/radioChannels'
import { RADIO_COLOURS, radioColour } from '@/utils/radioColours'

const props = withDefaults(
  defineProps<{
    live: LiveRadio
    // The voices of the text-to-speech messages; the "Synthèse" button of each radio needs the server's name only
    voices?: RadioVoice[]
  }>(),
  { voices: () => [] },
)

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
  radioPttKeys,
  pttCaptureRadio,
  radioColours,
  pilots,
  following,
  followLost,
  airbases,
  airbasesError,
  channels,
  channelsError,
} = live

const isLive = computed(() => state.value === 'live')

// --- one colour per radio (FEAT-SITAC-CARD-CONTENT 03): the palette opens under the radio whose swatch was clicked
const colourOpen = ref<number | null>(null)
const colourOf = (i: number) => radioColour(radioColours.value[i])
function pickColour(i: number, id: string) {
  live.setRadioColour(i, id)
  colourOpen.value = null
}
// a receiving radio's frame and speaker line, in its colour (red on the guard, by the classes)
function receivingStyle(i: number) {
  const r = radios[i]
  if (!r.speaking || r.speakingGuard) return {}
  const hex = colourOf(i).hex
  return { borderColor: hex, backgroundColor: `color-mix(in srgb, ${hex} 10%, white)` }
}
function speakerStyle(i: number) {
  return radios[i].speakingGuard ? {} : { color: `color-mix(in srgb, ${colourOf(i).hex} 70%, black)` }
}
const ptt = computed(() => keyLabel(pttKey.value))
// a radio's own push-to-talk key (FEAT-WEB-RADIO-PTT-PER-RADIO), by name; null when it has none
function radioKey(i: number): string | null {
  const code = radioPttKeys.value[i]
  return code ? keyLabel(code) : null
}
// Choosing a radio's key: the next key pressed (the radio's keyboard takes it); a second click gives it up
function chooseRadioKey(i: number) {
  pttCapture.value = false
  pttCaptureRadio.value = pttCaptureRadio.value === i ? null : i
}
function chooseGlobalKey() {
  pttCaptureRadio.value = null
  pttCapture.value = !pttCapture.value
}
// A listen-only ticket (ROLE_RADIO_LISTEN, or a radio ban): no talk button, no text-to-speech, no push-to-talk key
const mayTransmit = computed(() => !!hello.value?.transmit)

// The pilots, by side: blue, red, then the others (the gateway sorts them so already)
const pilotGroups = computed(() => {
  const groups: { label: string; pilots: RadioPilot[] }[] = [
    { label: 'Bleus', pilots: pilots.value.filter((p) => p.coalition === 2) },
    { label: 'Rouges', pilots: pilots.value.filter((p) => p.coalition === 1) },
    { label: 'Autres', pilots: pilots.value.filter((p) => p.coalition !== 1 && p.coalition !== 2) },
  ]
  return groups.filter((g) => g.pilots.length)
})

const followed = computed({
  get: () => following.value ?? '',
  set: (id: string) => (id ? live.follow(id) : live.unfollow()),
})

function pilotLabel(p: RadioPilot): string {
  return p.unit && p.unit !== p.name ? `${p.name} (${p.unit})` : p.name
}

// The text-to-speech form open under one radio at most; it follows its radio when one before it is removed
const server = live.server
const ttsReady = computed(() => !!server.value)
const ttsOpen = ref<number | null>(null)
// The message goes on the frequency shown: refused until the settings are applied, as "Parler" (coalition included)
const ttsProblem = computed(() => (dirty.value ? NOT_APPLIED : null))
function removeRadio(i: number) {
  const before = radios.length
  live.removeRadio(i)
  // refused while transmitting
  if (radios.length === before) return
  if (ttsOpen.value === i) ttsOpen.value = null
  else if (ttsOpen.value !== null && ttsOpen.value > i) ttsOpen.value -= 1
  colourOpen.value = null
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
  const own = radioKey(i)
  const keys = own ? `la touche ${own}, ou ${ptt.value} si la radio est choisie` : `la touche ${ptt.value} si la radio est choisie`
  return talkProblem(live, i) ?? `Maintenir pour parler${hint} (ou ${keys})`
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

    <div v-if="error" class="text-sm text-red-700 bg-red-50 p-2 rounded-sm" data-test="live-error">{{ error }}</div>
    <div v-if="isLive && !srsConnected" class="text-sm text-amber-800 bg-amber-50 p-2 rounded-sm" data-test="srs-down">
      La passerelle n'est pas connectée au serveur SRS pour le moment.
    </div>
    <div v-if="isLive && !live.multiTx()" class="text-sm text-amber-800 bg-amber-50 p-2 rounded-sm" data-test="old-gateway">
      {{ OLD_GATEWAY }} : une radio par émission, sans garde.
    </div>

    <template v-if="isLive">
      <div class="space-y-1" data-test="follow">
        <div class="flex flex-wrap items-center gap-2">
          <label class="text-sm font-medium text-gray-700" for="live-follow">Suivre un pilote</label>
          <select data-1p-ignore autocomplete="off"
            id="live-follow"
            v-model="followed"
            class="input w-60"
            :disabled="!pilots.length"
            data-test="follow-select"
          >
            <option value="">{{ pilots.length ? 'Personne' : 'Aucun pilote dans SRS' }}</option>
            <optgroup v-for="g in pilotGroups" :key="g.label" :label="g.label">
              <option v-for="p in g.pilots" :key="p.id" :value="p.id">{{ pilotLabel(p) }}</option>
            </optgroup>
          </select>
          <button
            v-if="following !== null"
            type="button"
            class="btn-secondary text-sm"
            data-test="unfollow"
            @click="live.unfollow()"
          >
            <i class="fa-solid fa-link-slash mr-1"></i>Ne plus suivre
          </button>
        </div>
        <p v-if="following !== null" class="text-xs text-gray-500" data-test="following-hint">
          Les radios prennent ses fréquences et suivent ses changements. Changer une radio à la main arrête le suivi.
        </p>
        <p v-if="followLost" class="text-xs text-amber-800" data-test="follow-lost">{{ followLost }}</p>
      </div>

      <div class="radio-grid" data-test="radio-grid">
        <div
          v-for="(r, i) in radios"
          :key="i"
          class="min-w-0 space-y-1.5 rounded-sm border p-2"
          :class="
            r.speaking
              ? r.speakingGuard
                ? 'border-red-500 bg-red-50'
                : ''
              : selected === i
                ? 'border-veaf-400'
                : 'border-gray-200'
          "
          :style="receivingStyle(i)"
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
            <button
              type="button"
              class="h-3.5 w-3.5 shrink-0 rounded-full border border-white ring-1 ring-gray-300"
              :style="{ backgroundColor: colourOf(i).hex }"
              :title="`Couleur de la radio ${i + 1} : ${colourOf(i).name} (sur la carte, le pilote qui parle la prend) ; cliquer pour la changer`"
              :aria-label="`Couleur de la radio ${i + 1} : ${colourOf(i).name}`"
              :data-test="`radio-colour-${i}`"
              @click="colourOpen = colourOpen === i ? null : i"
            ></button>
            <span v-if="mayTransmit" class="inline-flex shrink-0 items-center gap-0.5" :data-test="`radio-ptt-${i}`">
              <button
                type="button"
                class="rounded-sm border px-1 font-mono text-[11px] leading-4"
                :class="pttCaptureRadio === i ? 'border-veaf-400 bg-veaf-100' : radioKey(i) ? 'border-gray-300 bg-gray-50' : 'border-dashed border-gray-300 text-gray-400'"
                :title="
                  pttCaptureRadio === i
                    ? 'Appuyez sur une touche (Échap : annuler)'
                    : `Touche pour parler sur la radio ${i + 1}, choisie ou non : cliquer pour la changer`
                "
                :data-test="`radio-ptt-change-${i}`"
                @click="chooseRadioKey(i)"
              >
                {{ pttCaptureRadio === i ? '…' : (radioKey(i) ?? 'touche') }}
              </button>
              <button
                v-if="radioKey(i) && pttCaptureRadio !== i"
                type="button"
                class="text-[11px] text-gray-400 hover:text-red-600"
                :title="`Retirer la touche de la radio ${i + 1}`"
                :data-test="`radio-ptt-clear-${i}`"
                @click="live.setRadioPttKey(i, null)"
              >
                <i class="fa-solid fa-xmark"></i>
              </button>
            </span>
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
          <div v-if="colourOpen === i" class="flex flex-wrap gap-1" :data-test="`radio-colours-${i}`">
            <button
              v-for="c in RADIO_COLOURS"
              :key="c.id"
              type="button"
              class="h-5 w-5 rounded-full border-2"
              :class="c.id === colourOf(i).id ? 'border-gray-800' : 'border-white'"
              :style="{ backgroundColor: c.hex }"
              :title="c.name"
              :aria-label="c.name"
              :data-colour="c.id"
              @click="pickColour(i, c.id)"
            ></button>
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
          <div v-if="mayTransmit" class="flex flex-wrap items-center gap-1">
            <button
              type="button"
              class="btn-secondary select-none px-2 py-1 text-sm"
              :class="transmitting(i) && !txOnGuard ? 'bg-red-600! text-white!' : ''"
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
              class="btn-secondary select-none px-2 py-1 text-sm text-red-700!"
              :class="transmitting(i) && txOnGuard ? 'bg-red-600! text-white!' : ''"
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
              :class="{ 'bg-veaf-100!': ttsOpen === i }"
              :title="`Envoyer un message en synthèse vocale sur la fréquence de la radio ${i + 1}`"
              :aria-expanded="ttsOpen === i"
              :data-test="`tts-${i}`"
              @click="ttsOpen = ttsOpen === i ? null : i"
            >
              <i class="fa-solid fa-comment-dots mr-1"></i>Synthèse
            </button>
          </div>
          <RadioTts
            v-if="mayTransmit && ttsReady && ttsOpen === i"
            :server-name="server as string"
            :coalition="coalition"
            :freq="r.freq_mhz"
            :modulation="r.modulation"
            :voices="voices"
            :label="`radio ${i + 1}`"
            :problem="ttsProblem"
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
            :class="{ 'text-red-700': r.speakingGuard }"
            :style="speakerStyle(i)"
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
        <span v-if="mayTransmit" class="flex items-center gap-1 text-sm" data-test="ptt">
          <span class="text-gray-700">Touche pour parler :</span>
          <kbd class="rounded-sm border border-gray-300 bg-gray-50 px-1.5 font-mono text-xs" data-test="ptt-key">{{ ptt }}</kbd>
          <button
            type="button"
            class="btn-secondary py-0.5 text-xs"
            :class="pttCapture ? 'bg-veaf-100!' : ''"
            data-test="ptt-change"
            @click="chooseGlobalKey"
          >
            {{ pttCapture ? 'Appuyez sur une touche (Échap : annuler)' : 'Changer' }}
          </button>
        </span>
        <button type="button" class="btn-secondary ml-auto text-sm" data-test="live-disconnect" @click="live.disconnect()">
          <i class="fa-solid fa-power-off mr-1"></i>Se déconnecter
        </button>
      </div>
      <p v-if="mayTransmit" class="text-xs text-gray-500">
        Touche {{ ptt }} : parler sur la radio choisie et sur les radios en simultané, même panneau fermé. Touches 1 à
        0 : choisir la radio 1 à 10. Le bouton « touche » d'une radio lui donne sa propre touche, qui parle sur elle
        sans la choisir ; deux touches tenues ensemble : la première parle. Sans effet pendant la saisie dans un champ.
        Émission limitée à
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
</style>

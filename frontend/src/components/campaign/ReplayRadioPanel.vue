<script setup lang="ts">
// The recorded radio of the SITAC's player and of the live map's timeshift (VMCT FEAT-SITAC-FLIGHT-RECORDING 10), over
// the map: the live radio's « Effets radio » and gain choices, a volume, and the frequencies heard over the period read,
// read-only, the one someone speaks on lit in its colour with who speaks, as the live radio shows a radio receiving.
// The same colour lights the speaker's aircraft on the map; someone on the site's radio has none.
import { ref, watch } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { ReplayFrequency, ReplayRadio } from '@/composables/useReplayRadio'
import { radioColour } from '@/utils/radioColours'

const props = defineProps<{ radio: ReplayRadio }>()

const { t } = useCampaignMessages()
const { muted, effects, agc, volume, frequencies } = props.radio

/** Folded or not, kept in the browser */
const FOLDED_KEY = 'veaf.sitacReplay.radioFolded'
function readFolded(): boolean {
  try {
    return localStorage.getItem(FOLDED_KEY) === 'on'
  } catch {
    return false
  }
}
const folded = ref(readFolded())
watch(folded, (on) => {
  try {
    localStorage.setItem(FOLDED_KEY, on ? 'on' : 'off')
  } catch {
    // private browsing: for the page only
  }
})

const label = (f: ReplayFrequency) =>
  f.freq_mhz === null ? t('play.radio.unknownFrequency') : `${f.freq_mhz.toFixed(3)} ${f.modulation}`
// a frequency someone speaks on: its frame in its colour, red on the guard (as RadioTuning)
function rowStyle(f: ReplayFrequency) {
  if (!f.speaking.length || f.guard) return {}
  const hex = radioColour(f.colour).hex
  return { borderColor: hex, backgroundColor: `color-mix(in srgb, ${hex} 10%, white)` }
}
function speakerStyle(f: ReplayFrequency) {
  return f.guard ? {} : { color: `color-mix(in srgb, ${radioColour(f.colour).hex} 70%, black)` }
}
</script>

<template>
  <div class="pointer-events-auto w-64 rounded-md bg-white/95 text-sm text-gray-800 shadow-lg" data-testid="replay-radio-panel">
    <div class="flex items-center gap-2 px-2 py-1.5">
      <button
        type="button"
        class="text-gray-600 hover:text-gray-900"
        :title="t(muted ? 'play.radio.unmute' : 'play.radio.mute')"
        :aria-label="t(muted ? 'play.radio.unmute' : 'play.radio.mute')"
        :aria-pressed="muted"
        data-testid="replay-radio-mute"
        @click="muted = !muted"
      >
        <i :class="['fa-solid', muted ? 'fa-volume-xmark' : 'fa-volume-high']"></i>
      </button>
      <span class="font-semibold">{{ t('play.radio.panel') }}</span>
      <button
        type="button"
        class="ml-auto text-gray-400 hover:text-gray-700"
        :title="t(folded ? 'play.radio.show' : 'play.radio.hide')"
        :aria-label="t(folded ? 'play.radio.show' : 'play.radio.hide')"
        :aria-expanded="!folded"
        data-testid="replay-radio-fold"
        @click="folded = !folded"
      >
        <i :class="['fa-solid', folded ? 'fa-chevron-up' : 'fa-chevron-down']"></i>
      </button>
    </div>
    <div v-if="!folded" class="space-y-2 border-t border-gray-200 px-2 py-2">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <label class="inline-flex items-center gap-1" :title="t('play.radio.effectsHint')">
          <input v-model="effects" type="checkbox" autocomplete="off" data-1p-ignore data-testid="replay-radio-effects" />
          {{ t('play.radio.effects') }}
        </label>
        <label class="inline-flex items-center gap-1" :title="t('play.radio.agcHint')">
          <input v-model="agc" type="checkbox" autocomplete="off" data-1p-ignore data-testid="replay-radio-agc" />
          {{ t('play.radio.agc') }}
        </label>
      </div>
      <label class="flex items-center gap-2 text-xs">
        <i class="fa-solid fa-volume-low text-gray-500" :title="t('play.radio.volume')"></i>
        <input
          v-model.number="volume"
          type="range"
          min="0"
          max="1"
          step="0.05"
          class="min-w-0 flex-1"
          :aria-label="t('play.radio.volume')"
          autocomplete="off"
          data-1p-ignore
          data-testid="replay-radio-volume"
        />
        <span class="w-8 text-right tabular-nums text-gray-500">{{ Math.round(volume * 100) }}</span>
      </label>
      <div>
        <h3 class="mb-1 text-xs font-semibold text-gray-600">{{ t('play.radio.frequencies') }}</h3>
        <p v-if="!frequencies.length" class="text-xs text-gray-500" data-testid="replay-radio-none">
          {{ t('play.radio.noFrequency') }}
        </p>
        <ul v-else class="max-h-48 space-y-1 overflow-y-auto">
          <li
            v-for="f in frequencies"
            :key="f.key"
            class="rounded-sm border px-2 py-1"
            :class="f.speaking.length ? (f.guard ? 'border-red-500 bg-red-50' : '') : 'border-gray-200'"
            :style="rowStyle(f)"
            :data-speaking="f.speaking.length > 0"
            data-testid="replay-radio-frequency"
          >
            <div class="flex items-center gap-1.5 font-mono text-xs tabular-nums">
              <span class="inline-block h-2.5 w-2.5 shrink-0 rounded-full" :style="{ background: radioColour(f.colour).hex }"></span>
              {{ label(f) }}<template v-if="f.guard"> ({{ t('play.radio.guard') }})</template>
            </div>
            <div
              v-for="s in f.speaking"
              :key="s.name"
              class="truncate text-xs font-medium"
              :class="{ 'text-red-700': f.guard }"
              :style="speakerStyle(f)"
              data-testid="replay-radio-speaker"
            >
              <i class="fa-solid fa-volume-high mr-1"></i>{{ s.name
              }}<span v-if="s.web" class="ml-1 font-normal text-gray-500">({{ t('play.radio.web') }})</span>
            </div>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

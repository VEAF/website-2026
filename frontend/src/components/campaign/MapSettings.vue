<script setup lang="ts">
// The settings of the map tools (kept in the browser): coordinate format, cruise speed of the ruler, the distance
// unit shown first.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { COORD_FORMATS, DISTANCE_UNITS } from '@/utils/mapTools'
import type { ToolSettings } from '@/utils/campaignPrefs'
import { useCampaignScope } from '@/composables/useCampaignScope'
import ScopeSettings from './ScopeSettings.vue'

defineProps<{ settings: ToolSettings }>()
const emit = defineEmits<{ change: [patch: Partial<ToolSettings>]; close: [] }>()
const { t } = useCampaignMessages()
const scope = useCampaignScope()

function speed(event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value) && value > 0) emit('change', { speed: Math.round(value) })
}
</script>

<template>
  <div class="max-h-[80vh] w-96 overflow-y-auto rounded-lg bg-white p-4 text-sm text-gray-800 shadow-xl" data-testid="map-settings">
    <div class="mb-3 flex items-center">
      <span class="font-semibold"><i class="fa-solid fa-gear mr-1 text-gray-400"></i>{{ t('tool.settings') }}</span>
      <button class="ml-auto text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="emit('close')">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>

    <fieldset class="mb-3">
      <legend class="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">{{ t('settings.coordinates') }}</legend>
      <label v-for="f in COORD_FORMATS" :key="f" class="flex items-center gap-2 py-0.5">
        <input
          type="radio"
          name="coord-format"
          autocomplete="off"
          data-1p-ignore
          :value="f"
          :checked="settings.coordFormat === f"
          :data-format="f"
          @change="emit('change', { coordFormat: f })"
        />
        {{ t(`coordFormat.${f}`) }}
        <span class="ml-auto whitespace-nowrap font-mono text-[11px] text-gray-400">{{ t(`coordFormatExample.${f}`) }}</span>
      </label>
    </fieldset>

    <label class="mb-3 block">
      <span class="mb-1 block text-xs font-semibold uppercase tracking-wide text-gray-500">{{ t('settings.speed') }}</span>
      <span class="flex items-center gap-2">
        <input
          type="number"
          min="1"
          step="10"
          class="input w-28 py-1"
          autocomplete="off"
          data-1p-ignore
          :value="settings.speed"
          data-testid="settings-speed"
          @change="speed"
        />
        <span class="text-gray-500">kt</span>
      </span>
    </label>

    <fieldset>
      <legend class="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">{{ t('settings.unit') }}</legend>
      <div class="flex gap-1 rounded-md bg-gray-100 p-1">
        <button
          v-for="u in DISTANCE_UNITS"
          :key="u"
          class="flex-1 rounded-sm px-2 py-1 text-xs font-medium"
          :class="settings.unit === u ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-800'"
          :data-unit="u"
          @click="emit('change', { unit: u })"
        >
          {{ t(`unit.${u}`) }}
        </button>
      </div>
    </fieldset>

    <ScopeSettings v-if="scope.available.value" />
  </div>
</template>

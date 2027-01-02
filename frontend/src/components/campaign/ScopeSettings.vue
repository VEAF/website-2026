<script setup lang="ts">
// The radar's settings, in the map's settings panel while real time is on (FEAT-CAMPAIGN-SITAC-CONTROLLER): the speed
// vector, the trail, magnetic bearings, the low fuel threshold. The fields of the label and of the sheet are in the
// Radar panel's « Fiches » tab for who has it, here for the others (FEAT-SITAC-CARD-CONTENT): never in both. A
// controller whose radar is off has no Radar panel, so no tab: his fields are here, all of them.
import { computed } from 'vue'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { PLAIN_SHEET_FIELDS, SHEET_FIELDS } from '@/utils/campaignScope'
import { TRAIL_INTERVALS, TRAIL_SECONDS, VECTOR_SECONDS } from '@/utils/campaignScopePrefs'
import ScopeBlockFields from './ScopeBlockFields.vue'
import ScopeSheetFields from './ScopeSheetFields.vue'

const { t } = useCampaignMessages()
const scope = useCampaignScope()
const control = useCampaignControl()
// the « Fiches » tab goes with the controller's profiles, in the Radar panel, which the map offers only with the radar
// on (`panelsFor`): with the radar off, a link to the tab would lead nowhere
const controller = computed(() => !!control.binding.value?.controller || !!control.binding.value?.reviews)
const inCards = computed(() => controller.value && scope.on.value)

function fuel(event: Event) {
  const value = Number((event.target as HTMLInputElement).value)
  if (Number.isFinite(value) && value > 0 && value < 100) scope.change({ fuelPercent: Math.round(value) })
}

const number = (event: Event) => Number((event.target as HTMLSelectElement).value)
</script>

<template>
  <fieldset class="mt-3 border-t border-gray-200 pt-3" data-testid="scope-settings">
    <legend class="sr-only">{{ t('scope.radar') }}</legend>
    <div class="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
      <i class="fa-solid fa-satellite-dish mr-1"></i>{{ t('scope.radar') }}
    </div>
    <div class="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 text-xs">
      <span>{{ t('scope.vector') }}</span>
      <select class="input py-0.5 text-xs" autocomplete="off" data-1p-ignore :aria-label="t('scope.vector')" :value="scope.settings.value.vectorSeconds" data-testid="scope-vector" @change="scope.change({ vectorSeconds: number($event) })">
        <option v-for="s in VECTOR_SECONDS" :key="s" :value="s">{{ t('scope.seconds', { n: s }) }}</option>
      </select>
      <span>{{ t('scope.trail') }}</span>
      <span class="flex items-center gap-1">
        <select class="input py-0.5 text-xs" autocomplete="off" data-1p-ignore :aria-label="t('scope.trail')" :value="scope.settings.value.trailSeconds" data-testid="scope-trail" @change="scope.change({ trailSeconds: number($event) })">
          <option v-for="s in TRAIL_SECONDS" :key="s" :value="s">{{ s ? t('scope.seconds', { n: s }) : t('scope.trailNone') }}</option>
        </select>
        <span class="text-gray-500">{{ t('scope.trailInterval') }}</span>
        <select class="input py-0.5 text-xs" autocomplete="off" data-1p-ignore :aria-label="t('scope.trailInterval')" :value="scope.settings.value.trailInterval" @change="scope.change({ trailInterval: number($event) })">
          <option v-for="s in TRAIL_INTERVALS" :key="s" :value="s">{{ t('scope.seconds', { n: s }) }}</option>
        </select>
      </span>
      <span>{{ t('scope.fuelPercent') }}</span>
      <span class="flex items-center gap-1">
        <input type="number" min="1" max="99" class="input w-16 py-0.5 text-xs" autocomplete="off" data-1p-ignore :aria-label="t('scope.fuelPercent')" :value="scope.settings.value.fuelPercent" data-testid="scope-fuel" @change="fuel" />
        <span class="text-gray-500">%</span>
      </span>
    </div>
    <label class="mt-2 flex items-center gap-2 text-xs">
      <input type="checkbox" autocomplete="off" data-1p-ignore :checked="scope.settings.value.minuteMarks" @change="scope.change({ minuteMarks: !scope.settings.value.minuteMarks })" />
      {{ t('scope.minuteMarks') }}
    </label>
    <label class="mt-1 flex items-center gap-2 text-xs">
      <input type="checkbox" autocomplete="off" data-1p-ignore :checked="scope.settings.value.magnetic" data-testid="scope-magnetic" @change="scope.change({ magnetic: !scope.settings.value.magnetic })" />
      {{ t('scope.magnetic') }}
    </label>
    <p v-if="inCards" class="mt-2 text-xs text-gray-500" data-testid="scope-fields-in-cards">
      {{ t('scope.sheet.inCards') }}
      <button class="ml-1 text-veaf-600 hover:underline" data-testid="scope-open-cards" @click="scope.sheetSettingsRequest.value = true">
        {{ t('scope.sheet.openCards') }}
      </button>
    </p>
    <template v-else>
      <div class="mb-1 mt-3 text-xs font-semibold text-gray-500">{{ t('scope.part.label') }}</div>
      <ScopeBlockFields />
      <div class="mb-1 mt-3 text-xs font-semibold text-gray-500">{{ t('scope.part.sheet') }}</div>
      <ScopeSheetFields :fields="controller ? SHEET_FIELDS : PLAIN_SHEET_FIELDS" />
    </template>
  </fieldset>
</template>

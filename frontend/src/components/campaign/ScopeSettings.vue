<script setup lang="ts">
// The radar's settings, in the map's settings panel while real time is on (FEAT-CAMPAIGN-SITAC-CONTROLLER): the speed
// vector, the trail, the data block's fields at rest and on hover, magnetic bearings, the low fuel threshold.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { BLOCK_FIELDS, type BlockField, type BlockLevel } from '@/utils/campaignScope'
import { TRAIL_INTERVALS, TRAIL_SECONDS, VECTOR_SECONDS } from '@/utils/campaignScopePrefs'

const { t } = useCampaignMessages()
const scope = useCampaignScope()

function toggleField(level: BlockLevel, field: BlockField) {
  const block = scope.settings.value.block
  const list = block[level].includes(field) ? block[level].filter((f) => f !== field) : [...block[level], field]
  scope.change({ block: { ...block, [level]: list } })
}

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
      <select class="input py-0.5 text-xs" autocomplete="off" data-1p-ignore :value="scope.settings.value.vectorSeconds" data-testid="scope-vector" @change="scope.change({ vectorSeconds: number($event) })">
        <option v-for="s in VECTOR_SECONDS" :key="s" :value="s">{{ t('scope.seconds', { n: s }) }}</option>
      </select>
      <span>{{ t('scope.trail') }}</span>
      <span class="flex items-center gap-1">
        <select class="input py-0.5 text-xs" autocomplete="off" data-1p-ignore :value="scope.settings.value.trailSeconds" data-testid="scope-trail" @change="scope.change({ trailSeconds: number($event) })">
          <option v-for="s in TRAIL_SECONDS" :key="s" :value="s">{{ s ? t('scope.seconds', { n: s }) : t('scope.trailNone') }}</option>
        </select>
        <span class="text-gray-500">{{ t('scope.trailInterval') }}</span>
        <select class="input py-0.5 text-xs" autocomplete="off" data-1p-ignore :value="scope.settings.value.trailInterval" @change="scope.change({ trailInterval: number($event) })">
          <option v-for="s in TRAIL_INTERVALS" :key="s" :value="s">{{ t('scope.seconds', { n: s }) }}</option>
        </select>
      </span>
      <span>{{ t('scope.fuelPercent') }}</span>
      <span class="flex items-center gap-1">
        <input type="number" min="1" max="99" class="input w-16 py-0.5 text-xs" autocomplete="off" data-1p-ignore :value="scope.settings.value.fuelPercent" data-testid="scope-fuel" @change="fuel" />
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
    <div class="mt-2 grid grid-cols-[1fr_auto_auto] gap-x-3 text-xs" data-testid="scope-block-fields">
      <span></span><span class="text-gray-500">{{ t('scope.blockShort') }}</span><span class="text-gray-500">{{ t('scope.blockFull') }}</span>
      <template v-for="f in BLOCK_FIELDS" :key="f">
        <span>{{ t(`scope.field.${f}`) }}</span>
        <input type="checkbox" class="justify-self-center" autocomplete="off" data-1p-ignore :checked="scope.settings.value.block.short.includes(f)" :data-field="`short-${f}`" @change="toggleField('short', f)" />
        <input type="checkbox" class="justify-self-center" autocomplete="off" data-1p-ignore :checked="scope.settings.value.block.full.includes(f)" :data-field="`full-${f}`" @change="toggleField('full', f)" />
      </template>
    </div>
  </fieldset>
</template>

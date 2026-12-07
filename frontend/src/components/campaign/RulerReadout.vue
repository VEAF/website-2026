<script setup lang="ts">
// What the ruler measures: each leg (distance, true bearing, flight time at the cruise speed) and the total.
import { computed } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { cardinal, formatDistance, formatFlightTime, rulerLegs, type DistanceUnit } from '@/utils/mapTools'
import type { LatLon } from '@/types/campaign'

const props = defineProps<{ points: LatLon[]; speed: number; unit: DistanceUnit }>()
const emit = defineEmits<{ undo: []; clear: []; close: [] }>()
const { t } = useCampaignMessages()

const measure = computed(() => rulerLegs(props.points, props.speed))
</script>

<template>
  <div class="w-80 rounded-lg bg-white p-3 text-sm shadow-xl" data-testid="ruler-readout">
    <div class="mb-2 flex items-center gap-2">
      <i class="fa-solid fa-ruler text-amber-500"></i>
      <span class="font-semibold">{{ t('tool.rulerTitle') }}</span>
      <span class="text-xs text-gray-500">{{ t('rulerSpeed', { n: speed }) }}</span>
      <button class="ml-auto text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="emit('close')">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>
    <p v-if="points.length < 2" class="text-xs text-gray-500">{{ t('rulerHint') }}</p>
    <template v-else>
      <ol class="max-h-48 space-y-1 overflow-y-auto">
        <li v-for="(leg, i) in measure.legs" :key="i" class="flex items-baseline gap-2 text-xs" data-testid="ruler-leg">
          <span class="w-4 text-gray-400">{{ i + 1 }}</span>
          <span class="font-medium">{{ formatDistance(leg.meters, unit) }}</span>
          <span class="text-gray-600">{{ Math.round(leg.bearing) }}° {{ cardinal(leg.bearing) }}</span>
          <span class="ml-auto text-gray-500">{{ formatFlightTime(leg.minutes) }}</span>
        </li>
      </ol>
      <div class="mt-2 flex items-baseline gap-2 border-t border-gray-200 pt-2 text-xs" data-testid="ruler-total">
        <span class="font-semibold">{{ t('rulerTotal') }}</span>
        <span class="font-semibold">{{ formatDistance(measure.total.meters, unit) }}</span>
        <span class="ml-auto font-semibold">{{ formatFlightTime(measure.total.minutes) }}</span>
      </div>
      <p class="mt-1 text-[11px] text-gray-400">{{ t('rulerTrueBearing') }}</p>
    </template>
    <div class="mt-2 flex gap-2">
      <button class="btn-secondary btn-sm" :disabled="points.length === 0" @click="emit('undo')">
        <i class="fa-solid fa-rotate-left mr-1"></i>{{ t('rulerUndo') }}
      </button>
      <button class="btn-secondary btn-sm" :disabled="points.length === 0" data-testid="ruler-clear" @click="emit('clear')">
        <i class="fa-solid fa-eraser mr-1"></i>{{ t('rulerClear') }}
      </button>
    </div>
  </div>
</template>

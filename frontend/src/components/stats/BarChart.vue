<script setup lang="ts">
import { computed } from 'vue'

// A plain CSS bar chart: one bar per value, its label under it, the formatted value in the tooltip.
const props = withDefaults(
  defineProps<{
    values: number[]
    labels: string[]
    format?: (value: number) => string
    height?: string
    labelEvery?: number
  }>(),
  { format: (v: number) => String(v), height: 'h-40', labelEvery: 1 },
)

const max = computed(() => Math.max(...props.values, 0))

function barHeight(value: number): string {
  return max.value > 0 ? `${(value / max.value) * 100}%` : '0%'
}
</script>

<template>
  <div>
    <div :class="height" class="flex items-end gap-px border-b border-gray-300">
      <div
        v-for="(value, i) in values"
        :key="i"
        class="flex-1 h-full flex items-end group"
        :title="`${labels[i]} : ${format(value)}`"
      >
        <div
          class="w-full bg-veaf-500 group-hover:bg-veaf-700 rounded-t-sm"
          :style="{ height: barHeight(value), minHeight: value > 0 ? '2px' : '0' }"
        ></div>
      </div>
    </div>
    <div class="flex gap-px mt-1">
      <div v-for="(label, i) in labels" :key="i" class="flex-1 text-center text-[10px] text-gray-500 truncate">
        {{ i % labelEvery === 0 ? label : '' }}
      </div>
    </div>
  </div>
</template>

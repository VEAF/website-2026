<script setup lang="ts">
// Objectives: every zone by side, with its garrison and a capture under way, sortable; a click centres the map.
import { computed, ref } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { KIND_ICONS, sideColor, type MapModel } from '@/utils/campaign'
import SortableTable, { type Column } from '../SortableTable.vue'

const props = defineProps<{ model: MapModel }>()
const emit = defineEmits<{ focus: [pos: [number, number]] }>()
const { t } = useCampaignMessages()

// the players' side first, then the other sides present
const sides = computed(() => {
  const present = [...new Set(props.model.zones.map((z) => z.owner ?? 'neutral'))]
  const own = props.model.playerSide
  return present.sort((a, b) => (a === own ? -1 : b === own ? 1 : a.localeCompare(b)))
})
const picked = ref<string | null>(null)
const current = computed(() => (picked.value && sides.value.includes(picked.value) ? picked.value : sides.value[0]))

const rows = computed(() =>
  props.model.zones
    .filter((z) => (z.owner ?? 'neutral') === current.value)
    .map((z) => ({
      name: z.name,
      kind: z.kind ?? '',
      // -1 sorts a zone with nothing to show below every real value
      garrison: z.garrison?.total ? Math.round(((z.garrison.alive ?? 0) / z.garrison.total) * 100) : -1,
      capture: z.capture?.side ? (z.capture.seconds ?? 0) : -1,
      captureSide: z.capture?.side ?? '',
      pos: [z.lat, z.lon] as [number, number],
    })),
)
const columns = computed<Column[]>(() => [
  { key: 'name', label: t('col.zone') },
  { key: 'garrison', label: t('col.garrison'), numeric: true },
  { key: 'capture', label: t('col.capture'), numeric: true },
])
const count = (side: string) => props.model.zones.filter((z) => (z.owner ?? 'neutral') === side).length
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
</script>

<template>
  <section data-testid="panel-objectives">
    <div class="mb-3 flex gap-1 rounded-md bg-gray-100 p-1" role="tablist">
      <button
        v-for="s in sides"
        :key="s"
        role="tab"
        :aria-selected="current === s"
        class="flex flex-1 items-center justify-center gap-1.5 rounded-sm px-2 py-1 text-xs font-medium"
        :class="current === s ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-800'"
        @click="picked = s"
      >
        <span class="inline-block h-2.5 w-2.5 rounded-full" :style="{ background: sideColor(s) }"></span>
        {{ s === model.playerSide ? t('ownSide') : s === 'neutral' ? t('side.neutral') : t('enemySide') }}
        <span class="text-gray-400">{{ count(s) }}</span>
      </button>
    </div>
    <div class="-mx-2">
      <SortableTable
        :columns="columns"
        :rows="rows"
        initial-sort="name"
        clickable
        @row-click="(r) => emit('focus', r.pos)"
      >
        <template #cell="{ row, column }">
          <span v-if="column.key === 'name'" class="inline-flex items-center gap-1.5 font-medium">
            <i :class="['fa-solid text-xs text-gray-400', KIND_ICONS[row.kind] ?? 'fa-circle']"></i>{{ row.name }}
          </span>
          <span v-else-if="column.key === 'garrison' && row.garrison >= 0" class="whitespace-nowrap">
            <span class="mr-1 inline-block h-1.5 w-12 overflow-hidden rounded-sm bg-gray-200 align-middle">
              <span class="block h-full bg-gray-500" :style="{ width: `${row.garrison}%` }"></span> </span
            >{{ row.garrison }} %
          </span>
          <span
            v-else-if="column.key === 'capture' && row.capture >= 0"
            class="inline-flex items-center gap-1 font-medium"
            :style="{ color: sideColor(row.captureSide) }"
          >
            <i class="fa-solid fa-hourglass-half text-[10px]"></i>{{ clock(row.capture) }}
          </span>
          <!-- nothing to show: an empty cell, not the slot's fallback (the raw -1) -->
          <span v-else></span>
        </template>
      </SortableTable>
    </div>
  </section>
</template>

<script setup lang="ts">
// Pilots: who is in flight now, and the campaign ranking from `playerStats` (sortable).
import { computed } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { rankPlayers, statColumns } from '@/utils/campaignPanels'
import type { CampaignSitac } from '@/types/campaign'
import type { MapModel } from '@/utils/campaign'
import SortableTable, { type Column } from '../SortableTable.vue'

const props = defineProps<{ sitac: CampaignSitac; model: MapModel }>()
const emit = defineEmits<{ focus: [pos: [number, number]] }>()
const { t } = useCampaignMessages()

const ranked = computed(() => rankPlayers(props.sitac.playerStats))
const rows = computed(() =>
  ranked.value.map((r) => ({ ...r.stats, rank: r.rank, name: r.name, points: r.points, kills: r.kills, deaths: r.deaths })),
)
const columns = computed<Column[]>(() => [
  { key: 'rank', label: '#', numeric: true },
  { key: 'name', label: t('col.pilot') },
  { key: 'points', label: t('col.points'), numeric: true },
  ...statColumns(ranked.value).map((c) => ({ key: c, label: t(`stat.${c}`, {}, c), numeric: true })),
  { key: 'deaths', label: t('col.deaths'), numeric: true },
])
</script>

<template>
  <section data-testid="panel-pilots">
    <h3 class="panel-subtitle">{{ t('players') }}</h3>
    <p v-if="model.players.length === 0" class="mb-4 text-sm text-gray-500">{{ t('noPlayer') }}</p>
    <ul v-else class="mb-4 space-y-1">
      <li v-for="(p, i) in model.players" :key="i">
        <button
          class="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-veaf-50"
          @click="emit('focus', p.pos)"
        >
          <i class="fa-solid fa-plane text-xs" :style="{ color: p.color }"></i>
          <span class="font-medium">{{ p.name }}</span>
          <span class="ml-auto text-xs text-gray-500">{{ p.unit }}</span>
        </button>
      </li>
    </ul>

    <h3 class="panel-subtitle">{{ t('ranking') }}</h3>
    <p v-if="rows.length === 0" class="text-sm text-gray-500">{{ t('noStats') }}</p>
    <div v-else class="-mx-2 overflow-x-auto">
      <SortableTable :columns="columns" :rows="rows" initial-sort="points" initial-desc>
        <template #cell="{ column, value }">
          <span
            v-if="column.key === 'rank' && typeof value === 'number' && value <= 3"
            :class="['rank-medal', `rank-${value}`]"
            >{{ value }}</span
          >
          <span v-else-if="column.key === 'name'" class="font-medium">{{ value }}</span>
          <span v-else-if="column.key === 'points'" class="font-semibold text-veaf-800">{{ value }}</span>
          <span v-else :class="{ 'text-gray-300': !value }">{{ value ?? 0 }}</span>
        </template>
      </SortableTable>
    </div>
  </section>
</template>

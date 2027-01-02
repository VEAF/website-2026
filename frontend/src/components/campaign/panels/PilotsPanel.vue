<script setup lang="ts">
// Pilots: who is in flight now, the success board, and the campaign ranking from `playerStats` (sortable); a click
// on a ranked pilot opens his sheet. A ranked pilot in flight now (in `model.players`, by name) has a small plane, and
// a click on him also centres the map on his aircraft.
import { computed, ref } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { awards, rankPlayers, statColumns } from '@/utils/campaignPanels'
import type { CampaignSitac, LatLon } from '@/types/campaign'
import type { MapModel } from '@/utils/campaign'
import SortableTable, { type Column } from '../SortableTable.vue'

const props = defineProps<{ sitac: CampaignSitac; model: MapModel }>()
const emit = defineEmits<{ focus: [pos: LatLon] }>()
const { t } = useCampaignMessages()

const ranked = computed(() => rankPlayers(props.sitac.playerStats))
const board = computed(() => awards(ranked.value))
const kills = computed(() => statColumns(ranked.value))
const rows = computed(() =>
  ranked.value.map((r) => ({
    ...Object.fromEntries(kills.value.map((c) => [c, r.stats[c] ?? 0])),
    rank: r.rank, name: r.name, points: r.points, kills: r.kills, deaths: r.deaths,
  })),
)
const columns = computed<Column[]>(() => [
  { key: 'rank', label: '#', numeric: true, descFirst: false },
  { key: 'name', label: t('col.pilot') },
  { key: 'points', label: t('col.points'), numeric: true },
  ...kills.value.map((c) => ({ key: c, label: t(`stat.${c}`, {}, c), numeric: true })),
  { key: 'deaths', label: t('col.deaths'), numeric: true },
])

// the sheet of one pilot (a click on his row), closed when he leaves the ranking
const picked = ref<string | null>(null)
const sheet = computed(() => ranked.value.find((r) => r.name === picked.value) ?? null)
const flying = computed(() => props.model.players.find((p) => p.name === picked.value) ?? null)

// the ranked pilots in flight now, by name; two aircraft with one name: the first, as `flying`
const inFlight = computed(() => {
  const byName = new Map<string, MapModel['players'][number]>()
  for (const p of props.model.players) if (!byName.has(p.name)) byName.set(p.name, p)
  return byName
})
function pick(name: string) {
  picked.value = name
  const player = inFlight.value.get(name)
  if (player) emit('focus', player.pos)
}
</script>

<template>
  <section data-testid="panel-pilots">
    <h3 class="panel-subtitle">{{ t('players') }}</h3>
    <p v-if="model.players.length === 0" class="mb-4 text-sm text-gray-500">{{ t('noPlayer') }}</p>
    <ul v-else class="mb-4 space-y-1">
      <li v-for="(p, i) in model.players" :key="i">
        <button
          class="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-veaf-50"
          @click="emit('focus', p.pos)"
        >
          <i class="fa-solid fa-plane text-xs" :style="{ color: p.color }"></i>
          <span class="font-medium">{{ p.name }}</span>
          <span class="ml-auto text-xs text-gray-500">{{ p.unit }}</span>
        </button>
      </li>
    </ul>

    <template v-if="board.length">
      <h3 class="panel-subtitle">{{ t('successBoard') }}</h3>
      <div class="mb-4 grid grid-cols-3 gap-2" data-testid="success-board">
        <button
          v-for="a in board"
          :key="a.key"
          class="rounded-lg border border-gray-200 bg-linear-to-b/srgb from-amber-50 to-white p-2 text-center hover:border-amber-300"
          :title="t(`award.${a.key}.description`)"
          @click="picked = a.player"
        >
          <i :class="['fa-solid text-amber-500', a.icon]"></i>
          <div class="mt-0.5 text-[11px] font-semibold text-gray-700">{{ t(`award.${a.key}.title`) }}</div>
          <div class="truncate text-xs text-gray-900">{{ a.player }}</div>
          <div class="text-[11px] text-gray-500">{{ a.value }}</div>
        </button>
      </div>
    </template>

    <div v-if="sheet" class="mb-4 rounded-lg border border-veaf-200 bg-veaf-50 p-3" data-testid="pilot-sheet">
      <div class="flex items-center gap-2">
        <span class="rank-medal" :class="sheet.rank <= 3 ? `rank-${sheet.rank}` : 'bg-veaf-600'">{{ sheet.rank }}</span>
        <span class="font-semibold text-gray-900">{{ sheet.name }}</span>
        <button
          v-if="flying"
          class="text-xs text-veaf-700 hover:underline"
          @click="emit('focus', flying.pos)"
        >
          <i class="fa-solid fa-plane mr-1"></i>{{ flying.unit || t('inFlight') }}
        </button>
        <button class="ml-auto text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="picked = null">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
      <dl class="mt-2 grid grid-cols-3 gap-x-3 gap-y-1 text-xs">
        <div><dt class="text-gray-500">{{ t('col.points') }}</dt><dd class="font-semibold">{{ sheet.points }}</dd></div>
        <div><dt class="text-gray-500">{{ t('col.kills') }}</dt><dd class="font-semibold">{{ sheet.kills }}</dd></div>
        <div><dt class="text-gray-500">{{ t('col.deaths') }}</dt><dd class="font-semibold">{{ sheet.deaths }}</dd></div>
        <div v-for="c in kills" :key="c">
          <dt class="text-gray-500">{{ t(`stat.${c}`, {}, c) }}</dt>
          <dd>{{ sheet.stats[c] ?? 0 }}</dd>
        </div>
      </dl>
    </div>

    <h3 class="panel-subtitle">{{ t('ranking') }}</h3>
    <p v-if="rows.length === 0" class="text-sm text-gray-500">{{ t('noStats') }}</p>
    <div v-else class="-mx-2 overflow-x-auto">
      <SortableTable
        :columns="columns"
        :rows="rows"
        initial-sort="-points"
        clickable
        @row-click="(r) => pick(String(r.name))"
      >
        <template #cell="{ column, value }">
          <span
            v-if="column.key === 'rank' && typeof value === 'number' && value <= 3"
            :class="['rank-medal', `rank-${value}`]"
            >{{ value }}</span
          >
          <span v-else-if="column.key === 'name'" class="font-medium"
            >{{ value
            }}<i
              v-if="inFlight.has(String(value))"
              class="fa-solid fa-plane ml-1 text-xs text-veaf-600"
              :title="t('inFlight')"
              data-testid="ranked-in-flight"
            ></i
          ></span>
          <span v-else-if="column.key === 'points'" class="font-semibold text-veaf-800">{{ value }}</span>
          <span v-else :class="{ 'text-gray-300': !value }">{{ value }}</span>
        </template>
      </SortableTable>
    </div>
  </section>
</template>

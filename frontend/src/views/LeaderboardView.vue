<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getLeaderboard } from '@/api/dcsStats'
import type { Leaderboard, LeaderboardMetric, StatsPeriod } from '@/types/dcsStats'
import { METRIC_LABELS, PERIOD_LABELS, aircraftLabel, formatFlightHours, formatMetricValue } from '@/utils/dcsStats'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import ListPagination from '@/components/ui/ListPagination.vue'
import TableHead from '@/components/ui/TableHead.vue'
import { useTable } from '@/composables/useTable'
import { readAll } from '@/utils/readAll'

// All VEAF servers. Criterion and period live in the address, so a ranking can be shared. The ranking is read whole: the
// table sorts and filters it here, each pilot keeping their rank.
const PAGE_SIZE = 50
const PERIODS: StatsPeriod[] = ['all', 'year', 'quarter', 'month', 'week']

const route = useRoute()
const router = useRouter()

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

const metric = computed(() =>
  pick(route.query.metric, Object.keys(METRIC_LABELS) as LeaderboardMetric[], 'playtime'),
)
const period = computed(() => pick(route.query.period, PERIODS, 'all'))

const data = ref<Leaderboard | null>(null)
const loading = ref(true)
const error = ref(false)
let lastRequest = 0

async function load() {
  // a slow answer to an earlier choice must not replace the answer to the latest one
  const request = ++lastRequest
  loading.value = true
  error.value = false
  try {
    let first: Leaderboard | null = null
    // by page and not by the rows received: one the backend could not read is left out of its page
    let asked = 0
    const rows = await readAll(async () => {
      const answer = await getLeaderboard({ metric: metric.value, period: period.value, offset: asked++ * PAGE_SIZE })
      // the later pages missing: an error rather than half a ranking
      if (first && !answer.available) throw new Error('leaderboard unavailable')
      first ??= answer
      return { rows: answer.rows, more: answer.has_next && request === lastRequest }
    })
    if (request === lastRequest) data.value = { ...first!, rows }
  } catch {
    if (request === lastRequest) error.value = true
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

watch([metric, period], load, { immediate: true })

function setQuery(change: Record<string, string>) {
  router.push({ query: { ...route.query, ...change } })
}

const hours = {
  kind: 'number', format: (seconds: unknown) => formatFlightHours(Number(seconds)), unit: { label: 'h', factor: 3600 },
} as const
const SM = 'text-right hidden sm:table-cell'
const LG = 'text-right hidden lg:table-cell'
const { table, shown, filters, page, pages } = useTable(
  () => data.value?.rows ?? [],
  () => {
    const shownMetric = data.value?.metric ?? metric.value
    return {
      rank: { label: '#', title: 'Rang', kind: 'number', descFirst: false, class: 'text-right w-12' },
      pilot: { label: 'Pilote', value: (r) => r.nickname ?? r.name },
      value: {
        label: METRIC_LABELS[shownMetric], class: 'text-right',
        ...(shownMetric === 'playtime'
          ? hours
          : { kind: 'number' as const, format: (v: unknown) => formatMetricValue(shownMetric, Number(v)) }),
      },
      aircraft: { label: 'Appareil favori', value: (r) => aircraftLabel(r.aircraft), class: 'hidden md:table-cell' },
      ...(shownMetric !== 'playtime' && { playtime: { label: 'Temps de vol', ...hours, class: SM } }),
      sorties: { label: 'Sorties', kind: 'number', class: SM },
      kills: { label: 'Victoires', kind: 'number', class: LG },
      pvp: { label: 'PvP', kind: 'number', class: LG },
      crashes: { label: 'Crashs', kind: 'number', class: LG },
    }
  },
  { sort: 'rank', pageSize: PAGE_SIZE },
)
// the same column holds hours, then kills: a range on the one means nothing on the other
watch(metric, () => {
  const { value: _value, ...rest } = filters.value
  filters.value = rest
})
</script>

<template>
  <div>
    <AppBreadcrumb own-title />

    <div class="card mb-6">
      <h1 class="text-2xl font-bold mb-4"><i class="fa-solid fa-trophy mr-2"></i>Classements</h1>

      <div class="flex flex-wrap gap-2 mb-3">
        <button
          v-for="(label, key) in METRIC_LABELS"
          :key="key"
          :class="metric === key ? 'btn-primary' : 'btn-secondary'"
          class="text-sm"
          @click="setQuery({ metric: key })"
        >
          {{ label }}
        </button>
      </div>
      <div class="flex items-center gap-2">
        <label for="period" class="text-sm text-gray-600"><i class="fa-solid fa-calendar mr-1"></i>Période</label>
        <select
          id="period"
          :value="period"
          class="input w-auto text-sm"
          @change="setQuery({ period: ($event.target as HTMLSelectElement).value })"
        >
          <option v-for="p in PERIODS" :key="p" :value="p">{{ PERIOD_LABELS[p] }}</option>
        </select>
      </div>
    </div>

    <div v-if="loading" class="text-center py-8 text-gray-500">Chargement...</div>

    <div v-else-if="error || (data && !data.available)" class="card text-center py-8 text-gray-600">
      <i class="fa-solid fa-exclamation-triangle mr-1"></i>
      Classements indisponibles pour le moment.
      <button class="btn-primary text-sm ml-4" @click="load">Réessayer</button>
    </div>

    <div v-else-if="data" class="card">
      <p v-if="data.rows.length === 0" class="text-center py-6 text-gray-500">Aucun pilote classé sur cette période.</p>

      <div v-else class="overflow-x-auto">
        <table class="w-full text-sm">
          <TableHead :table="table" cell-class="py-2 px-3" row-class="border-b bg-gray-50 text-left" />
          <tbody>
            <tr v-for="row in shown" :key="row.rank" class="border-b hover:bg-gray-50">
              <td class="py-2 px-3 text-right text-gray-500">{{ row.rank }}</td>
              <td class="py-2 px-3">
                <router-link
                  v-if="row.nickname"
                  :to="{ name: 'user-profile', params: { nickname: row.nickname } }"
                  :title="`Nom DCS : ${row.name}`"
                  class="text-veaf-600 hover:text-veaf-800 hover:underline"
                >
                  {{ row.nickname }}
                </router-link>
                <span v-else>{{ row.name }}</span>
              </td>
              <td class="py-2 px-3 text-right font-bold">{{ formatMetricValue(data.metric, row.value) }}</td>
              <td class="py-2 px-3 hidden md:table-cell">{{ aircraftLabel(row.aircraft) || '-' }}</td>
              <td v-if="data.metric !== 'playtime'" class="py-2 px-3 text-right hidden sm:table-cell">
                {{ formatFlightHours(row.playtime) }}
              </td>
              <td class="py-2 px-3 text-right hidden sm:table-cell">{{ row.sorties }}</td>
              <td class="py-2 px-3 text-right hidden lg:table-cell">{{ row.kills }}</td>
              <td class="py-2 px-3 text-right hidden lg:table-cell">{{ row.pvp }}</td>
              <td class="py-2 px-3 text-right hidden lg:table-cell">{{ row.crashes }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <ListPagination class="mt-4" :page="page" :pages="pages" @go="page = $event" />

      <p class="text-xs text-gray-500 mt-3">Tous serveurs VEAF confondus, d'après DCSServerBot.</p>
    </div>
  </div>
</template>

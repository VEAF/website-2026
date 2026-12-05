<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getLeaderboard } from '@/api/dcsStats'
import type { Leaderboard, LeaderboardMetric, StatsPeriod } from '@/types/dcsStats'
import { METRIC_LABELS, PERIOD_LABELS, aircraftLabel, formatFlightHours, formatMetricValue } from '@/utils/dcsStats'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'

// All VEAF servers. Criterion, period and page live in the address, so a ranking can be shared.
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
const page = computed(() => Math.max(Number.parseInt(String(route.query.page ?? '1'), 10) || 1, 1))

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
    const answer = await getLeaderboard({
      metric: metric.value,
      period: period.value,
      offset: (page.value - 1) * PAGE_SIZE,
    })
    if (request === lastRequest) data.value = answer
  } catch {
    if (request === lastRequest) error.value = true
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

watch([metric, period, page], load, { immediate: true })

function setQuery(change: Record<string, string | number>) {
  router.push({ query: { ...route.query, ...change } })
}

const hasNext = computed(() => data.value?.has_next ?? false)
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <div class="card mb-6">
      <h1 class="text-2xl font-bold mb-4"><i class="fa-solid fa-trophy mr-2"></i>Classements</h1>

      <div class="flex flex-wrap gap-2 mb-3">
        <button
          v-for="(label, key) in METRIC_LABELS"
          :key="key"
          :class="metric === key ? 'btn-primary' : 'btn-secondary'"
          class="text-sm"
          @click="setQuery({ metric: key, page: 1 })"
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
          @change="setQuery({ period: ($event.target as HTMLSelectElement).value, page: 1 })"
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
          <thead>
            <tr class="border-b bg-gray-50">
              <th class="text-right py-2 px-3 w-12">#</th>
              <th class="text-left py-2 px-3">Pilote</th>
              <th class="text-right py-2 px-3">{{ METRIC_LABELS[metric] }}</th>
              <th class="text-left py-2 px-3 hidden md:table-cell">Appareil favori</th>
              <th v-if="metric !== 'playtime'" class="text-right py-2 px-3 hidden sm:table-cell">Temps de vol</th>
              <th class="text-right py-2 px-3 hidden sm:table-cell">Sorties</th>
              <th class="text-right py-2 px-3 hidden lg:table-cell">Victoires</th>
              <th class="text-right py-2 px-3 hidden lg:table-cell">PvP</th>
              <th class="text-right py-2 px-3 hidden lg:table-cell">Crashs</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in data.rows" :key="row.rank" class="border-b hover:bg-gray-50">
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
              <td v-if="metric !== 'playtime'" class="py-2 px-3 text-right hidden sm:table-cell">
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

      <div v-if="page > 1 || hasNext" class="flex justify-between items-center mt-4">
        <button class="btn-secondary text-sm" :disabled="page <= 1" @click="setQuery({ page: page - 1 })">
          <i class="fa-solid fa-chevron-left mr-1"></i>Précédent
        </button>
        <span class="text-sm text-gray-500">Page {{ page }}</span>
        <button class="btn-secondary text-sm" :disabled="!hasNext" @click="setQuery({ page: page + 1 })">
          Suivant<i class="fa-solid fa-chevron-right ml-1"></i>
        </button>
      </div>

      <p class="text-xs text-gray-400 mt-3">Tous serveurs VEAF confondus, d'après DCSServerBot.</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { getUserSiteStats } from '@/api/dcsStats'
import type { UserSiteStats } from '@/types/dcsStats'
import TableHead from '@/components/ui/TableHead.vue'
import { useTable } from '@/composables/useTable'
import { PERIOD_LABELS, aircraftLabel, formatBotDateTime, formatDuration, formatFlightHours } from '@/utils/dcsStats'
import { shortMissionName } from '@/utils/format'
import { botDate } from '@/utils/replays'
import type { StatsPeriod } from '@/types/dcsStats'

// Per aircraft, last sessions, K/D standing and carrier record, from the bot's site statistics.
// A block the bot does not answer is hidden; the card goes when all are.
const props = defineProps<{ userId: number }>()

const CARRIER_BADGES: Record<string, string> = {
  first: 'Premier appontage',
  century: '100 appontages',
  perfect: 'Passage parfait',
  night: '10 appontages de nuit',
  wires: 'Les 4 brins',
  clean: '50 passages sans cut',
}

const data = ref<UserSiteStats | null>(null)

onMounted(async () => {
  try {
    data.value = await getUserSiteStats(props.userId)
  } catch {
    data.value = null
  }
})

const aircraft = computed(() => (data.value?.per_aircraft ?? []).slice(0, 8))
const maxAircraft = computed(() => Math.max(...aircraft.value.map((a) => a.playtime), 0))
const standing = computed(() => data.value?.standing ?? null)
const carrier = computed(() => data.value?.carrier ?? null)

const when = (time: string | null) => botDate(time)?.toISOString()
const { table: sessionTable, shown: sessions } = useTable(
  () => data.value?.recent ?? [],
  {
    date: { label: 'Date', kind: 'date', value: (s) => when(s.hop_on) },
    aircraft: { label: 'Appareil', value: (s) => (s.slot ? aircraftLabel(s.slot) : null) },
    server: { label: 'Serveur', value: (s) => s.server_name },
    mission: { label: 'Mission', value: (s) => (s.mission_name ? shortMissionName(s.mission_name) : null) },
    duration: {
      label: 'Durée', kind: 'number', value: (s) => s.playtime, format: (s) => formatDuration(Number(s)),
      unit: { label: 'min', factor: 60 }, class: 'text-right',
    },
  },
  { sort: '-date' },
)
const { table: trapTable, shown: traps } = useTable(
  () => carrier.value?.traps ?? [],
  {
    date: { label: 'Date', kind: 'date', value: (t) => when(t.time) },
    aircraft: { label: 'Appareil', value: (t) => aircraftLabel(t.unit_type) },
    grade: { label: 'Note LSO' },
    points: { label: 'Points', kind: 'number', class: 'text-right' },
    wire: { label: 'Brin', kind: 'number', descFirst: false, class: 'text-right' },
  },
  { sort: '-date' },
)

const standingBand = computed(() => {
  const s = standing.value
  if (!s?.place || !s.size) return null
  // the bot's STANDING_BANDS: a band is named only when the cohort is big enough to have it
  if (s.size >= 30 && s.place <= 10) return 'Top 10'
  if (s.size >= 8 && s.place <= Math.ceil(s.size * 0.25)) return 'Premier quart'
  if (s.size >= 4 && s.place <= Math.ceil(s.size * 0.5)) return 'Première moitié'
  return null
})

function periodLabel(period: string): string {
  return PERIOD_LABELS[period as StatsPeriod] ?? period
}

const visible = computed(
  () => !!data.value && (aircraft.value.length > 0 || data.value.recent.length > 0 || !!standing.value || !!carrier.value),
)
</script>

<template>
  <div v-if="visible && data" class="card mb-6">
    <h2 class="text-lg font-semibold mb-4">
      <i class="fa-solid fa-plane-up mr-1"></i>Carnet de vol
    </h2>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
      <!-- Per aircraft -->
      <div v-if="aircraft.length">
        <h3 class="font-bold mb-2 border-b pb-1"><i class="fa-solid fa-fighter-jet mr-1"></i> Par appareil</h3>
        <table class="w-full text-sm">
          <tbody>
            <tr v-for="a in aircraft" :key="a.aircraft" class="border-b last:border-b-0">
              <td class="py-1.5 pr-3 whitespace-nowrap">{{ aircraftLabel(a.aircraft) }}</td>
              <td class="py-1.5 w-full">
                <div class="h-2 bg-gray-100 rounded-sm">
                  <div class="h-2 bg-veaf-500 rounded-sm" :style="{ width: `${maxAircraft ? (a.playtime / maxAircraft) * 100 : 0}%` }"></div>
                </div>
              </td>
              <td class="py-1.5 pl-3 text-right text-gray-600 whitespace-nowrap" :title="`${a.sessions} sessions`">
                {{ formatFlightHours(a.playtime) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Standing -->
      <div v-if="standing && standing.place">
        <h3 class="font-bold mb-2 border-b pb-1"><i class="fa-solid fa-ranking-star mr-1"></i> Classement</h3>
        <div class="flex items-baseline gap-2">
          <span class="text-3xl font-bold text-veaf-600">{{ standing.place }}<sup class="text-base">e</sup></span>
          <span class="text-gray-600">sur {{ standing.size }} pilotes</span>
          <span v-if="standingBand" class="ml-2 inline-flex px-2 py-0.5 rounded-sm text-xs font-medium bg-green-100 text-green-800">
            {{ standingBand }}
          </span>
        </div>
        <p class="text-sm text-gray-600 mt-1">
          Ratio V/M {{ standing.value?.toFixed(2) }} · {{ standing.sorties }} sorties
        </p>
        <p class="text-xs text-gray-500 mt-2">
          {{ periodLabel(standing.period) }}, parmi les pilotes d'au moins {{ standing.floor }} sorties
          (le classement complet compte tous les pilotes).
          <router-link :to="{ name: 'leaderboard', query: { metric: 'kd_ratio', period: standing.period } }" class="text-veaf-600 hover:underline">
            Voir les classements
          </router-link>
        </p>
      </div>
    </div>

    <!-- Recent sessions -->
    <div v-if="data.recent.length" class="mb-6">
      <h3 class="font-bold mb-2 border-b pb-1"><i class="fa-solid fa-clock-rotate-left mr-1"></i> Dernières sessions</h3>
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <TableHead :table="sessionTable" cell-class="py-2 px-3" row-class="border-b bg-gray-50 text-left" />
          <tbody>
            <tr v-for="(s, i) in sessions" :key="i" class="border-b hover:bg-gray-50">
              <td class="py-2 px-3 whitespace-nowrap">{{ formatBotDateTime(s.hop_on) }}</td>
              <td class="py-2 px-3">{{ s.slot ? aircraftLabel(s.slot) : '-' }}</td>
              <td class="py-2 px-3">{{ s.server_name ?? '-' }}</td>
              <td class="py-2 px-3">{{ s.mission_name ? shortMissionName(s.mission_name) : '-' }}</td>
              <td class="py-2 px-3 text-right whitespace-nowrap">{{ s.playtime != null ? formatDuration(s.playtime) : '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Carrier -->
    <div v-if="carrier">
      <h3 class="font-bold mb-2 border-b pb-1"><i class="fa-solid fa-anchor mr-1"></i> Appontages</h3>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-3">
        <div class="border border-gray-200 rounded-md p-3 text-center">
          <div class="text-xs text-gray-500">Appontages</div>
          <div class="text-xl font-bold text-veaf-600">{{ carrier.totals.traps }}</div>
        </div>
        <div class="border border-gray-200 rounded-md p-3 text-center">
          <div class="text-xs text-gray-500">Note moyenne</div>
          <div class="text-xl font-bold text-veaf-600">{{ carrier.totals.average_points?.toFixed(2) ?? '-' }}</div>
        </div>
        <div class="border border-gray-200 rounded-md p-3 text-center">
          <div class="text-xs text-gray-500">Passages parfaits</div>
          <div class="text-xl font-bold text-veaf-600">{{ carrier.totals.perfect }}</div>
        </div>
        <div class="border border-gray-200 rounded-md p-3 text-center">
          <div class="text-xs text-gray-500">De nuit</div>
          <div class="text-xl font-bold text-veaf-600">{{ carrier.totals.night }}</div>
        </div>
      </div>

      <div v-if="carrier.achievements.length" class="flex flex-wrap gap-2 mb-3">
        <span
          v-for="b in carrier.achievements"
          :key="b.id"
          :class="b.earned ? 'bg-veaf-100 text-veaf-800' : 'bg-gray-100 text-gray-500'"
          class="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium"
          :title="b.earned ? 'Obtenu' : `${b.have} / ${b.need}`"
        >
          <i :class="b.earned ? 'fa-solid fa-medal' : 'fa-regular fa-circle'" class="mr-1"></i>
          {{ CARRIER_BADGES[b.id] ?? b.id }}
        </span>
      </div>

      <div v-if="carrier.traps.length" class="overflow-x-auto">
        <table class="w-full text-sm">
          <TableHead :table="trapTable" cell-class="py-2 px-3" row-class="border-b bg-gray-50 text-left" />
          <tbody>
            <tr v-for="(t, i) in traps" :key="i" class="border-b hover:bg-gray-50">
              <td class="py-2 px-3 whitespace-nowrap">
                {{ formatBotDateTime(t.time) }}<i v-if="t.night" class="fa-solid fa-moon ml-1 text-gray-500" title="De nuit"></i>
              </td>
              <td class="py-2 px-3">{{ aircraftLabel(t.unit_type) }}</td>
              <td class="py-2 px-3 font-mono">{{ t.grade }}</td>
              <td class="py-2 px-3 text-right">{{ t.points }}</td>
              <td class="py-2 px-3 text-right">{{ t.wire ?? '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <p class="text-xs text-gray-500 mt-3">Tous serveurs VEAF confondus, d'après DCSServerBot.</p>
  </div>
</template>

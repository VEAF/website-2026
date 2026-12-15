<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { getServerSiteStats } from '@/api/dcsStats'
import type { ActivityWindow, ServerSiteStats } from '@/types/dcsStats'
import { WEEKDAY_LABELS, aircraftLabel, formatFlightHours, shortWeekLabel } from '@/utils/dcsStats'
import BarChart from './BarChart.vue'

// Blocks the bot does not answer (route missing, error) are hidden; the card goes when all are.
const props = defineProps<{ serverName: string }>()

const WINDOWS: { value: ActivityWindow; label: string }[] = [
  { value: '90d', label: '3 mois' },
  { value: '1y', label: '1 an' },
]

const data = ref<ServerSiteStats | null>(null)
const activityWindow = ref<ActivityWindow>('90d')

let lastRequest = 0

async function load() {
  // a slow answer to an earlier window must not replace the latest; a failed one keeps what is shown
  const request = ++lastRequest
  try {
    const answer = await getServerSiteStats(props.serverName, activityWindow.value)
    if (request === lastRequest) data.value = answer
  } catch {
    // keep the previous figures (and the window buttons) on screen
  }
}

onMounted(load)
watch(activityWindow, load)

const weeks = computed(() => data.value?.activity?.weeks ?? [])
const hours = computed(() => data.value?.hours?.hours ?? [])
const aircraft = computed(() => data.value?.aircraft?.rows ?? [])
const maxAircraft = computed(() => Math.max(...aircraft.value.map((a) => a.playtime), 0))

const busiestDay = computed(() => {
  const days = data.value?.hours?.weekdays ?? []
  const best = days.reduce((a, b) => (b.seconds > a.seconds ? b : a), { dow: 0, seconds: 0, sessions: 0 })
  return best.seconds > 0 ? WEEKDAY_LABELS[best.dow - 1] : null
})

const hasHours = computed(() => hours.value.some((h) => h.seconds > 0))
const visible = computed(() => weeks.value.length > 0 || hasHours.value || aircraft.value.length > 0)
</script>

<template>
  <div v-if="visible" class="card mb-6">
    <h2 class="text-xl font-bold mb-4">
      <i class="fa-solid fa-chart-column mr-2"></i>Activité du serveur
    </h2>

    <div v-if="weeks.length" class="mb-6">
      <div class="flex items-center justify-between mb-2">
        <h3 class="font-bold"><i class="fa-solid fa-calendar-week mr-1"></i> Heures de vol par semaine</h3>
        <div class="flex gap-1">
          <button
            v-for="w in WINDOWS"
            :key="w.value"
            :class="activityWindow === w.value ? 'btn-primary' : 'btn-secondary'"
            class="text-xs px-2 py-1"
            @click="activityWindow = w.value"
          >
            {{ w.label }}
          </button>
        </div>
      </div>
      <BarChart
        :values="weeks.map((w) => w.playtime)"
        :labels="weeks.map((w) => shortWeekLabel(w.week))"
        :format="formatFlightHours"
        :label-every="weeks.length > 20 ? 4 : 1"
      />
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
      <div v-if="hasHours">
        <h3 class="font-bold mb-2"><i class="fa-solid fa-clock mr-1"></i> Heures de vol selon l'heure (UTC)</h3>
        <BarChart
          :values="hours.map((h) => h.seconds)"
          :labels="hours.map((h) => `${h.hour}h`)"
          :format="formatFlightHours"
          :label-every="3"
          height="h-32"
        />
        <p v-if="busiestDay" class="text-xs text-gray-500 mt-2">Jour le plus actif : {{ busiestDay }}</p>
      </div>

      <div v-if="aircraft.length">
        <h3 class="font-bold mb-2"><i class="fa-solid fa-fighter-jet mr-1"></i> Appareils les plus pilotés</h3>
        <table class="w-full text-sm">
          <tbody>
            <tr v-for="a in aircraft" :key="a.slot" class="border-b last:border-b-0">
              <td class="py-1.5 pr-3 whitespace-nowrap">{{ aircraftLabel(a.slot) }}</td>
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
    </div>
  </div>
</template>

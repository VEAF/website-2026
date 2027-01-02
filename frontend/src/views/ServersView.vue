<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { getDcsBotServers } from '@/api/servers'
import { useAuthStore } from '@/stores/auth'
import { formatMissionName, shortMissionName } from '@/utils/format'
import { hasLiveMap, serverLiveKey, serverMapLink } from '@/utils/campaign'
import type { DcsBotPage } from '@/types/api'
import { serverStatusLabel } from '@/utils/serverStatus'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useTableSort } from '@/composables/useTableSort'

const pageData = ref<DcsBotPage | null>(null)
const loading = ref(true)
const refreshing = ref(false)
const error = ref(false)
const auth = useAuthStore()

async function fetchData() {
  loading.value = true
  error.value = false
  try {
    pageData.value = await getDcsBotServers()
  } catch {
    error.value = true
  } finally {
    loading.value = false
  }
}

async function refreshData() {
  refreshing.value = true
  error.value = false
  try {
    pageData.value = await getDcsBotServers(true)
  } catch {
    error.value = true
  } finally {
    refreshing.value = false
  }
}

onMounted(fetchData)

// empty until a click: the order of the bot
const { sort, sorted: servers } = useTableSort(() => pageData.value?.servers ?? [], {
  name: (s) => shortName(s.name),
  status: (s) => s.status,
  theatre: (s) => s.mission?.theatre,
  mission: (s) => (s.mission ? shortMissionName(s.mission.name) : null),
  players: (s) => (s.status === 'Running' ? s.num_players : null),
  uptime: (s) => s.mission?.uptime,
})

function shortName(name: string): string {
  const parts = name.split('-', 2)
  return parts.length > 1 ? parts[1].trim() : name
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'Running':
      return 'bg-green-100 text-green-800'
    case 'Paused':
      return 'bg-yellow-100 text-yellow-800'
    case 'Shutdown':
      return 'bg-gray-200 text-gray-600'
    default:
      return 'bg-blue-100 text-blue-800'
  }
}

function statusIcon(status: string): string {
  switch (status) {
    case 'Running':
      return 'fa-solid fa-play'
    case 'Paused':
      return 'fa-solid fa-pause'
    case 'Shutdown':
      return 'fa-solid fa-stop'
    default:
      return 'fa-solid fa-question'
  }
}

function formatUptime(seconds: number): string {
  return Math.round(seconds / 60) + 'min'
}

function formatAvgPlaytime(seconds: number): string {
  return (seconds / 3600).toFixed(1) + 'h'
}
</script>

<template>
  <div>
    <AppBreadcrumb>
      <template v-if="pageData && !loading" #after>
        <router-link
          v-if="auth.canUploadMissions"
          :to="{ name: 'mission-upload' }"
          class="btn-secondary text-sm ml-auto mr-2 hidden sm:inline-block"
          data-test="mission-upload-link"
        >
          <i class="fa-solid fa-file-arrow-up mr-1"></i>Déposer une mission
        </router-link>
        <router-link
          :to="{ name: 'leaderboard' }"
          class="btn-secondary text-sm mr-2"
          :class="auth.canUploadMissions ? 'ml-auto sm:ml-0' : 'ml-auto'"
        >
          <i class="fa-solid fa-trophy mr-1"></i>Classements
        </router-link>
        <button
          @click="refreshData"
          :disabled="refreshing"
          class="btn-secondary text-sm"
        >
          <i class="fa-solid fa-sync mr-1" :class="{ 'fa-spin': refreshing }"></i>
          Rafraîchir
        </button>
      </template>
    </AppBreadcrumb>

    <div v-if="loading" class="text-center py-8 text-gray-500">Chargement...</div>

    <div v-else-if="error" class="card text-center py-8 text-red-600">
      <i class="fa-solid fa-exclamation-triangle mr-1"></i>
      Impossible de contacter le service DCSServerBot
      <button @click="fetchData" class="btn-primary text-sm ml-4">Réessayer</button>
    </div>

    <template v-else-if="pageData">
      <!-- Servers table -->
      <div class="card px-3 sm:px-6 mb-6 overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b bg-gray-50">
              <SortableTh v-model="sort" column="name" class="text-left py-2 px-1.5 sm:px-3"><i class="hidden md:inline-block fa-solid fa-hdd mr-1"></i>Serveur</SortableTh>
              <SortableTh v-model="sort" column="status" class="text-left py-2 px-1.5 sm:px-3"><i class="hidden md:inline-block fa-solid fa-power-off mr-1"></i>Statut</SortableTh>
              <SortableTh v-model="sort" column="theatre" class="hidden md:table-cell text-left py-2 px-1.5 sm:px-3"><i class="fa-solid fa-globe mr-1"></i>Théâtre</SortableTh>
              <SortableTh v-model="sort" column="mission" class="hidden md:table-cell text-left py-2 px-1.5 sm:px-3"><i class="fa-solid fa-fighter-jet mr-1"></i>Mission</SortableTh>
              <th class="hidden md:table-cell text-left py-2 px-1.5 sm:px-3"><i class="fa-solid fa-sun mr-1"></i>Heure</th>
              <SortableTh v-model="sort" column="players" desc-first class="text-center py-2 px-1.5 sm:px-3"><i class="hidden md:inline-block fa-solid fa-users mr-1"></i>Joueurs</SortableTh>
              <SortableTh v-model="sort" column="uptime" desc-first class="hidden md:table-cell text-left py-2 px-1.5 sm:px-3"><i class="fa-solid fa-clock mr-1"></i>Depuis</SortableTh>
            </tr>
          </thead>
          <tbody>
            <tr v-if="pageData.servers.length === 0">
              <td colspan="7" class="py-4 px-3 text-center text-gray-500 italic">
                Pas de serveurs disponibles
              </td>
            </tr>
            <tr
              v-for="server in servers"
              :key="server.name"
              class="border-b hover:bg-gray-50"
            >
              <td class="py-2 px-1.5 sm:px-3 font-medium">
                <RouterLink
                  :to="{ name: 'server-detail', params: { serverName: server.name } }"
                  class="text-veaf-600 hover:text-veaf-800 hover:underline"
                >
                  {{ shortName(server.name) }}
                </RouterLink>
                <!-- A single map icon (#355): the campaign map of a server whose mission says it is a campaign
                     (#356), else the live map of a running server's VMCT mission (VMCT FEAT-SITAC-LIVE-ANY-MISSION) -->
                <RouterLink
                  v-if="server.campaign_server"
                  :to="serverMapLink(server.campaign_key).to"
                  class="ml-2 text-gray-500 hover:text-veaf-600"
                  :title="serverMapLink(server.campaign_key).title"
                  :aria-label="serverMapLink(server.campaign_key).title"
                  data-test="campaign-map-link"
                >
                  <i class="fa-solid fa-map-location-dot"></i>
                </RouterLink>
                <RouterLink
                  v-else-if="hasLiveMap(server.status)"
                  :to="{ name: 'campaign', params: { campaignKey: serverLiveKey(server.name) } }"
                  class="ml-2 text-gray-500 hover:text-veaf-600"
                  title="Carte temps réel"
                  aria-label="Carte temps réel"
                  data-test="live-map-link"
                >
                  <i class="fa-solid fa-satellite-dish"></i>
                </RouterLink>
                <!-- The radio page on this server: for users who may listen (a banned user too, who listens without sending) -->
                <RouterLink
                  v-if="auth.canListenRadio"
                  :to="{ name: 'radio', query: { server: server.name } }"
                  class="ml-2 text-gray-500 hover:text-veaf-600"
                  title="Message radio"
                  aria-label="Message radio"
                  data-test="radio-link"
                >
                  <i class="fa-solid fa-tower-broadcast"></i>
                </RouterLink>
                <!-- on a phone, the mission under the name: its columns would go out of the screen -->
                <div v-if="server.mission" class="md:hidden mt-1 text-xs font-normal text-gray-600" data-test="mission-line">
                  {{ shortMissionName(server.mission.name) }}<br />
                  {{ server.mission.theatre }}<template v-if="server.mission.date_time">, {{ server.mission.mission_time ?? server.mission.date_time }}</template>
                </div>
              </td>
              <td class="py-2 px-1.5 sm:px-3">
                <span
                  :class="statusBadgeClass(server.status)"
                  class="inline-flex items-center px-2 py-0.5 rounded-sm text-xs whitespace-nowrap font-medium"
                >
                  <i :class="statusIcon(server.status)" class="mr-1"></i>
                  {{ serverStatusLabel(server.status) }}
                </span>
              </td>
              <td class="hidden md:table-cell py-2 px-1.5 sm:px-3">
                {{ server.mission ? server.mission.theatre : '-' }}
              </td>
              <td class="hidden md:table-cell py-2 px-1.5 sm:px-3" :title="server.mission ? formatMissionName(server.mission.name) : undefined">
                {{ server.mission ? shortMissionName(server.mission.name) : '-' }}
              </td>
              <td class="hidden md:table-cell py-2 px-1.5 sm:px-3">
                <template v-if="server.mission?.date_time">
                  <i
                    v-if="server.mission.sun_state"
                    :class="server.mission.sun_state.icon"
                    :style="{ color: server.mission.sun_state.color }"
                    :title="server.mission.sun_state.tooltip"
                    class="mr-1"
                  ></i>
                  <span :title="server.mission.mission_date_time ?? undefined">
                    {{ server.mission.mission_time ?? server.mission.date_time }}
                  </span>
                </template>
                <template v-else>-</template>
              </td>
              <td class="py-2 px-1.5 sm:px-3 text-center">
                {{ server.status === 'Running' ? server.num_players : '-' }}
              </td>
              <td class="hidden md:table-cell py-2 px-1.5 sm:px-3">
                {{ server.mission ? formatUptime(server.mission.uptime) : '-' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- Global statistics -->
      <div v-if="pageData.stats" class="card">
        <h2 class="text-xl font-bold mb-4">
          <i class="fa-solid fa-chart-bar mr-2"></i>Statistiques globales
        </h2>

        <!-- Primary stats row -->
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
          <div class="stat-card text-white bg-veaf-500">
            <div class="text-sm font-medium mb-1"><i class="fa-solid fa-users mr-1"></i>Joueurs total</div>
            <div class="text-3xl font-bold">{{ pageData.stats.total_players }}</div>
          </div>
          <div class="stat-card text-white bg-green-600">
            <div class="text-sm font-medium mb-1"><i class="fa-solid fa-user-check mr-1"></i>Joueurs actifs</div>
            <div class="text-3xl font-bold">{{ pageData.stats.active_players }}</div>
          </div>
          <div class="stat-card text-white bg-sky-600">
            <div class="text-sm font-medium mb-1"><i class="fa-solid fa-plane-departure mr-1"></i>Sorties</div>
            <div class="text-3xl font-bold">{{ pageData.stats.total_sorties }}</div>
          </div>
          <div class="stat-card text-white bg-gray-500">
            <div class="text-sm font-medium mb-1"><i class="fa-solid fa-hourglass-half mr-1"></i>Temps moyen</div>
            <div class="text-3xl font-bold">{{ formatAvgPlaytime(pageData.stats.avg_playtime) }}</div>
          </div>
        </div>

        <!-- Secondary stats row -->
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div class="stat-card-light">
            <div class="text-sm text-gray-600 mb-1"><i class="fa-solid fa-crosshairs mr-1"></i>Victoires</div>
            <div class="text-2xl font-bold">{{ pageData.stats.total_kills }}</div>
          </div>
          <div class="stat-card-light">
            <div class="text-sm text-gray-600 mb-1"><i class="fa-solid fa-skull mr-1"></i>Pertes</div>
            <div class="text-2xl font-bold">{{ pageData.stats.total_deaths }}</div>
          </div>
          <div class="stat-card-light">
            <div class="text-sm text-gray-600 mb-1"><i class="fa-solid fa-crosshairs mr-1"></i>Victoires PvP</div>
            <div class="text-2xl font-bold">{{ pageData.stats.total_pvp_kills }}</div>
          </div>
          <div class="stat-card-light">
            <div class="text-sm text-gray-600 mb-1"><i class="fa-solid fa-skull-crossbones mr-1"></i>Pertes PvP</div>
            <div class="text-2xl font-bold">{{ pageData.stats.total_pvp_deaths }}</div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

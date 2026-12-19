<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getReplayContext, getReplays, searchReplayPilots } from '@/api/replays'
import type { ReplayContext, ReplayList, ReplayPilot } from '@/types/replays'
import { formatBotDateTime, formatDuration } from '@/utils/dcsStats'
import { formatFileSize } from '@/utils/replays'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'

// The Tacview files the VEAF servers recorded (kept 14 days), for the members. The filters live in the address, so a
// search can be shared.
const PAGE_SIZE = 25

const route = useRoute()
const router = useRouter()

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

const server = computed(() => text(route.query.server))
const dateFrom = computed(() => text(route.query.from))
const dateTo = computed(() => text(route.query.to))
const pilot = computed(() => text(route.query.pilot))
const mine = computed(() => route.query.mine === '1')
const page = computed(() => Math.max(Number.parseInt(text(route.query.page) || '1', 10) || 1, 1))

const context = ref<ReplayContext | null>(null)
const data = ref<ReplayList | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
let lastRequest = 0

async function load() {
  // a slow answer to an earlier choice must not replace the answer to the latest one
  const request = ++lastRequest
  loading.value = true
  error.value = null
  try {
    const answer = await getReplays({
      server_name: server.value,
      date_from: dateFrom.value,
      date_to: dateTo.value,
      pilot: mine.value ? undefined : pilot.value,
      mine: mine.value,
      offset: (page.value - 1) * PAGE_SIZE,
      limit: PAGE_SIZE,
    })
    if (request === lastRequest) data.value = answer
  } catch (e: unknown) {
    if (request !== lastRequest) return
    const status = (e as { response?: { status?: number } }).response?.status
    error.value =
      status === 503
        ? "Le bot des serveurs ne répond pas pour l'instant. Réessaie dans un moment."
        : 'Impossible de charger les replays.'
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

watch([server, dateFrom, dateTo, pilot, mine, page], load, { immediate: true })

onMounted(async () => {
  try {
    context.value = await getReplayContext()
  } catch {
    context.value = { servers: [], has_player: false, pilot_name: null }
  }
})

function setQuery(change: Record<string, string | undefined>) {
  // any new filter goes back to the first page
  const merged: Record<string, unknown> = { ...route.query, ...change, page: change.page }
  router.push({ query: Object.fromEntries(Object.entries(merged).filter(([, v]) => v)) as Record<string, string> })
}

// The pilot box: suggestions from the recordings, two letters at least; the list follows once typing pauses
const pilotInput = ref(pilot.value)
const suggestions = ref<ReplayPilot[]>([])
let pilotTimer: ReturnType<typeof setTimeout> | undefined
watch(pilot, (value) => (pilotInput.value = value))
watch(pilotInput, (value) => {
  clearTimeout(pilotTimer)
  pilotTimer = setTimeout(async () => {
    const term = value.trim()
    if (term !== pilot.value) setQuery({ pilot: term })
    if (term.length < 2) {
      suggestions.value = []
      return
    }
    try {
      suggestions.value = await searchReplayPilots(term)
    } catch {
      suggestions.value = []
    }
  }, 300)
})

const pageCount = computed(() => (data.value ? Math.max(Math.ceil(data.value.total / PAGE_SIZE), 1) : 1))
const hasFilters = computed(() => !!(server.value || dateFrom.value || dateTo.value || pilot.value || mine.value))
const mineTitle = computed(() => {
  if (!context.value) return ''
  if (!context.value.has_player) return "Ton compte n'est pas encore relié à ton pilote DCS."
  if (!context.value.pilot_name) return 'Le nom de ton pilote DCS est inconnu.'
  return `Les enregistrements où vole « ${context.value.pilot_name} »`
})
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <div class="card mb-6">
      <h1 class="text-2xl font-bold mb-2"><i class="fa-solid fa-film mr-2"></i>Replays Tacview</h1>
      <p class="text-sm text-gray-600 mb-4">
        Les enregistrements Tacview de nos serveurs, gardés 14 jours. Ouvre un enregistrement pour télécharger le fichier
        entier ou ton vol seul.
      </p>

      <div class="flex flex-wrap items-end gap-3" data-test="filters">
        <div>
          <label for="replay-server" class="block text-sm text-gray-600"><i class="fa-solid fa-server mr-1"></i>Serveur</label>
          <select
            id="replay-server"
            class="input"
            :value="server"
            data-test="filter-server"
            @change="setQuery({ server: ($event.target as HTMLSelectElement).value })"
          >
            <option value="">Tous les serveurs</option>
            <option v-for="name in context?.servers ?? []" :key="name" :value="name">{{ name }}</option>
          </select>
        </div>
        <div>
          <label for="replay-from" class="block text-sm text-gray-600"><i class="fa-solid fa-calendar mr-1"></i>Du</label>
          <input
            id="replay-from"
            type="date"
            class="input"
            :value="dateFrom"
            data-test="filter-from"
            @change="setQuery({ from: ($event.target as HTMLInputElement).value })"
          />
        </div>
        <div>
          <label for="replay-to" class="block text-sm text-gray-600">Au</label>
          <input
            id="replay-to"
            type="date"
            class="input"
            :value="dateTo"
            data-test="filter-to"
            @change="setQuery({ to: ($event.target as HTMLInputElement).value })"
          />
        </div>
        <div>
          <label for="replay-pilot" class="block text-sm text-gray-600"><i class="fa-solid fa-user mr-1"></i>Pilote</label>
          <input
            id="replay-pilot"
            v-model="pilotInput"
            type="search"
            class="input"
            list="replay-pilots"
            placeholder="Nom du pilote"
            :disabled="mine"
            data-test="filter-pilot"
          />
          <datalist id="replay-pilots">
            <option v-for="p in suggestions" :key="p.name" :value="p.name" />
          </datalist>
        </div>
        <button
          type="button"
          :class="mine ? 'btn-primary' : 'btn-secondary'"
          :disabled="!context?.pilot_name"
          :title="mineTitle"
          data-test="filter-mine"
          @click="setQuery({ mine: mine ? undefined : '1' })"
        >
          <i class="fa-solid fa-plane-up mr-1"></i>Mes vols
        </button>
        <button
          v-if="hasFilters"
          type="button"
          class="btn-secondary"
          data-test="filter-clear"
          @click="router.push({ query: {} })"
        >
          <i class="fa-solid fa-xmark mr-1"></i>Effacer les filtres
        </button>
      </div>
      <p v-if="mine && context?.pilot_name" class="text-sm text-gray-500 mt-2">
        <i class="fa-solid fa-circle-info mr-1"></i>Recherche sur ton nom de pilote, « {{ context.pilot_name }} » : un
        autre pilote dont le nom le contient apparaît aussi.
      </p>
    </div>

    <div class="card">
      <div v-if="loading && !data" class="text-center py-8 text-gray-500">
        <i class="fa-solid fa-spinner fa-spin mr-2"></i>Chargement…
      </div>
      <div v-else-if="error" class="text-center py-8 text-red-600" data-test="error">
        <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ error }}
      </div>
      <div v-else-if="data && !data.indexed" class="text-center py-8 text-gray-500">
        Le bot n'indexe pas encore les enregistrements Tacview.
      </div>
      <div v-else-if="data && data.rows.length === 0" class="text-center py-8 text-gray-500" data-test="empty">
        Aucun enregistrement{{ hasFilters ? ' pour ces filtres' : '' }}.
      </div>
      <template v-else-if="data">
        <p class="text-sm text-gray-600 mb-3">{{ data.total }} enregistrement{{ data.total > 1 ? 's' : '' }}</p>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-left border-b border-gray-200">
                <th class="py-2 pr-3">Date</th>
                <th class="py-2 pr-3">Serveur</th>
                <th class="py-2 pr-3">Mission</th>
                <th class="py-2 pr-3 text-right">Durée</th>
                <th class="py-2 pr-3 text-right">Avions</th>
                <th class="py-2 text-right">Taille</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="r in data.rows"
                :key="r.id"
                class="border-b border-gray-100 hover:bg-gray-50 cursor-pointer"
                data-test="replay-row"
                @click="router.push({ name: 'replay-detail', params: { id: r.id } })"
              >
                <td class="py-2 pr-3 whitespace-nowrap">
                  <router-link :to="{ name: 'replay-detail', params: { id: r.id } }" class="text-veaf-600 hover:underline">
                    {{ formatBotDateTime(r.recorded_at) }}
                  </router-link>
                </td>
                <td class="py-2 pr-3">{{ r.server_name ?? '-' }}</td>
                <td class="py-2 pr-3">{{ r.title ?? '-' }}</td>
                <td class="py-2 pr-3 text-right whitespace-nowrap">{{ formatDuration(r.duration) }}</td>
                <td class="py-2 pr-3 text-right">{{ r.aircraft }}</td>
                <td class="py-2 text-right whitespace-nowrap">{{ formatFileSize(r.size) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="pageCount > 1" class="flex justify-center items-center gap-3 mt-4">
          <button
            class="btn-secondary text-sm"
            :disabled="page <= 1"
            @click="setQuery({ page: String(page - 1) })"
          >
            <i class="fa-solid fa-chevron-left mr-1"></i>Précédents
          </button>
          <span class="text-sm text-gray-600">Page {{ page }} / {{ pageCount }}</span>
          <button
            class="btn-secondary text-sm"
            :disabled="page >= pageCount"
            data-test="next-page"
            @click="setQuery({ page: String(page + 1) })"
          >
            Suivants<i class="fa-solid fa-chevron-right ml-1"></i>
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

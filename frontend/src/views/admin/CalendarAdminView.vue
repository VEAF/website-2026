<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { getAdminEvents, restoreAdminEvent } from '@/api/calendar'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import type { AdminEvent } from '@/types/calendar'
import { useToast } from '@/composables/useToast'
import { useConfirm } from '@/composables/useConfirm'

const toast = useToast()
const { confirm } = useConfirm()

// localStorage persistence helpers
const STORAGE_PREFIX = 'admin.events.'

function loadStorage<T>(key: string, defaultValue: T): T {
  const raw = localStorage.getItem(STORAGE_PREFIX + key)
  if (raw === null) return defaultValue
  try { return JSON.parse(raw) } catch { return defaultValue }
}

function saveStorage(key: string, value: unknown): void {
  localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value))
}

// Data
const events = ref<AdminEvent[]>([])
const total = ref(0)
const loading = ref(false)

// Search and filters (restored from localStorage)
const searchInput = ref(loadStorage<string>('search', ''))
const search = ref(loadStorage<string>('search', ''))
const typeFilter = ref(loadStorage<number | null>('typeFilter', null))
const deletedFilter = ref(loadStorage<boolean | null>('deletedFilter', null))
const dateFrom = ref(loadStorage<string>('dateFrom', ''))
const dateTo = ref(loadStorage<string>('dateTo', ''))
const simFilter = ref(loadStorage<'dcs' | 'bms' | null>('simFilter', null))
const sort = ref(loadStorage<string>('sort', '-start_date'))
const currentPage = ref(loadStorage<number>('currentPage', 1))
const pageSize = ref(loadStorage<number>('pageSize', 50))
const pageSizeOptions = [10, 20, 50, 100]

let searchTimeout: ReturnType<typeof setTimeout> | null = null

function onSearchInput() {
  if (searchTimeout) clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    search.value = searchInput.value
  }, 300)
}

const typeOptions = [
  { value: 1, label: 'Training' },
  { value: 2, label: 'Mission' },
  { value: 3, label: 'OPEX' },
  { value: 4, label: 'Meeting' },
  { value: 5, label: 'Maintenance' },
  { value: 6, label: 'ATC / GCI' },
]

const totalPages = computed(() => Math.ceil(total.value / pageSize.value))

let lastRequest = 0

async function loadEvents() {
  const request = ++lastRequest
  loading.value = true
  try {
    const params: Record<string, string | number | boolean> = {
      skip: (currentPage.value - 1) * pageSize.value,
      limit: pageSize.value,
    }
    if (search.value) params.search = search.value
    if (typeFilter.value !== null) params.type = typeFilter.value
    if (deletedFilter.value !== null) params.deleted = deletedFilter.value
    if (dateFrom.value) params.date_from = dateFrom.value
    if (dateTo.value) params.date_to = dateTo.value
    if (simFilter.value !== null) params.sim = simFilter.value
    params.sort = sort.value

    const result = await getAdminEvents(params)
    if (request !== lastRequest) return // a later choice was asked meanwhile
    events.value = result.items
    total.value = result.total
    // Auto-correct if current page is beyond results
    const maxPage = Math.max(1, Math.ceil(result.total / pageSize.value))
    if (currentPage.value > maxPage) {
      currentPage.value = maxPage
      await loadEvents()
      return
    }
  } catch (e) {
    if (request !== lastRequest) return
    toast.error(e)
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

async function handleRestore(event: AdminEvent) {
  const ok = await confirm(`Restaurer l'événement « ${event.title} » ?`, {
    button: { label: 'Restaurer', icon: 'fa-solid fa-rotate-left', tone: 'primary' },
  })
  if (!ok) return
  try {
    await restoreAdminEvent(event.id)
    toast.success('Événement restauré avec succès')
    await loadEvents()
  } catch (e) {
    toast.error(e)
  }
}

function formatDateTime(dateStr: string | null): string {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  return d.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function goToPage(page: number) {
  if (page < 1 || page > totalPages.value) return
  currentPage.value = page
  loadEvents()
}

watch([simFilter, sort, search, typeFilter, deletedFilter, dateFrom, dateTo, pageSize], () => {
  currentPage.value = 1
  loadEvents()
})

// Persist all filter/pagination state to localStorage
watch([simFilter, sort, search, typeFilter, deletedFilter, dateFrom, dateTo, currentPage, pageSize], () => {
  saveStorage('search', search.value)
  saveStorage('typeFilter', typeFilter.value)
  saveStorage('deletedFilter', deletedFilter.value)
  saveStorage('simFilter', simFilter.value)
  saveStorage('dateFrom', dateFrom.value)
  saveStorage('dateTo', dateTo.value)
  saveStorage('sort', sort.value)
  saveStorage('currentPage', currentPage.value)
  saveStorage('pageSize', pageSize.value)
})

onMounted(loadEvents)
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <!-- Search & Filters -->
    <div class="flex flex-col sm:flex-row gap-3 mb-4">
      <div class="relative flex-1">
        <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
        <input
          :value="searchInput"
          type="text"
          class="input pl-9 w-full"
          placeholder="Rechercher par titre..."
          @input="searchInput = ($event.target as HTMLInputElement).value; onSearchInput()"
        />
      </div>
      <select
        aria-label="Type"
        :value="typeFilter ?? ''"
        class="input w-full sm:w-48"
        @change="typeFilter = ($event.target as HTMLSelectElement).value === '' ? null : Number(($event.target as HTMLSelectElement).value)"
      >
        <option value="">Tous les types</option>
        <option v-for="opt in typeOptions" :key="opt.value" :value="opt.value">
          {{ opt.label }}
        </option>
      </select>
      <select
        aria-label="Actifs ou supprimés"
        :value="deletedFilter === null ? '' : deletedFilter ? 'true' : 'false'"
        class="input w-full sm:w-48"
        @change="deletedFilter = ($event.target as HTMLSelectElement).value === '' ? null : ($event.target as HTMLSelectElement).value === 'true'"
      >
        <option value="">Tous</option>
        <option value="false">Actifs seulement</option>
        <option value="true">Supprimés seulement</option>
      </select>
      <select v-model="simFilter" class="input w-full sm:w-48" aria-label="Simulateur" data-test="filter-sim">
        <option :value="null">Tous les simulateurs</option>
        <option value="dcs">DCS</option>
        <option value="bms">BMS</option>
      </select>
    </div>
    <div class="flex flex-col sm:flex-row gap-3 mb-4">
      <div class="flex items-center gap-2">
        <label class="text-sm text-gray-600 whitespace-nowrap" for="date-from">Du</label>
        <input
          id="date-from"
          v-model="dateFrom"
          type="date"
          class="input"
        />
      </div>
      <div class="flex items-center gap-2">
        <label class="text-sm text-gray-600 whitespace-nowrap" for="date-to">Au</label>
        <input
          id="date-to"
          v-model="dateTo"
          type="date"
          class="input"
        />
      </div>
    </div>

    <!-- Events table -->
    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <SortableTh v-model="sort" column="start_date" desc-first class="p-2">Début</SortableTh>
            <SortableTh v-model="sort" column="end_date" desc-first class="p-2">Fin</SortableTh>
            <SortableTh v-model="sort" column="title" class="p-2">Titre</SortableTh>
            <SortableTh v-model="sort" column="type" class="p-2">Type</SortableTh>
            <SortableTh v-model="sort" column="sim_dcs" desc-first class="p-2">DCS</SortableTh>
            <SortableTh v-model="sort" column="sim_bms" desc-first class="p-2">BMS</SortableTh>
            <SortableTh v-model="sort" column="map" class="p-2">Carte</SortableTh>
            <SortableTh v-model="sort" column="owner" class="p-2">Créateur</SortableTh>
            <SortableTh v-model="sort" column="deleted" desc-first class="p-2">Supprimé</SortableTh>
            <th class="p-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !events.length">
            <td colspan="10" class="p-4 text-center text-gray-500">Chargement...</td>
          </tr>
          <tr v-else-if="!events.length">
            <td colspan="10" class="p-4 text-center text-gray-500">Aucun événement</td>
          </tr>
          <tr
            v-for="ev in events"
            :key="ev.id"
            class="border-b hover:bg-gray-50"
            :class="{ 'opacity-50': ev.deleted }"
          >
            <td class="p-2 whitespace-nowrap">{{ formatDateTime(ev.start_date) }}</td>
            <td class="p-2 whitespace-nowrap">{{ formatDateTime(ev.end_date) }}</td>
            <td class="p-2 font-medium">{{ ev.title }}</td>
            <td class="p-2">
              <span
                class="inline-block px-2 py-0.5 rounded-full text-xs font-medium text-white"
                :style="{ backgroundColor: ev.type_color ?? '#6b7280' }"
              >
                {{ ev.type_as_string }}
              </span>
            </td>
            <td class="p-2">{{ ev.sim_dcs ? 'oui' : 'non' }}</td>
            <td class="p-2">{{ ev.sim_bms ? 'oui' : 'non' }}</td>
            <td class="p-2">{{ ev.map_name ?? '-' }}</td>
            <td class="p-2">{{ ev.owner_nickname ?? '-' }}</td>
            <td class="p-2">
              <span
                class="inline-block px-2 py-0.5 rounded-full text-xs font-medium"
                :class="ev.deleted ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'"
              >
                {{ ev.deleted ? 'oui' : 'non' }}
              </span>
            </td>
            <td class="p-2 whitespace-nowrap">
              <RouterLink
                :to="`/calendar/${ev.id}`"
                class="text-veaf-600 hover:text-veaf-800 text-sm mr-3"
                title="Voir l'événement"
              >
                <i class="fa-solid fa-eye"></i>
              </RouterLink>
              <button
                v-if="ev.deleted"
                class="text-green-600 hover:text-green-800 text-sm"
                title="Restaurer"
                @click="handleRestore(ev)"
              >
                <i class="fa-solid fa-trash-arrow-up"></i>
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- Pagination -->
      <div class="flex items-center justify-between p-3 border-t">
        <div class="flex items-center gap-3">
          <span class="text-sm text-gray-600">
            {{ total }} événement{{ total > 1 ? 's' : '' }}
          </span>
          <select
            aria-label="Nombre de lignes par page"
            :value="pageSize"
            class="input text-sm py-1 w-auto"
            @change="pageSize = Number(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="size in pageSizeOptions" :key="size" :value="size">
              {{ size }} / page
            </option>
          </select>
        </div>
        <div v-if="totalPages > 1" class="flex items-center space-x-2">
          <button
            class="btn-secondary text-sm"
            :disabled="currentPage <= 1"
            @click="goToPage(currentPage - 1)"
          >
            <i class="fa-solid fa-chevron-left mr-1"></i>Précédent
          </button>
          <span class="text-sm text-gray-600">
            Page {{ currentPage }} sur {{ totalPages }}
          </span>
          <button
            class="btn-secondary text-sm"
            :disabled="currentPage >= totalPages"
            @click="goToPage(currentPage + 1)"
          >
            Suivant<i class="fa-solid fa-chevron-right ml-1"></i>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

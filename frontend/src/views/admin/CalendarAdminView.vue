<script setup lang="ts">
import { getAdminEvents, restoreAdminEvent } from '@/api/calendar'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import ListPagination from '@/components/ui/ListPagination.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import type { AdminEvent } from '@/types/calendar'
import { useToast } from '@/composables/useToast'
import { useConfirm } from '@/composables/useConfirm'
import { usePaginatedList } from '@/composables/usePaginatedList'
import { useStoredRef } from '@/composables/useStoredRef'

const toast = useToast()
const { confirm } = useConfirm()

// Search and filters (restored from localStorage)
const typeFilter = useStoredRef<number | null>('admin.events.typeFilter', null)
const deletedFilter = useStoredRef<boolean | null>('admin.events.deletedFilter', null)
const dateFrom = useStoredRef<string>('admin.events.dateFrom', '')
const dateTo = useStoredRef<string>('admin.events.dateTo', '')
const simFilter = useStoredRef<'dcs' | 'bms' | null>('admin.events.simFilter', null)

const typeOptions = [
  { value: 1, label: 'Training' },
  { value: 2, label: 'Mission' },
  { value: 3, label: 'OPEX' },
  { value: 4, label: 'Meeting' },
  { value: 5, label: 'Maintenance' },
  { value: 6, label: 'ATC / GCI' },
]

const {
  items: events, total, loading, searchInput, onSearchInput, sort,
  currentPage, pageSize, totalPages, goToPage, load: loadEvents,
} = usePaginatedList({
  fetch: (page) =>
    getAdminEvents({
      ...page,
      type: typeFilter.value ?? undefined,
      deleted: deletedFilter.value ?? undefined,
      date_from: dateFrom.value || undefined,
      date_to: dateTo.value || undefined,
      sim: simFilter.value ?? undefined,
    }),
  filters: [typeFilter, deletedFilter, dateFrom, dateTo, simFilter],
  sort: useStoredRef('admin.events.sort', '-start_date'),
  search: useStoredRef('admin.events.search', ''),
  currentPage: useStoredRef('admin.events.currentPage', 1),
  pageSize: useStoredRef('admin.events.pageSize', 50),
})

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
</script>

<template>
  <div>
    <AppBreadcrumb />

    <!-- Search & Filters -->
    <div class="flex flex-col sm:flex-row gap-3 mb-4">
      <div class="relative flex-1">
        <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
        <input
          :value="searchInput"
          type="text"
          class="input pl-9 w-full"
          placeholder="Rechercher par titre..."
          @input="onSearchInput"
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

      <ListPagination
        v-model:page-size="pageSize"
        :page="currentPage"
        :pages="totalPages"
        class="p-3 border-t"
        @go="goToPage"
      >
        {{ total }} événement{{ total > 1 ? 's' : '' }}
      </ListPagination>
    </div>
  </div>
</template>

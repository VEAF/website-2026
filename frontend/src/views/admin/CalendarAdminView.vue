<script setup lang="ts">
import { getAdminEvents, restoreAdminEvent } from '@/api/calendar'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import ListPagination from '@/components/ui/ListPagination.vue'
import TableHead from '@/components/ui/TableHead.vue'
import type { AdminEvent } from '@/types/calendar'
import { useToast } from '@/composables/useToast'
import { useConfirm } from '@/composables/useConfirm'
import { usePaginatedList } from '@/composables/usePaginatedList'
import { useStoredRef } from '@/composables/useStoredRef'
import { formatDayTime } from '@/utils/format'
import type { Columns } from '@/utils/table'

const toast = useToast()
const { confirm } = useConfirm()


const typeOptions = [
  { value: 1, label: 'Training' },
  { value: 2, label: 'Mission' },
  { value: 3, label: 'OPEX' },
  { value: 4, label: 'Meeting' },
  { value: 5, label: 'Maintenance' },
  { value: 6, label: 'ATC / GCI' },
]

const columns: Columns = {
  start_date: { label: 'Début', kind: 'date' },
  end_date: { label: 'Fin', kind: 'date' },
  title: { label: 'Titre' },
  type: { label: 'Type', format: (v) => typeOptions.find((t) => t.value === v)?.label ?? 'Inconnu' },
  sim_dcs: { label: 'DCS', kind: 'flag' },
  sim_bms: { label: 'BMS', kind: 'flag' },
  map: { label: 'Carte' },
  owner: { label: 'Créateur' },
  deleted: { label: 'Supprimé', kind: 'flag' },
  actions: { label: 'Actions', kind: 'actions' },
}

const {
  items: events, total, loading, searchInput, onSearchInput, table,
  currentPage, pageSize, totalPages, goToPage, load: loadEvents,
} = usePaginatedList({
  url: '/admin/events',
  columns,
  fetch: getAdminEvents,
  sort: useStoredRef('admin.events.sort', '-start_date'),
  search: useStoredRef('admin.events.search', ''),
  filters: useStoredRef('admin.events.filters', {}),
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
    </div>

    <!-- Events table -->
    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <TableHead :table="table" />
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
            <td class="p-2 whitespace-nowrap">{{ formatDayTime(ev.start_date) }}</td>
            <td class="p-2 whitespace-nowrap">{{ formatDayTime(ev.end_date) }}</td>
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

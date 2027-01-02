<script setup lang="ts">
import { ref } from 'vue'
import { useRoute } from 'vue-router'
import {
  getAdminRecruitmentEvents,
  updateAdminRecruitmentEvent,
  deleteAdminRecruitmentEvent,
} from '@/api/recruitment'
import type { AdminRecruitmentEvent } from '@/api/recruitment'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import ListPagination from '@/components/ui/ListPagination.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useToast } from '@/composables/useToast'
import { useConfirm } from '@/composables/useConfirm'
import { usePaginatedList } from '@/composables/usePaginatedList'
import { useStoredRef } from '@/composables/useStoredRef'

const toast = useToast()
const { confirm } = useConfirm()
const route = useRoute()

// Search and filters
const initialSearch = typeof route.query.search === 'string' ? route.query.search : ''
const typeFilter = ref<number | null>(null)
// a search opens on its first page, not on the page of the last visit
const rememberedPage = useStoredRef('admin.activities.currentPage', 1)
if (initialSearch) rememberedPage.value = 1

const typeOptions = [
  { value: 1, label: 'Candidature' },
  { value: 2, label: 'Présentation' },
  { value: 3, label: 'Promotion' },
  { value: 4, label: 'Activité' },
  { value: 5, label: 'Invité' },
  { value: 6, label: 'Compte désactivé' },
]

// Edit form
const showEditForm = ref(false)
const editingEventId = ref<number | null>(null)
const editForm = ref({
  comment: '' as string | null,
  event_at: '' as string | null,
})

function typeClass(type: number): string {
  switch (type) {
    case 1: return 'bg-blue-100 text-blue-800'
    case 2: return 'bg-purple-100 text-purple-800'
    case 3: return 'bg-green-100 text-green-800'
    case 4: return 'bg-yellow-100 text-yellow-800'
    case 5: return 'bg-gray-100 text-gray-800'
    case 6: return 'bg-red-100 text-red-800'
    default: return 'bg-gray-100 text-gray-800'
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

function toDatetimeLocal(dateStr: string | null): string {
  if (!dateStr) return ''
  const d = new Date(dateStr)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const {
  items: events, total, loading, searchInput, onSearchInput, sort,
  currentPage, pageSize, totalPages, goToPage, load: loadEvents,
} = usePaginatedList({
  fetch: (page) => getAdminRecruitmentEvents({ ...page, type: typeFilter.value ?? undefined }),
  filters: [typeFilter],
  sort: useStoredRef('admin.activities.sort', '-event_at'),
  search: ref(initialSearch),
  currentPage: rememberedPage,
  pageSize: useStoredRef('admin.activities.pageSize', 50),
})

function openEdit(event: AdminRecruitmentEvent) {
  editingEventId.value = event.id
  editForm.value = {
    comment: event.comment ?? '',
    event_at: toDatetimeLocal(event.event_at),
  }
  showEditForm.value = true
}

async function handleEditSubmit() {
  if (!editingEventId.value) return
  loading.value = true
  try {
    const payload = {
      comment: editForm.value.comment || null,
      event_at: editForm.value.event_at ? new Date(editForm.value.event_at).toISOString() : null,
    }
    await updateAdminRecruitmentEvent(editingEventId.value, payload)
    toast.success('Activité modifiée avec succès')
    showEditForm.value = false
    await loadEvents()
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

async function handleDelete(event: AdminRecruitmentEvent) {
  const label = `l'activité « ${event.type_as_string} » de ${event.user_nickname ?? 'inconnu'}`
  const ok = await confirm(`Supprimer ${label} ? Cette action est irréversible.`)
  if (!ok) return
  try {
    await deleteAdminRecruitmentEvent(event.id)
    toast.success('Activité supprimée avec succès')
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
          placeholder="Rechercher par pseudo..."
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
    </div>

    <!-- Edit form -->
    <div v-if="showEditForm" class="card mb-6">
      <h3 class="text-lg font-semibold mb-4">Modifier l'activité</h3>
      <form class="space-y-4" @submit.prevent="handleEditSubmit">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label for="edit-form-event-at" class="label">Date</label>
            <input id="edit-form-event-at" v-model="editForm.event_at" type="datetime-local" class="input" />
          </div>
          <div>
            <label for="edit-form-comment" class="label">Commentaire</label>
            <input id="edit-form-comment" v-model="editForm.comment" type="text" class="input" maxlength="255" />
          </div>
        </div>
        <div class="flex justify-end space-x-3">
          <button type="button" class="btn-secondary" @click="showEditForm = false">
            <i class="fa-solid fa-xmark mr-1"></i>Annuler
          </button>
          <button type="submit" class="btn-primary" :disabled="loading">
            <i class="fa-solid fa-floppy-disk mr-1"></i>{{ loading ? 'Enregistrement...' : 'Modifier' }}
          </button>
        </div>
      </form>
    </div>

    <!-- Activities table -->
    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <SortableTh v-model="sort" column="user" class="p-2">Utilisateur</SortableTh>
            <SortableTh v-model="sort" column="type" class="p-2">Type</SortableTh>
            <SortableTh v-model="sort" column="event_at" desc-first class="p-2">Date</SortableTh>
            <SortableTh v-model="sort" column="comment" class="p-2">Commentaire</SortableTh>
            <SortableTh v-model="sort" column="validator" class="p-2">Validateur</SortableTh>
            <th class="p-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !events.length">
            <td colspan="6" class="p-4 text-center text-gray-500">Chargement...</td>
          </tr>
          <tr v-else-if="!events.length">
            <td colspan="6" class="p-4 text-center text-gray-500">Aucune activité</td>
          </tr>
          <tr
            v-for="event in events"
            :key="event.id"
            class="border-b hover:bg-gray-50"
          >
            <td class="p-2 font-medium">{{ event.user_nickname ?? '-' }}</td>
            <td class="p-2">
              <span
                class="inline-block px-2 py-0.5 rounded-full text-xs font-medium"
                :class="typeClass(event.type)"
              >
                {{ event.type_as_string }}
              </span>
            </td>
            <td class="p-2 whitespace-nowrap">{{ formatDateTime(event.event_at) }}</td>
            <td class="p-2 max-w-xs truncate" :title="event.comment ?? ''">
              {{ event.comment ?? '-' }}
            </td>
            <td class="p-2">{{ event.validator_nickname ?? '-' }}</td>
            <td class="p-2 whitespace-nowrap">
              <button
                class="text-veaf-600 hover:text-veaf-800 text-sm mr-3"
                title="Modifier"
                @click="openEdit(event)"
              >
                <i class="fa-solid fa-edit"></i>
              </button>
              <button
                class="text-red-600 hover:text-red-800 text-sm"
                title="Supprimer"
                @click="handleDelete(event)"
              >
                <i class="fa-solid fa-trash"></i>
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
        {{ total }} activité{{ total > 1 ? 's' : '' }}
      </ListPagination>
    </div>
  </div>
</template>

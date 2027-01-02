<script setup lang="ts">
import { ref, computed } from 'vue'
import { getAdminFiles, deleteAdminFile } from '@/api/files'
import type { AdminFile } from '@/api/files'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import ListPagination from '@/components/ui/ListPagination.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useToast } from '@/composables/useToast'
import { useConfirm } from '@/composables/useConfirm'
import { usePaginatedList } from '@/composables/usePaginatedList'
import { useStoredRef } from '@/composables/useStoredRef'

const toast = useToast()
const { confirm } = useConfirm()

// Search and filters (restored from localStorage)
const typeFilter = useStoredRef<number | null>('admin.files.typeFilter', null)

const typeOptions = [
  { value: 1, label: 'Image' },
  { value: 2, label: 'PDF' },
  { value: 0, label: 'Inconnu' },
]

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 o'
  const units = ['o', 'Ko', 'Mo', 'Go']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return (bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1) + ' ' + units[i]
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

function fileUrl(uuid: string): string {
  return `/api/files/${uuid}`
}

// Image preview hover
const hoveredFile = ref<AdminFile | null>(null)
const previewPos = ref({ x: 0, y: 0 })

function onImageMouseEnter(event: MouseEvent, file: AdminFile) {
  hoveredFile.value = file
  updatePreviewPos(event)
}

function onImageMouseMove(event: MouseEvent) {
  updatePreviewPos(event)
}

function onImageMouseLeave() {
  hoveredFile.value = null
}

function updatePreviewPos(event: MouseEvent) {
  const offset = 16
  const viewportWidth = window.innerWidth
  const viewportHeight = window.innerHeight

  // Reasonable maximum bounds for the preview size to keep it on-screen.
  // Adjust these if the preview is known to be larger/smaller.
  const previewMaxWidth = 400
  const previewMaxHeight = 400

  const rawX = event.clientX + offset
  const rawY = event.clientY + offset

  const minX = offset
  const minY = offset
  const maxX = Math.max(minX, viewportWidth - previewMaxWidth)
  const maxY = Math.max(minY, viewportHeight - previewMaxHeight)

  const clampedX = Math.min(Math.max(rawX, minX), maxX)
  const clampedY = Math.min(Math.max(rawY, minY), maxY)

  previewPos.value = { x: clampedX, y: clampedY }
}

const {
  items: files, total, answer, loading, searchInput, onSearchInput, sort,
  currentPage, pageSize, totalPages, goToPage, load: loadFiles,
} = usePaginatedList({
  fetch: (page) => getAdminFiles({ ...page, type: typeFilter.value ?? undefined }),
  filters: [typeFilter],
  sort: useStoredRef('admin.files.sort', '-created_at'),
  search: useStoredRef('admin.files.search', ''),
  currentPage: useStoredRef('admin.files.currentPage', 1),
  pageSize: useStoredRef('admin.files.pageSize', 50),
})
const totalSize = computed(() => answer.value?.total_size ?? 0)

async function handleDelete(file: AdminFile) {
  const name = file.original_name || file.uuid
  const ok = await confirm(`Supprimer le fichier « ${name} » ? Cette action est irréversible.`)
  if (!ok) return
  try {
    await deleteAdminFile(file.id)
    toast.success('Fichier supprimé avec succès')
    await loadFiles()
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
          placeholder="Rechercher par UUID ou nom de fichier..."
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

    <!-- Files table -->
    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <th class="p-2">Aperçu</th>
            <SortableTh v-model="sort" column="original_name" class="p-2">Nom original</SortableTh>
            <th class="p-2">UUID</th>
            <SortableTh v-model="sort" column="type" class="p-2">Type</SortableTh>
            <SortableTh v-model="sort" column="size" desc-first class="p-2">Taille</SortableTh>
            <SortableTh v-model="sort" column="owner" class="p-2">Propriétaire</SortableTh>
            <SortableTh v-model="sort" column="created_at" desc-first class="p-2">Créé le</SortableTh>
            <th class="p-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !files.length">
            <td colspan="8" class="p-4 text-center text-gray-500">Chargement...</td>
          </tr>
          <tr v-else-if="!files.length">
            <td colspan="8" class="p-4 text-center text-gray-500">Aucun fichier</td>
          </tr>
          <tr
            v-for="file in files"
            :key="file.id"
            class="border-b hover:bg-gray-50"
          >
            <td class="p-2">
              <div v-if="file.type === 1" class="relative">
                <img
                  :src="fileUrl(file.uuid)"
                  class="w-10 h-10 object-cover rounded-sm cursor-pointer"
                  loading="lazy"
                  @mouseenter="onImageMouseEnter($event, file)"
                  @mousemove="onImageMouseMove"
                  @mouseleave="onImageMouseLeave"
                />
              </div>
              <i v-else-if="file.type === 2" class="fa-solid fa-file-pdf text-red-500 text-xl"></i>
              <i v-else class="fa-solid fa-file text-gray-400 text-xl"></i>
            </td>
            <td class="p-2 font-medium">{{ file.original_name ?? '-' }}</td>
            <td class="p-2 font-mono text-xs text-gray-500" :title="file.uuid">
              {{ file.uuid.substring(0, 8) }}...
            </td>
            <td class="p-2">
              <span
                class="inline-block px-2 py-0.5 rounded-full text-xs font-medium"
                :class="{
                  'bg-blue-100 text-blue-800': file.type === 1,
                  'bg-red-100 text-red-800': file.type === 2,
                  'bg-gray-100 text-gray-800': file.type !== 1 && file.type !== 2,
                }"
              >
                {{ file.type_as_string ?? 'inconnu' }}
              </span>
            </td>
            <td class="p-2 whitespace-nowrap">{{ formatFileSize(file.size) }}</td>
            <td class="p-2">{{ file.owner_nickname ?? '-' }}</td>
            <td class="p-2 whitespace-nowrap">{{ formatDateTime(file.created_at) }}</td>
            <td class="p-2 whitespace-nowrap">
              <a
                :href="fileUrl(file.uuid)"
                target="_blank"
                class="text-veaf-600 hover:text-veaf-800 text-sm mr-3"
                title="Télécharger"
              >
                <i class="fa-solid fa-download"></i>
              </a>
              <button
                class="text-red-600 hover:text-red-800 text-sm"
                title="Supprimer"
                @click="handleDelete(file)"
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
        {{ total }} fichier{{ total > 1 ? 's' : '' }}
        <span v-if="totalSize > 0" class="text-gray-500">&mdash; {{ formatFileSize(totalSize) }}</span>
      </ListPagination>
    </div>

    <!-- Image preview tooltip -->
    <Teleport to="body">
      <div
        v-if="hoveredFile"
        class="fixed z-50 pointer-events-none rounded-lg shadow-xl border border-gray-200 bg-white p-1 overflow-hidden"
        :style="{ left: previewPos.x + 'px', top: previewPos.y + 'px' }"
      >
        <img
          :src="fileUrl(hoveredFile.uuid)"
          class="max-w-xs max-h-64 object-contain rounded-sm"
        />
      </div>
    </Teleport>
  </div>
</template>

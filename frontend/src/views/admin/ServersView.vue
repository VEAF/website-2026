<script setup lang="ts">
import { ref, watch, onMounted } from 'vue'
import { getAdminServers, createAdminServer, updateAdminServer, deleteAdminServer } from '@/api/servers'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import type { Server, ServerCreate } from '@/types/api'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'

const { confirm } = useConfirm()
const toast = useToast()

// Data
const servers = ref<Server[]>([])
const total = ref(0)
const loading = ref(false)

// Search
const searchInput = ref('')
const search = ref('')
let searchTimeout: ReturnType<typeof setTimeout> | null = null

const sort = ref('name')

// Pagination
const currentPage = ref(1)
const pageSize = 50
const totalPages = ref(1)

// Form
const showForm = ref(false)
const editingServerId = ref<number | null>(null)
const codeManuallyEdited = ref(false)
const serverForm = ref<ServerCreate>({
  name: '',
  code: '',
  dcsbot_name: null,
  sitac_recording: false,
  mission_upload: false,
})

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function onNameInput() {
  if (!codeManuallyEdited.value) {
    serverForm.value.code = slugify(serverForm.value.name)
  }
}

function onCodeInput() {
  codeManuallyEdited.value = true
}

function onSearchInput(event: Event) {
  const value = (event.target as HTMLInputElement).value
  searchInput.value = value
  if (searchTimeout) clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    search.value = value
  }, 300)
}

let lastRequest = 0

async function loadServers() {
  const request = ++lastRequest
  loading.value = true
  try {
    const params: Record<string, unknown> = {
      skip: (currentPage.value - 1) * pageSize,
      limit: pageSize,
    }
    if (search.value) params.search = search.value
    params.sort = sort.value

    const result = await getAdminServers(params as Parameters<typeof getAdminServers>[0])
    if (request !== lastRequest) return // a later choice was asked meanwhile
    servers.value = result.items
    total.value = result.total
    totalPages.value = Math.max(1, Math.ceil(result.total / pageSize))
  } catch (e) {
    if (request !== lastRequest) return
    toast.error(e)
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

watch([sort, search], () => {
  currentPage.value = 1
  loadServers()
})

function goToPage(page: number) {
  currentPage.value = page
  loadServers()
}

function openNew() {
  editingServerId.value = null
  codeManuallyEdited.value = false
  serverForm.value = { name: '', code: '', dcsbot_name: null, sitac_recording: false, mission_upload: false }
  showForm.value = true
}

function openEdit(s: Server) {
  editingServerId.value = s.id
  codeManuallyEdited.value = true
  serverForm.value = {
    name: s.name,
    code: s.code,
    dcsbot_name: s.dcsbot_name,
    sitac_recording: s.sitac_recording,
    mission_upload: s.mission_upload,
  }
  showForm.value = true
}

async function handleSubmit() {
  loading.value = true
  try {
    if (editingServerId.value) {
      await updateAdminServer(editingServerId.value, serverForm.value)
      toast.success('Serveur modifié avec succès')
    } else {
      await createAdminServer(serverForm.value)
      toast.success('Serveur créé avec succès')
    }
    showForm.value = false
    await loadServers()
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

async function handleDelete(s: Server) {
  if (!(await confirm(`Supprimer le serveur "${s.name}" ?`))) return
  loading.value = true
  try {
    await deleteAdminServer(s.id)
    toast.success('Serveur supprimé avec succès')
    await loadServers()
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

onMounted(loadServers)
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <!-- Search & Actions -->
    <div class="flex flex-wrap gap-4 mb-4">
      <div class="relative flex-1 min-w-[200px]">
        <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"></i>
        <input
          :value="searchInput"
          @input="onSearchInput"
          type="text"
          placeholder="Rechercher par nom ou code..."
          class="input pl-9 w-full"
        />
      </div>
      <button class="btn-primary" @click="openNew">
        <i class="fa-solid fa-plus mr-1"></i>Ajouter un serveur
      </button>
    </div>

    <!-- Server form -->
    <div v-if="showForm" class="card mb-6">
      <h3 class="text-lg font-semibold mb-4">
        {{ editingServerId ? 'Modifier le serveur' : 'Ajouter un serveur' }}
      </h3>
      <form class="space-y-4" @submit.prevent="handleSubmit">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label for="server-form-name" class="label">Nom</label>
            <input id="server-form-name" v-model="serverForm.name" @input="onNameInput" type="text" class="input" maxlength="64" required />
            <p class="text-xs text-gray-500 mt-1">Nom d'affichage du serveur</p>
          </div>
          <div>
            <label for="server-form-code" class="label">Code</label>
            <input id="server-form-code" v-model="serverForm.code" @input="onCodeInput" type="text" class="input" maxlength="64" required />
            <p class="text-xs text-gray-500 mt-1">Identifiant technique (auto-généré depuis le nom)</p>
          </div>
          <div>
            <label for="server-form-dcsbot-name" class="label">Nom côté DCSServerBot</label>
            <input id="server-form-dcsbot-name" v-model="serverForm.dcsbot_name" type="text" class="input" maxlength="255" />
            <p class="text-xs text-gray-500 mt-1">Nom exact affiché par le bot (page Serveurs DCS), pour relier ce serveur au serveur en ligne</p>
          </div>
          <div>
            <label class="flex items-center gap-2">
              <input v-model="serverForm.sitac_recording" type="checkbox" data-testid="server-sitac-recording" />
              <span>Enregistrer la SITAC de ce serveur</span>
            </label>
            <p class="text-xs text-gray-500 mt-1">
              Mémoire des deux dernières heures dès qu'un joueur est connecté, magnétoscope et programmations sur sa carte.
              Demande le nom côté DCSServerBot.
            </p>
          </div>
          <div>
            <label class="flex items-center gap-2">
              <input v-model="serverForm.mission_upload" type="checkbox" data-testid="server-mission-upload" />
              <span>Recevoir des missions depuis le site</span>
            </label>
            <p class="text-xs text-gray-500 mt-1">
              La page « Déposer une mission » propose ce serveur. Demande le nom côté DCSServerBot.
            </p>
          </div>
        </div>

        <div class="flex justify-end space-x-3">
          <button type="button" class="btn-secondary" @click="showForm = false">
            <i class="fa-solid fa-xmark mr-1"></i>Annuler
          </button>
          <button type="submit" class="btn-primary" :disabled="loading">
            <i class="fa-solid fa-floppy-disk mr-1"></i>{{ loading ? 'Enregistrement...' : editingServerId ? 'Modifier' : 'Créer' }}
          </button>
        </div>
      </form>
    </div>

    <!-- Servers table -->
    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <SortableTh v-model="sort" column="name" class="p-2">Nom</SortableTh>
            <SortableTh v-model="sort" column="code" class="p-2">Code</SortableTh>
            <th class="p-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!servers.length">
            <td colspan="3" class="p-4 text-center text-gray-500">Aucun serveur</td>
          </tr>
          <tr v-for="s in servers" :key="s.id" class="border-b hover:bg-gray-50">
            <td class="p-2 font-medium">{{ s.name }}</td>
            <td class="p-2 font-mono text-xs">{{ s.code }}</td>
            <td class="p-2 space-x-3">
              <button class="text-veaf-600 hover:text-veaf-800 text-sm" title="Modifier" @click="openEdit(s)">
                <i class="fa-solid fa-edit"></i>
              </button>
              <button class="text-red-600 hover:text-red-800 text-sm" title="Supprimer" @click="handleDelete(s)">
                <i class="fa-solid fa-trash"></i>
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- Pagination -->
      <div v-if="totalPages > 1" class="flex items-center justify-between p-3 border-t">
        <span class="text-sm text-gray-600">{{ total }} serveur(s) au total</span>
        <div class="flex items-center space-x-2">
          <button
            class="btn-secondary text-sm"
            :disabled="currentPage <= 1"
            @click="goToPage(currentPage - 1)"
          >
            <i class="fa-solid fa-chevron-left mr-1"></i>Précédent
          </button>
          <span class="text-sm text-gray-600">Page {{ currentPage }} sur {{ totalPages }}</span>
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

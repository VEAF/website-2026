<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import {
  getMissionUploadPage,
  getServerMissions,
  uploadMission,
  type MissionUploadPage,
  type ServerMissions,
} from '@/api/missionUpload'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useTableSort } from '@/composables/useTableSort'
import { useToast } from '@/composables/useToast'

// A .miz sent to a DCS server through the bot. The backend checks the right, the server, the folder and the file again.

const { confirm } = useConfirm()
const toast = useToast()

const page = ref<MissionUploadPage | null>(null)
const pageError = ref<string | null>(null)
const serverId = ref<number | null>(null)
const content = ref<ServerMissions | null>(null)
const contentError = ref<string | null>(null)
const folder = ref('')
const file = ref<File | null>(null)
const fileError = ref<string | null>(null)
const dragging = ref(false)
const progress = ref<number | null>(null) // the share sent, 0 to 1, while an upload runs
const sent = ref<{ path: string; server: string } | null>(null)

const { sort, sorted: recent } = useTableSort(
  () => page.value?.recent ?? [],
  {
    at: (u) => u.at,
    server: (u) => u.server_name,
    path: (u) => u.path,
    size: (u) => u.size_bytes,
    user: (u) => u.user_nickname,
  },
  '-at',
)

// Where the one-off missions go on the private servers
const DEFAULT_FOLDER = 'oneshot'

const path = computed(() => (folder.value ? `${folder.value}/${file.value?.name}` : (file.value?.name ?? '')))
// Windows does not tell capitals apart
const exists = computed(
  () => !!file.value && !!content.value?.missions.some((m) => m.toLowerCase() === path.value.toLowerCase()),
)

function detail(e: unknown): { reason?: string; message?: string } {
  const found = axios.isAxiosError(e) ? e.response?.data?.detail : null
  return found && typeof found === 'object' ? found : {}
}

function failure(e: unknown, fallback: string): string {
  if (axios.isAxiosError(e) && e.response?.status === 413) return tooLarge()
  return detail(e).message ?? fallback
}

function tooLarge(): string {
  return `La mission dépasse ${page.value?.max_mb} Mo.`
}

async function loadPage(refresh = false) {
  pageError.value = null
  try {
    page.value = await getMissionUploadPage()
    if (serverId.value === null && page.value.servers.length === 1) serverId.value = page.value.servers[0].id
  } catch (e) {
    if (!refresh) pageError.value = failure(e, 'Impossible de charger la page.')
  }
}

/** `refresh`: after an upload, what is shown and chosen stays, even when the reading fails. */
async function loadServer(refresh = false) {
  const asked = serverId.value
  if (!refresh) content.value = null
  contentError.value = null
  if (asked === null) return
  try {
    const found = await getServerMissions(asked)
    if (asked !== serverId.value) return
    content.value = found
    if (!refresh || !found.folders.includes(folder.value))
      folder.value = found.folders.includes(DEFAULT_FOLDER) ? DEFAULT_FOLDER : ''
  } catch (e) {
    if (!refresh && asked === serverId.value) contentError.value = failure(e, 'Impossible de lire les dossiers de ce serveur.')
  }
}

watch(serverId, () => {
  sent.value = null
  loadServer()
})
onMounted(() => loadPage())

function pick(picked: File | undefined) {
  if (!picked || progress.value !== null) return
  file.value = null
  fileError.value = null
  sent.value = null
  if (!picked.name.toLowerCase().endsWith('.miz')) fileError.value = 'Choisis un fichier .miz.'
  else if (page.value && picked.size > page.value.max_mb * 1024 * 1024) fileError.value = tooLarge()
  else file.value = picked
}

function onPicked(event: Event) {
  const input = event.target as HTMLInputElement
  pick(input.files?.[0])
  input.value = ''
}

function onDrop(event: DragEvent) {
  dragging.value = false
  pick(event.dataTransfer?.files[0])
}

function askReplace(): Promise<boolean> {
  return confirm(`« ${path.value} » existe déjà sur ce serveur. La remplacer ?`, {
    button: { label: 'Remplacer', icon: 'fa-solid fa-file-arrow-up' },
  })
}

async function send(overwrite: boolean) {
  if (!file.value || serverId.value === null) return
  progress.value = 0
  let replace = false
  try {
    const done = await uploadMission(serverId.value, file.value, {
      folder: folder.value,
      overwrite,
      onProgress: (share) => (progress.value = share),
    })
    sent.value = { path: done, server: page.value?.servers.find((s) => s.id === serverId.value)?.name ?? '' }
    file.value = null
    toast.success('Mission déposée')
    await Promise.all([loadPage(true), loadServer(true)])
  } catch (e) {
    // put there by someone else since the list was read
    if (detail(e).reason === 'file_exists' && !overwrite) replace = true
    else toast.error(failure(e, "La mission n'a pas pu être déposée."))
  } finally {
    progress.value = null
  }
  if (replace && (await askReplace())) await send(true)
}

async function submit() {
  if (exists.value && !(await askReplace())) return
  await send(exists.value)
}

function megabytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`
}

function when(at: string): string {
  return new Date(at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
}
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <div v-if="pageError" class="card py-8 text-center text-red-600" data-testid="page-error">
      <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ pageError }}
    </div>
    <div v-else-if="!page" class="text-center py-8 text-gray-500">Chargement...</div>

    <template v-else>
      <div class="card mb-6">
        <h1 class="text-xl font-bold mb-1">Déposer une mission</h1>
        <p class="text-sm text-gray-600 mb-4">
          La mission est copiée sur le serveur, sans être lancée. Pour la lancer, utilise
          <code>/mission load</code> sur Discord.
        </p>

        <p v-if="!page.servers.length" class="text-gray-500" data-testid="no-server">
          Aucun serveur ne reçoit de missions pour le moment. Un administrateur les choisit dans Administration &gt; Serveurs.
        </p>

        <form v-else class="space-y-4" @submit.prevent="submit">
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label class="label" for="mission-server">Serveur</label>
              <select id="mission-server" v-model="serverId" class="input" :disabled="progress !== null" required>
                <option :value="null" disabled>Choisir un serveur</option>
                <option v-for="s in page.servers" :key="s.id" :value="s.id">{{ s.name }}</option>
              </select>
            </div>
            <div>
              <label class="label" for="mission-folder">Dossier</label>
              <select id="mission-folder" v-model="folder" class="input" :disabled="!content || progress !== null">
                <option v-for="f in content?.folders ?? []" :key="f" :value="f">{{ f || '(dossier principal)' }}</option>
              </select>
              <p v-if="contentError" class="text-sm text-red-600 mt-1" data-testid="server-error">{{ contentError }}</p>
            </div>
          </div>

          <label
            class="block cursor-pointer rounded-md border-2 border-dashed p-8 text-center focus-within:border-veaf-500"
            :class="dragging ? 'border-veaf-500 bg-veaf-50' : 'border-gray-300 hover:bg-gray-50'"
            data-testid="drop"
            @dragover.prevent="dragging = true"
            @dragleave.prevent="dragging = false"
            @drop.prevent="onDrop"
          >
            <i class="fa-solid fa-file-arrow-up text-3xl text-gray-400 mb-2"></i>
            <span v-if="file" class="block font-medium break-all">{{ file.name }} ({{ megabytes(file.size) }})</span>
            <span v-else class="block">Glisse ton fichier .miz ici, ou clique pour le choisir</span>
            <span class="block text-xs text-gray-500 mt-1">{{ page.max_mb }} Mo au maximum</span>
            <input type="file" accept=".miz" class="sr-only" :disabled="progress !== null" @change="onPicked" />
          </label>
          <p v-if="fileError" class="text-sm text-red-600" data-testid="file-error">{{ fileError }}</p>
          <p v-if="exists" class="text-sm text-warning-700" data-testid="exists">
            <i class="fa-solid fa-triangle-exclamation mr-1"></i>Une mission du même nom est déjà dans ce dossier.
          </p>

          <div class="flex items-center justify-end gap-4">
            <div v-if="progress !== null" class="flex-1" role="status">
              <div class="h-2 rounded-sm bg-gray-200">
                <div class="h-2 rounded-sm bg-veaf-500" :style="{ width: `${Math.round(progress * 100)}%` }"></div>
              </div>
              <p class="text-xs text-gray-600 mt-1">
                {{ progress < 1 ? `Envoi : ${Math.round(progress * 100)} %` : 'Copie sur le serveur…' }}
              </p>
            </div>
            <button type="submit" class="btn-primary" :disabled="!file || !content || progress !== null">
              <i class="fa-solid fa-file-arrow-up mr-1"></i>Déposer
            </button>
          </div>
        </form>

        <p v-if="sent" class="mt-4 rounded-md bg-green-100 p-3 text-green-800 break-all" data-testid="sent" role="status">
          <i class="fa-solid fa-check mr-1"></i>« {{ sent.path }} » est sur {{ sent.server }}.
        </p>
      </div>

      <div v-if="page.recent.length" class="card overflow-x-auto">
        <h2 class="text-lg font-semibold mb-2">Derniers dépôts</h2>
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b bg-gray-50 text-left">
              <SortableTh v-model="sort" column="at" desc-first class="py-2 px-3">Date</SortableTh>
              <SortableTh v-model="sort" column="server" class="py-2 px-3">Serveur</SortableTh>
              <SortableTh v-model="sort" column="path" class="py-2 px-3">Mission</SortableTh>
              <SortableTh v-model="sort" column="size" desc-first class="py-2 px-3">Taille</SortableTh>
              <SortableTh v-model="sort" column="user" class="py-2 px-3">Par</SortableTh>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in recent" :key="u.at + u.path" class="border-b">
              <td class="py-2 px-3 whitespace-nowrap">{{ when(u.at) }}</td>
              <td class="py-2 px-3">{{ u.server_name }}</td>
              <td class="py-2 px-3 break-all">
                {{ u.path }}
                <span v-if="!u.confirmed" class="text-warning-700" title="Le bot n'a pas répondu : la mission est peut-être sur le serveur">
                  (non confirmé)
                </span>
              </td>
              <td class="py-2 px-3 whitespace-nowrap">{{ megabytes(u.size_bytes) }}</td>
              <td class="py-2 px-3">{{ u.user_nickname }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

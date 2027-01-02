<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import { deleteRecording, getRecordingExportLink, getReplayList, importRecording, setRecordingKeep } from '@/api/sitacReplay'
import SortableTh from '@/components/ui/SortableTh.vue'
import type { ReplayItem, ReplayList } from '@/types/sitacReplay'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import { flightOf, lengthLabel, spansOf } from '@/utils/bufferTimeline'
import { formatFileSize } from '@/utils/replays'
import { SITAC_ORIGINS as ORIGINS, SITAC_RADIO as RADIO } from '@/utils/sitacRecordings'

// The SITAC tab of the Replays page (VMCT FEAT-REPLAYS-ONE-PAGE 01), the SITAC's recordings (VMCT
// FEAT-SITAC-FLIGHT-RECORDING 03): the rule of the Replays page (D10), a member sees the
// recordings where one of their aircraft flew, ROLE_REPLAYS_ALL all of them; ROLE_SITAC_BUFFER sees the memory of the
// last two hours of each recorded server. The backend enforces all of it: the page only shows what it is given.
// Ticket 04: ROLE_SITAC_RECORDINGS_ADMIN sees them all, exports, imports, deletes and keeps them; anyone opens an
// exported file from their PC (`SitacLocalReplayView`, D19).
const PAGE_SIZE = 50

const { confirm } = useConfirm()
const toast = useToast()
const busy = ref<number | null>(null)
const importing = ref<number | null>(null) // the share sent, 0 to 1, while an import runs

function failure(e: unknown, fallback: string): string {
  const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
  if (detail && typeof detail === 'object' && typeof detail.message === 'string') return detail.message
  if (axios.isAxiosError(e) && e.response?.status === 413) return 'Le fichier est trop gros pour être importé.'
  if (detail && typeof detail === 'object' && detail.reason === 'recording_in_progress')
    return 'Cet enregistrement est en cours : arrête-le d’abord.'
  if (detail && typeof detail === 'object' && detail.reason === 'radio_pending')
    return 'La radio est en cours de copie dans cet enregistrement : réessaie dans quelques minutes.'
  return typeof detail === 'string' ? detail : fallback
}

async function exportRecording(r: ReplayItem) {
  busy.value = r.id
  try {
    // the browser downloads the zip straight to the disk, through a link signed for a few minutes
    window.location.assign(await getRecordingExportLink(r.id))
  } catch (e) {
    toast.error(failure(e, 'Impossible d’exporter cet enregistrement.'))
  } finally {
    busy.value = null
  }
}

async function toggleKeep(r: ReplayItem) {
  busy.value = r.id
  try {
    await setRecordingKeep(r.id, !r.keep)
    r.keep = !r.keep
    toast.success(r.keep ? 'Enregistrement gardé au-delà de 30 jours.' : 'Il partira avec les autres, 30 jours après son enregistrement.')
  } catch (e) {
    toast.error(failure(e, 'Impossible de changer la conservation.'))
  } finally {
    busy.value = null
  }
}

async function remove(r: ReplayItem) {
  const ok = await confirm(
    `Supprimer l'enregistrement du ${when(r.started_at)} sur ${r.server_name} ? Il disparaît pour tout le monde, radio comprise ; ceux qui l'ont téléchargé gardent leur fichier.`,
  )
  if (!ok) return
  busy.value = r.id
  try {
    await deleteRecording(r.id)
    toast.success('Enregistrement supprimé.')
    await load()
  } catch (e) {
    toast.error(failure(e, 'Impossible de supprimer cet enregistrement.'))
  } finally {
    busy.value = null
  }
}

async function importPicked(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  importing.value = 0
  try {
    await importRecording(file, (done) => (importing.value = done))
    toast.success('Enregistrement importé : il est dans la liste, pour tous ceux qui ont le droit de le voir.')
    page.value = 1
    await load()
  } catch (e) {
    toast.error(failure(e, 'Impossible d’importer ce fichier.'))
  } finally {
    importing.value = null
  }
}

const data = ref<ReplayList | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
const page = ref(1)
const server = ref('')
const sort = ref('-started_at')
let lastRequest = 0

async function load() {
  const request = ++lastRequest
  loading.value = true
  try {
    const answer = await getReplayList({
      server: server.value || undefined,
      sort: sort.value,
      skip: (page.value - 1) * PAGE_SIZE,
      limit: PAGE_SIZE,
    })
    if (request !== lastRequest) return // a later choice was asked meanwhile
    data.value = answer
    error.value = null
  } catch (e) {
    if (request !== lastRequest) return
    const status = axios.isAxiosError(e) ? e.response?.status : null
    error.value = status === 403 ? 'Réservé aux membres.' : 'Impossible de charger les enregistrements.'
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

watch([server, sort], () => go(1))

function go(to: number) {
  page.value = to
  void load()
}

const pages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / PAGE_SIZE)))
const unlinked = computed(() => !!data.value && !data.value.see_all && !data.value.has_player)

function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '—'
}

function duration(since: string, until: string | null): string {
  if (!until) return '—'
  return lengthLabel(Date.parse(until) - Date.parse(since))
}

function flight(segments: { since: string; until: string }[]): string {
  return lengthLabel(flightOf(spansOf(segments)))
}

onMounted(load)
</script>

<template>
  <div>
    <div class="card mb-6">
      <p class="text-sm text-gray-600">
        La carte de campagne telle qu'elle a été vue : chaque camp, le maître du jeu, les zones, les tâches et les fiches
        des contrôleurs, avec la radio. Un enregistrement est gardé 30 jours.
        <template v-if="data && !data.see_all">Tu vois ceux où tu as volé.</template>
      </p>
      <div class="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <RouterLink :to="{ name: 'sitac-local-replay' }" class="btn-secondary px-3 py-1" data-testid="open-local">
          <i class="fa-solid fa-folder-open mr-1"></i>Ouvrir un fichier de mon PC
        </RouterLink>
        <label
          v-if="data?.can_manage"
          class="btn-secondary cursor-pointer px-3 py-1"
          :class="importing !== null ? 'opacity-60' : ''"
          data-testid="import"
        >
          <i :class="['fa-solid mr-1', importing !== null ? 'fa-spinner fa-spin' : 'fa-file-import']"></i>
          {{ importing !== null ? `Import en cours… ${Math.round(importing * 100)} %` : 'Importer un enregistrement' }}
          <input type="file" accept=".zip,application/zip" class="hidden" :disabled="importing !== null" @change="importPicked" />
        </label>
      </div>
    </div>

    <div v-if="loading && !data" class="card py-8 text-center text-gray-500">
      <i class="fa-solid fa-spinner fa-spin mr-2"></i>Chargement…
    </div>
    <div v-else-if="error" class="card py-8 text-center text-red-600" data-testid="recordings-error">
      <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ error }}
    </div>
    <template v-else-if="data">
      <div v-if="data.can_watch_buffer" class="card mb-6" data-testid="buffers">
        <h2 class="mb-1 text-lg font-semibold"><i class="fa-solid fa-clock-rotate-left mr-2"></i>Mémoire des deux dernières heures</h2>
        <p class="mb-3 text-sm text-gray-600">
          Chaque serveur enregistré garde ses deux dernières heures de vol. Revois-les, et sauvegarde le passage qui
          t'intéresse si tu as le rôle d'enregistrement.
        </p>
        <ul class="divide-y divide-gray-100">
          <li v-for="b in data.buffers" :key="b.server_id" class="flex flex-wrap items-center gap-3 py-2" data-testid="buffer-row">
            <span class="w-40 font-medium">{{ b.server_name }}</span>
            <span class="flex-1 text-sm text-gray-600">
              <template v-if="b.segments.length">
                {{ flight(b.segments) }} de vol, de {{ when(b.since) }} à {{ when(b.until) }}<template v-if="b.mission"> · {{ b.mission }}</template>
              </template>
              <template v-else>Vide : elle se remplit dès qu'un joueur est sur le serveur.</template>
            </span>
            <RouterLink
              v-if="b.segments.length"
              :to="{ name: 'sitac-buffer-replay', params: { serverId: b.server_id } }"
              class="btn-primary px-3 py-1 text-sm"
              data-testid="buffer-watch"
            >
              <i class="fa-solid fa-play mr-1"></i>Revoir
            </RouterLink>
          </li>
        </ul>
      </div>

      <div class="card">
        <div v-if="unlinked" class="py-6 text-gray-700" data-testid="unlinked">
          <p class="mb-2">
            <i class="fa-solid fa-link-slash mr-2"></i>Ton compte du site n'est pas encore relié à ton pilote DCS : il n'y a
            donc aucun enregistrement à te montrer.
          </p>
          <p class="text-sm text-gray-600">
            Pour le relier, connecte-toi au site avec Discord, puis tape <code>/linkme</code> sur le Discord VEAF. Le lien
            se fait tout seul dans l'heure. Si ça ne marche pas, demande à un administrateur.
          </p>
        </div>
        <div v-else-if="data.items.length === 0 && !server" class="py-8 text-center text-gray-500" data-testid="recordings-empty">
          Aucun enregistrement{{ data.see_all ? '' : ' où tu as volé' }}.
        </div>
        <template v-else>
          <div class="mb-3 flex flex-wrap items-center gap-3 text-sm text-gray-600">
            <span>{{ data.total }} enregistrement{{ data.total > 1 ? 's' : '' }}</span>
            <select
              v-if="data.servers.length > 1 || server"
              v-model="server"
              class="input w-auto"
              aria-label="Serveur"
              data-testid="filter-server"
            >
              <option value="">Tous les serveurs</option>
              <option v-for="name in data.servers" :key="name" :value="name">{{ name }}</option>
            </select>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b border-gray-200 text-left">
                  <SortableTh v-model="sort" column="started_at" desc-first class="py-2 pr-3">Date</SortableTh>
                  <SortableTh v-model="sort" column="server" class="py-2 pr-3">Serveur</SortableTh>
                  <SortableTh v-model="sort" column="mission" class="py-2 pr-3">Mission</SortableTh>
                  <SortableTh v-model="sort" column="duration" desc-first class="py-2 pr-3 text-right">Durée</SortableTh>
                  <SortableTh v-model="sort" column="origin" class="py-2 pr-3">Origine</SortableTh>
                  <th class="py-2 pr-3">Radio</th>
                  <SortableTh v-model="sort" column="size" desc-first class="py-2 text-right">Taille</SortableTh>
                  <th v-if="data.can_manage" class="py-2 pl-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in data.items" :key="r.id" class="border-b border-gray-100 hover:bg-gray-50" data-testid="recording-row">
                  <td class="py-2 pr-3 whitespace-nowrap">
                    <RouterLink :to="{ name: 'sitac-replay', params: { id: r.id } }" class="text-veaf-700 hover:underline">
                      <i class="fa-solid fa-play mr-1 text-xs"></i>{{ when(r.started_at) }}
                    </RouterLink>
                    <span v-if="r.status === 'recording'" class="ml-1 text-xs text-red-600"><i class="fa-solid fa-circle text-[8px]"></i> en cours</span>
                    <span v-if="r.keep" class="ml-1 text-xs text-amber-700" title="Gardé au-delà de 30 jours"><i class="fa-solid fa-thumbtack"></i></span>
                  </td>
                  <td class="py-2 pr-3">{{ r.server_name }}</td>
                  <td class="py-2 pr-3">{{ r.mission ?? '—' }}</td>
                  <td class="py-2 pr-3 text-right whitespace-nowrap">{{ duration(r.started_at, r.ended_at) }}</td>
                  <td class="py-2 pr-3">{{ ORIGINS[r.origin] ?? r.origin }}<template v-if="r.by"> · {{ r.by }}</template></td>
                  <td class="py-2 pr-3">{{ RADIO[r.radio_status ?? 'none'] ?? '—' }}</td>
                  <td class="py-2 text-right whitespace-nowrap">{{ formatFileSize(r.size_bytes) }}</td>
                  <td v-if="data.can_manage" class="py-2 pl-3 text-right whitespace-nowrap" data-testid="recording-actions">
                    <template v-if="r.status !== 'recording'">
                      <button
                        class="px-1 text-gray-600 hover:text-veaf-700"
                        title="Télécharger (zip)"
                        aria-label="Télécharger (zip)"
                        :disabled="busy === r.id"
                        data-testid="recording-export"
                        @click="exportRecording(r)"
                      >
                        <i class="fa-solid fa-download"></i>
                      </button>
                      <button
                        class="px-1"
                        :class="r.keep ? 'text-amber-600 hover:text-amber-800' : 'text-gray-400 hover:text-gray-700'"
                        :title="r.keep ? 'Gardé au-delà de 30 jours : cliquer pour le laisser partir' : 'Garder au-delà de 30 jours'"
                        :aria-label="r.keep ? 'Ne plus garder au-delà de 30 jours' : 'Garder au-delà de 30 jours'"
                        :aria-pressed="r.keep"
                        :disabled="busy === r.id"
                        data-testid="recording-keep"
                        @click="toggleKeep(r)"
                      >
                        <i class="fa-solid fa-thumbtack"></i>
                      </button>
                      <button
                        class="px-1 text-gray-400 hover:text-red-600"
                        title="Supprimer"
                        aria-label="Supprimer"
                        :disabled="busy === r.id"
                        data-testid="recording-delete"
                        @click="remove(r)"
                      >
                        <i class="fa-solid fa-trash"></i>
                      </button>
                    </template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-if="pages > 1" class="mt-3 flex items-center justify-end gap-2 text-sm">
            <button class="btn-secondary px-2 py-1" :disabled="page <= 1" @click="go(page - 1)">Précédent</button>
            <span>{{ page }} / {{ pages }}</span>
            <button class="btn-secondary px-2 py-1" :disabled="page >= pages" @click="go(page + 1)">Suivant</button>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

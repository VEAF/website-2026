<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import axios from 'axios'
import { getReplayList } from '@/api/sitacReplay'
import type { ReplayList } from '@/types/sitacReplay'
import { flightOf, lengthLabel, spansOf } from '@/utils/bufferTimeline'
import { formatFileSize } from '@/utils/replays'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'

// The SITAC's recordings (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): the rule of the Replays page (D10), a member sees the
// recordings where one of their aircraft flew, ROLE_REPLAYS_ALL all of them; ROLE_SITAC_BUFFER sees the memory of the
// last two hours of each recorded server. The backend enforces all of it: the page only shows what it is given.
const PAGE_SIZE = 50

const data = ref<ReplayList | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
const page = ref(1)

async function load() {
  loading.value = true
  try {
    data.value = await getReplayList({ skip: (page.value - 1) * PAGE_SIZE, limit: PAGE_SIZE })
    error.value = null
  } catch (e) {
    const status = axios.isAxiosError(e) ? e.response?.status : null
    error.value = status === 403 ? 'Réservé aux membres.' : 'Impossible de charger les enregistrements.'
  } finally {
    loading.value = false
  }
}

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

const ORIGINS: Record<string, string> = {
  buffer: 'Mémoire',
  recorder: 'Magnétoscope',
  schedule: 'Programmation',
}
const RADIO: Record<string, string> = {
  saved: 'Avec la radio',
  pending: 'Radio en cours de copie',
  none: 'Sans radio',
  failed: 'Radio non copiée',
}

onMounted(load)
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <div class="card mb-6">
      <h1 class="mb-2 text-2xl font-bold"><i class="fa-solid fa-map-location-dot mr-2"></i>Enregistrements de la SITAC</h1>
      <p class="text-sm text-gray-600">
        La carte de campagne telle qu'elle a été vue : chaque camp, le maître du jeu, les zones, les tâches et les fiches
        des contrôleurs, avec la radio. Un enregistrement est gardé 30 jours.
        <template v-if="data && !data.see_all">Tu vois ceux où tu as volé.</template>
      </p>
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
        <div v-else-if="data.items.length === 0" class="py-8 text-center text-gray-500" data-testid="recordings-empty">
          Aucun enregistrement{{ data.see_all ? '' : ' où tu as volé' }}.
        </div>
        <template v-else>
          <p class="mb-3 text-sm text-gray-600">{{ data.total }} enregistrement{{ data.total > 1 ? 's' : '' }}</p>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="border-b border-gray-200 text-left">
                  <th class="py-2 pr-3">Date</th>
                  <th class="py-2 pr-3">Serveur</th>
                  <th class="py-2 pr-3">Mission</th>
                  <th class="py-2 pr-3 text-right">Durée</th>
                  <th class="py-2 pr-3">Origine</th>
                  <th class="py-2 pr-3">Radio</th>
                  <th class="py-2 text-right">Taille</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in data.items" :key="r.id" class="border-b border-gray-100 hover:bg-gray-50" data-testid="recording-row">
                  <td class="py-2 pr-3 whitespace-nowrap">
                    <RouterLink :to="{ name: 'sitac-replay', params: { id: r.id } }" class="text-veaf-700 hover:underline">
                      <i class="fa-solid fa-play mr-1 text-xs"></i>{{ when(r.started_at) }}
                    </RouterLink>
                    <span v-if="r.status === 'recording'" class="ml-1 text-xs text-red-600"><i class="fa-solid fa-circle text-[8px]"></i> en cours</span>
                  </td>
                  <td class="py-2 pr-3">{{ r.server_name }}</td>
                  <td class="py-2 pr-3">{{ r.mission ?? '—' }}</td>
                  <td class="py-2 pr-3 text-right whitespace-nowrap">{{ duration(r.started_at, r.ended_at) }}</td>
                  <td class="py-2 pr-3">{{ ORIGINS[r.origin] ?? r.origin }}<template v-if="r.by"> · {{ r.by }}</template></td>
                  <td class="py-2 pr-3">{{ RADIO[r.radio_status ?? 'none'] ?? '—' }}</td>
                  <td class="py-2 text-right whitespace-nowrap">{{ formatFileSize(r.size_bytes) }}</td>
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

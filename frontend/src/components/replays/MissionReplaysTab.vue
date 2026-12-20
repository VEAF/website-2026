<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import { getReplays } from '@/api/replays'
import { getServers } from '@/api/servers'
import { getReplayList } from '@/api/sitacReplay'
import type { ReplayRecording } from '@/types/replays'
import type { ReplayItem } from '@/types/sitacReplay'
import { formatDuration } from '@/utils/dcsStats'
import { formatReplayPeriod } from '@/utils/replays'
import { dayOf, groupByMission, type ServerNames } from '@/utils/replayMissions'
import { SITAC_ORIGINS, SITAC_RADIO } from '@/utils/sitacRecordings'

// The « Par mission » tab of the Replays page (VMCT FEAT-REPLAYS-ONE-PAGE 03): one row per Tacview file (one mission run
// of one server), with under it the SITAC's recordings whose time overlaps it; the SITAC recordings whose Tacview file
// is gone (kept as long as the bot's `delete_after` says, the SITAC 30 days) under their server and day. Both lists are read whole, each with its own right
// (the backend's): the page only groups what it is given, so a row holds only what the visitor may see.
const props = defineProps<{
  /** the visitor may read the Tacview list (a member, ROLE_REPLAYS_ALL) */
  tacview: boolean
}>()

const PAGE_SIZE = 20 // mission runs per page
const BATCH = 100 // the most either list gives at once
const BATCHES_MAX = 20 // 2 000 entries: far more than 14 (or 30) days hold

const tacviewRows = ref<ReplayRecording[]>([])
const sitacItems = ref<ReplayItem[]>([])
const servers = ref<ServerNames[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const tacviewError = ref<string | null>(null)
const unlinked = ref(false)

async function allTacview(): Promise<ReplayRecording[]> {
  const rows: ReplayRecording[] = []
  for (let batch = 0; batch < BATCHES_MAX; batch++) {
    const answer = await getReplays({ offset: rows.length, limit: BATCH })
    rows.push(...answer.rows)
    if (answer.rows.length === 0 || rows.length >= answer.total) break
  }
  return rows
}

async function allSitac(): Promise<{ items: ReplayItem[]; unlinked: boolean }> {
  const items: ReplayItem[] = []
  let unlinked = false
  for (let batch = 0; batch < BATCHES_MAX; batch++) {
    const answer = await getReplayList({ skip: items.length, limit: BATCH })
    unlinked = !answer.see_all && !answer.has_player
    items.push(...answer.items)
    if (answer.items.length === 0 || items.length >= answer.total) break
  }
  return { items, unlinked }
}

async function load() {
  loading.value = true
  error.value = null
  tacviewError.value = null
  // the server names only match the two lists: without them, a server is matched by its name alone
  const names = getServers().catch(() => [] as ServerNames[])
  const tacview = props.tacview ? allTacview() : Promise.resolve([] as ReplayRecording[])
  const [sitacAnswer, tacviewAnswer] = await Promise.allSettled([allSitac(), tacview])
  servers.value = await names
  if (sitacAnswer.status === 'rejected') {
    const status = axios.isAxiosError(sitacAnswer.reason) ? sitacAnswer.reason.response?.status : null
    error.value = status === 403 ? 'Réservé aux membres.' : 'Impossible de charger les enregistrements.'
  } else {
    sitacItems.value = sitacAnswer.value.items
    unlinked.value = sitacAnswer.value.unlinked
  }
  if (tacviewAnswer.status === 'rejected') {
    // the SITAC's recordings still show, under their server and day
    const status = axios.isAxiosError(tacviewAnswer.reason) ? tacviewAnswer.reason.response?.status : null
    tacviewError.value =
      status === 503
        ? "Le bot des serveurs ne répond pas : les fichiers Tacview manquent pour l'instant."
        : 'Impossible de charger les fichiers Tacview.'
  } else {
    tacviewRows.value = tacviewAnswer.value
  }
  loading.value = false
}

onMounted(load)

const runs = computed(() => groupByMission(tacviewRows.value, sitacItems.value, servers.value))
const server = ref('')
const serverNames = computed(() => [...new Set(runs.value.map((r) => r.server))].sort())
const shown = computed(() => (server.value ? runs.value.filter((r) => r.server === server.value) : runs.value))
const page = ref(1)
const pages = computed(() => Math.max(1, Math.ceil(shown.value.length / PAGE_SIZE)))
const pageRuns = computed(() => shown.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE))
watch(server, () => (page.value = 1))

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString()
}
</script>

<template>
  <div>
    <div class="card mb-6">
      <p class="text-sm text-gray-600">
        Chaque mission jouée sur un serveur : son fichier Tacview et, dessous, les enregistrements de la SITAC faits
        pendant ce temps (gardés 30 jours). Le fichier Tacview est effacé plus tôt : les enregistrements de la SITAC
        restent alors, rangés par serveur et par jour.
      </p>
      <div v-if="serverNames.length > 1" class="mt-3 flex">
        <div>
          <label for="mission-server" class="block text-sm text-gray-600"><i class="fa-solid fa-server mr-1"></i>Serveur</label>
          <select id="mission-server" v-model="server" class="input" data-testid="mission-filter-server">
            <option value="">Tous les serveurs</option>
            <option v-for="name in serverNames" :key="name" :value="name">{{ name }}</option>
          </select>
        </div>
      </div>
    </div>

    <div class="card">
      <div v-if="loading" class="py-8 text-center text-gray-500">
        <i class="fa-solid fa-spinner fa-spin mr-2"></i>Chargement…
      </div>
      <div v-else-if="error" class="py-8 text-center text-red-600" data-testid="missions-error">
        <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ error }}
      </div>
      <div v-else-if="unlinked" class="py-6 text-gray-700" data-testid="missions-unlinked">
        <p class="mb-2">
          <i class="fa-solid fa-link-slash mr-2"></i>Ton compte du site n'est pas encore relié à ton pilote DCS : il n'y a
          donc aucun vol à te montrer.
        </p>
        <p class="text-sm text-gray-600">
          Pour le relier, connecte-toi au site avec Discord, puis tape <code>/linkme</code> sur le Discord VEAF. Le lien se
          fait tout seul dans l'heure. Si ça ne marche pas, demande à un administrateur.
        </p>
      </div>
      <template v-else>
        <p v-if="tacviewError" class="mb-3 rounded-sm bg-amber-50 px-3 py-2 text-sm text-amber-800" data-testid="missions-tacview-error">
          <i class="fa-solid fa-triangle-exclamation mr-1"></i>{{ tacviewError }}
        </p>
        <div v-if="shown.length === 0" class="py-8 text-center text-gray-500" data-testid="missions-empty">
          Aucune mission enregistrée.
        </div>
        <template v-else>
          <p class="mb-3 text-sm text-gray-600">{{ shown.length }} mission{{ shown.length > 1 ? 's' : '' }}</p>
          <ul class="divide-y divide-gray-200">
            <li v-for="run in pageRuns" :key="run.key" class="py-3" data-testid="mission-run">
              <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span class="font-medium">{{ run.server }}</span>
                <template v-if="run.tacview">
                  <span class="text-gray-700">{{ run.tacview.title ?? '-' }}</span>
                  <RouterLink
                    :to="{ name: 'replay-detail', params: { id: run.tacview.id } }"
                    class="text-veaf-700 hover:underline"
                    data-testid="mission-tacview"
                  >
                    <i class="fa-solid fa-film mr-1 text-xs"></i>{{ formatReplayPeriod(run.tacview.recorded_at, run.tacview.ended_at) }}
                  </RouterLink>
                  <span class="text-sm text-gray-500" title="Le temps enregistré par Tacview, pauses de la mission exclues">
                    Tacview, {{ formatDuration(run.tacview.duration) }} de vol, {{ run.tacview.aircraft }} avion{{ run.tacview.aircraft > 1 ? 's' : '' }}
                  </span>
                </template>
                <template v-else>
                  <span class="text-gray-700" data-testid="mission-day">{{ run.start === null ? '—' : dayOf(run.start) }}</span>
                  <span class="text-sm text-gray-500" :title="formatReplayPeriod(iso(run.start), iso(run.end))">
                    Plus de fichier Tacview (effacé par le serveur)
                  </span>
                </template>
              </div>
              <ul v-if="run.sitac.length" class="mt-1 ml-4 space-y-0.5 text-sm">
                <li v-for="r in run.sitac" :key="r.id" class="flex flex-wrap items-baseline gap-x-2" data-testid="mission-sitac">
                  <RouterLink :to="{ name: 'sitac-replay', params: { id: r.id } }" class="text-veaf-700 hover:underline">
                    <i class="fa-solid fa-map-location-dot mr-1 text-xs"></i>SITAC {{ formatReplayPeriod(r.started_at, r.ended_at) }}
                  </RouterLink>
                  <span v-if="r.status === 'recording'" class="text-xs text-red-600"><i class="fa-solid fa-circle text-[8px]"></i> en cours</span>
                  <span class="text-gray-500">
                    {{ SITAC_ORIGINS[r.origin] ?? r.origin }}<template v-if="r.by"> · {{ r.by }}</template> ·
                    <span :class="r.radio_status === 'saved' ? 'text-green-700' : ''" data-testid="mission-sitac-radio">
                      <i class="fa-solid fa-tower-broadcast mr-0.5 text-xs"></i>{{ SITAC_RADIO[r.radio_status ?? 'none'] ?? '—' }}
                    </span>
                  </span>
                </li>
              </ul>
              <p v-else class="mt-1 ml-4 text-sm text-gray-400" data-testid="mission-no-sitac">Pas d'enregistrement de la SITAC.</p>
            </li>
          </ul>
          <div v-if="pages > 1" class="mt-3 flex items-center justify-end gap-2 text-sm">
            <button class="btn-secondary px-2 py-1" :disabled="page <= 1" @click="page--">Précédentes</button>
            <span>{{ page }} / {{ pages }}</span>
            <button class="btn-secondary px-2 py-1" :disabled="page >= pages" data-testid="missions-next" @click="page++">Suivantes</button>
          </div>
        </template>
      </template>
    </div>
  </div>
</template>

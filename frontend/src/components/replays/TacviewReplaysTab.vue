<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getReplayContext, getReplays, searchReplayPilots } from '@/api/replays'
import ListPagination from '@/components/ui/ListPagination.vue'
import TableHead from '@/components/ui/TableHead.vue'
import { useTable } from '@/composables/useTable'
import type { ReplayContext, ReplayPilot, ReplayRecording } from '@/types/replays'
import { formatDuration } from '@/utils/dcsStats'
import { readAll } from '@/utils/readAll'
import { botDate, formatFileSize, formatReplayPeriod } from '@/utils/replays'
import { parseFilters, type TableFilters } from '@/utils/table'

// The Tacview tab of the Replays page: the Tacview files the VEAF servers recorded (kept as long as the bot's `delete_after` says). A member sees only the recordings they flew in (matched on
// their DCS player's UCID by the backend); ROLE_REPLAYS_ALL sees them all, with the pilot filter and « Mes vols ».
// The backend enforces all of it: the page only hides. It reads the whole list, a few days long, which its table sorts and
// filters. The choices, the sort and the filters live in the address, so a search can be shared.
const PAGE_SIZE = 25
const BATCH = 100 // the most the backend gives at once

const route = useRoute()
const router = useRouter()

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

const pilot = computed(() => text(route.query.pilot))
const mine = computed(() => route.query.mine === '1')
// the recordings nobody flew in (a mission restart leaves one every morning) are hidden; ROLE_REPLAYS_ALL may show them
const showEmpty = computed(() => route.query.empty === '1')
const filters = computed<TableFilters>({
  get: () => (route.query.filters ? parseFilters(route.query.filters) : {}),
  set: (chosen) => setQuery({ filters: Object.keys(chosen).length ? JSON.stringify(chosen) : undefined }),
})
const sort = computed({ get: () => text(route.query.sort) || '-date', set: (chosen) => setQuery({ sort: chosen }) })

const context = ref<ReplayContext | null>(null)
const data = ref<{ rows: ReplayRecording[]; indexed: boolean } | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
let lastRequest = 0

async function load() {
  // a slow answer to an earlier choice must not replace the answer to the latest one
  const request = ++lastRequest
  loading.value = true
  error.value = null
  try {
    let indexed = true
    const rows = await readAll(async (offset) => {
      const answer = await getReplays({
        pilot: seeAll.value && !mine.value ? pilot.value : undefined,
        mine: seeAll.value && mine.value,
        show_empty: seeAll.value && showEmpty.value,
        offset,
        limit: BATCH,
      })
      indexed = answer.indexed
      return { rows: answer.rows, more: offset + answer.rows.length < answer.total }
    })
    if (request === lastRequest) data.value = { rows, indexed }
  } catch (e: unknown) {
    if (request !== lastRequest) return
    const status = (e as { response?: { status?: number } }).response?.status
    error.value =
      status === 503
        ? "Le bot des serveurs ne répond pas pour l'instant. Réessaie dans un moment."
        : 'Impossible de charger les replays.'
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

const seeAll = computed(() => context.value?.can_see_all ?? false)
// a member without a linked DCS player has no flight to see: the page says how to link the account instead
const unlinked = computed(() => !!context.value && !context.value.can_see_all && !context.value.has_player)

onMounted(async () => {
  try {
    context.value = await getReplayContext()
  } catch {
    context.value = { servers: [], has_player: true, can_see_all: false }
  }
})

// the list waits for the context: what it asks depends on what the visitor may see
watch([context, pilot, mine, showEmpty], () => {
  if (context.value && !unlinked.value) load()
})

function setQuery(change: Record<string, string | undefined>) {
  const merged: Record<string, unknown> = { ...route.query, ...change }
  router.push({ query: Object.fromEntries(Object.entries(merged).filter(([, v]) => v)) as Record<string, string> })
}

const { table, shown, page, pages } = useTable(
  () => data.value?.rows ?? [],
  {
    date: { label: 'Date', kind: 'date', value: (r) => botDate(r.recorded_at)?.toISOString() },
    server: { label: 'Serveur', value: (r) => r.server_name },
    mission: { label: 'Mission', value: (r) => r.title },
    duration: {
      label: 'Temps de vol enregistré',
      title: 'Le temps enregistré par Tacview, pauses de la mission exclues',
      kind: 'number',
      format: (seconds) => formatDuration(Number(seconds)),
      unit: { label: 'min', factor: 60 },
      class: 'text-right',
    },
    aircraft: { label: 'Avions', kind: 'number', class: 'text-right' },
    size: {
      label: 'Taille', kind: 'number', format: (size) => formatFileSize(Number(size)),
      unit: { label: 'Mo', factor: 1024 * 1024 }, class: 'text-right',
    },
  },
  { sort, filters, pageSize: PAGE_SIZE },
)

// The pilot box: suggestions from the recordings, two letters at least; the list follows once typing pauses
const pilotInput = ref(pilot.value)
const suggestions = ref<ReplayPilot[]>([])
let pilotTimer: ReturnType<typeof setTimeout> | undefined
watch(pilot, (value) => (pilotInput.value = value))
watch(pilotInput, (value) => {
  clearTimeout(pilotTimer)
  pilotTimer = setTimeout(async () => {
    const term = value.trim()
    if (term !== pilot.value) setQuery({ pilot: term })
    if (term.length < 2) {
      suggestions.value = []
      return
    }
    try {
      suggestions.value = await searchReplayPilots(term)
    } catch {
      suggestions.value = []
    }
  }, 300)
})

// what is above the table; its filters have their own button
function clearFilters() {
  setQuery({ pilot: undefined, mine: undefined })
}

const hasFilters = computed(() => seeAll.value && !!(pilot.value || mine.value))
const mineTitle = computed(() =>
  context.value?.has_player
    ? 'Les enregistrements où vole ton pilote DCS'
    : "Ton compte n'est pas encore relié à ton pilote DCS.",
)
</script>

<template>
  <div>
    <div class="card mb-6">
      <p v-if="seeAll" class="text-sm text-gray-600 mb-4">
        Les enregistrements Tacview de nos serveurs, gardés quelques jours. Ouvre un enregistrement pour télécharger le fichier
        entier ou un vol seul.
      </p>
      <p v-else class="text-sm text-gray-600 mb-4" data-test="own-only">
        Tes vols enregistrés par Tacview sur nos serveurs, gardés quelques jours. Ouvre un enregistrement pour télécharger ton
        vol.
      </p>

      <div v-if="seeAll" class="flex flex-wrap items-end gap-3" data-test="filters">
        <div>
          <label for="replay-pilot" class="block text-sm text-gray-600"><i class="fa-solid fa-user mr-1"></i>Pilote</label>
          <input
            id="replay-pilot"
            v-model="pilotInput"
            type="search"
            class="input"
            list="replay-pilots"
            placeholder="Nom du pilote"
            :disabled="mine"
            data-test="filter-pilot"
          />
          <datalist id="replay-pilots">
            <option v-for="p in suggestions" :key="p.name" :value="p.name" />
          </datalist>
        </div>
        <button
          type="button"
          :class="mine ? 'btn-primary' : 'btn-secondary'"
          :disabled="!context?.has_player"
          :title="mineTitle"
          data-test="filter-mine"
          @click="setQuery({ mine: mine ? undefined : '1' })"
        >
          <i class="fa-solid fa-plane-up mr-1"></i>Mes vols
        </button>
        <label class="flex items-center gap-1 text-sm text-gray-600 self-center" data-test="filter-empty">
          <input
            type="checkbox"
            :checked="showEmpty"
            title="Moins de 2 minutes, ou aucun pilote reconnu : un redémarrage de mission en laisse un chaque matin"
            @change="setQuery({ empty: ($event.target as HTMLInputElement).checked ? '1' : undefined })"
          />
          Afficher les enregistrements vides
        </label>
        <button
          v-if="hasFilters"
          type="button"
          class="btn-secondary"
          data-test="filter-clear"
          @click="clearFilters"
        >
          <i class="fa-solid fa-xmark mr-1"></i>Effacer les filtres
        </button>
      </div>
    </div>

    <div class="card">
      <div v-if="unlinked" class="py-6 text-gray-700" data-test="unlinked">
        <p class="mb-2">
          <i class="fa-solid fa-link-slash mr-2"></i>Ton compte du site n'est pas encore relié à ton pilote DCS : il n'y a
          donc aucun vol à te montrer.
        </p>
        <p class="text-sm text-gray-600">
          Pour le relier, connecte-toi au site avec Discord, puis tape <code>/linkme</code> sur le Discord VEAF. Le lien se
          fait tout seul dans l'heure. Si ça ne marche pas, demande à un administrateur.
        </p>
      </div>
      <div v-else-if="loading && !data" class="text-center py-8 text-gray-500">
        <i class="fa-solid fa-spinner fa-spin mr-2"></i>Chargement…
      </div>
      <div v-else-if="error" class="text-center py-8 text-red-600" data-test="error">
        <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ error }}
      </div>
      <div v-else-if="data && !data.indexed" class="text-center py-8 text-gray-500">
        Le bot n'indexe pas encore les enregistrements Tacview.
      </div>
      <div v-else-if="data && data.rows.length === 0" class="text-center py-8 text-gray-500" data-test="empty">
        {{ seeAll ? 'Aucun enregistrement' : 'Aucun vol enregistré' }}{{ hasFilters ? ' pour ces filtres' : '' }}.
      </div>
      <template v-else-if="data">
        <p class="text-sm text-gray-600 mb-3">{{ data.rows.length }} enregistrement{{ data.rows.length > 1 ? 's' : '' }}</p>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <TableHead :table="table" cell-class="py-2 pr-3" row-class="text-left border-b border-gray-200" />
            <tbody>
              <tr
                v-for="r in shown"
                :key="r.id"
                class="border-b border-gray-100 hover:bg-gray-50 cursor-pointer"
                data-test="replay-row"
                @click="router.push({ name: 'replay-detail', params: { id: r.id } })"
              >
                <td class="py-2 pr-3 whitespace-nowrap">
                  <router-link :to="{ name: 'replay-detail', params: { id: r.id } }" class="text-veaf-600 hover:underline">
                    {{ formatReplayPeriod(r.recorded_at, r.ended_at) }}
                  </router-link>
                </td>
                <td class="py-2 pr-3">{{ r.server_name ?? '-' }}</td>
                <td class="py-2 pr-3">{{ r.title ?? '-' }}</td>
                <td class="py-2 pr-3 text-right whitespace-nowrap">{{ formatDuration(r.duration) }}</td>
                <td class="py-2 pr-3 text-right">{{ r.aircraft }}</td>
                <td class="py-2 text-right whitespace-nowrap">{{ formatFileSize(r.size) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <ListPagination class="mt-4" :page="page" :pages="pages" @go="page = $event" />
      </template>
    </div>
  </div>
</template>

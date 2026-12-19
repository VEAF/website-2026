<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getReplayContext, getReplays, searchReplayPilots } from '@/api/replays'
import type { ReplayContext, ReplayList, ReplayPilot } from '@/types/replays'
import { formatDuration } from '@/utils/dcsStats'
import { formatFileSize, formatReplayPeriod } from '@/utils/replays'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'

// The Tacview files the VEAF servers recorded (kept 14 days). A member sees only the recordings they flew in (matched on
// their DCS player's UCID by the backend); ROLE_REPLAYS_ALL sees them all, with the pilot filter and « Mes vols ». The
// filters live in the address, so a search can be shared. The backend enforces all of it: the page only hides.
const PAGE_SIZE = 25

const route = useRoute()
const router = useRouter()

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

const server = computed(() => text(route.query.server))
const dateFrom = computed(() => text(route.query.from))
const dateTo = computed(() => text(route.query.to))
const pilot = computed(() => text(route.query.pilot))
const mine = computed(() => route.query.mine === '1')
// the recordings nobody flew in (a mission restart leaves one every morning) are hidden; ROLE_REPLAYS_ALL may show them
const showEmpty = computed(() => route.query.empty === '1')
const page = computed(() => Math.max(Number.parseInt(text(route.query.page) || '1', 10) || 1, 1))

const context = ref<ReplayContext | null>(null)
const data = ref<ReplayList | null>(null)
const loading = ref(true)
const error = ref<string | null>(null)
let lastRequest = 0

async function load() {
  // a slow answer to an earlier choice must not replace the answer to the latest one
  const request = ++lastRequest
  loading.value = true
  error.value = null
  try {
    const answer = await getReplays({
      server_name: server.value,
      date_from: dateFrom.value,
      date_to: dateTo.value,
      pilot: seeAll.value && !mine.value ? pilot.value : undefined,
      mine: seeAll.value && mine.value,
      show_empty: seeAll.value && showEmpty.value,
      offset: (page.value - 1) * PAGE_SIZE,
      limit: PAGE_SIZE,
    })
    if (request === lastRequest) data.value = answer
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
watch([context, server, dateFrom, dateTo, pilot, mine, showEmpty, page], () => {
  if (context.value && !unlinked.value) load()
})

function setQuery(change: Record<string, string | undefined>) {
  // any new filter goes back to the first page
  const merged: Record<string, unknown> = { ...route.query, ...change, page: change.page }
  router.push({ query: Object.fromEntries(Object.entries(merged).filter(([, v]) => v)) as Record<string, string> })
}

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

const pageCount = computed(() => (data.value ? Math.max(Math.ceil(data.value.total / PAGE_SIZE), 1) : 1))
const hasFilters = computed(
  () => !!(server.value || dateFrom.value || dateTo.value || (seeAll.value && (pilot.value || mine.value))),
)
const mineTitle = computed(() =>
  context.value?.has_player
    ? 'Les enregistrements où vole ton pilote DCS'
    : "Ton compte n'est pas encore relié à ton pilote DCS.",
)
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <div class="card mb-6">
      <h1 class="text-2xl font-bold mb-2"><i class="fa-solid fa-film mr-2"></i>Replays Tacview</h1>
      <p v-if="seeAll" class="text-sm text-gray-600 mb-4">
        Les enregistrements Tacview de nos serveurs, gardés 14 jours. Ouvre un enregistrement pour télécharger le fichier
        entier ou un vol seul.
      </p>
      <p v-else class="text-sm text-gray-600 mb-4" data-test="own-only">
        Tes vols enregistrés par Tacview sur nos serveurs, gardés 14 jours. Ouvre un enregistrement pour télécharger ton
        vol.
      </p>
      <p class="text-sm text-gray-600 mb-4" data-test="sitac-link">
        <i class="fa-solid fa-map-location-dot mr-1"></i>La carte de campagne s'enregistre aussi : revois-la, avec la radio,
        dans les <RouterLink :to="{ name: 'sitac-recordings' }" class="text-veaf-700 hover:underline">enregistrements de la SITAC</RouterLink>.
      </p>

      <div class="flex flex-wrap items-end gap-3" data-test="filters">
        <div>
          <label for="replay-server" class="block text-sm text-gray-600"><i class="fa-solid fa-server mr-1"></i>Serveur</label>
          <select
            id="replay-server"
            class="input"
            :value="server"
            data-test="filter-server"
            @change="setQuery({ server: ($event.target as HTMLSelectElement).value })"
          >
            <option value="">Tous les serveurs</option>
            <option v-for="name in context?.servers ?? []" :key="name" :value="name">{{ name }}</option>
          </select>
        </div>
        <div>
          <label for="replay-from" class="block text-sm text-gray-600"><i class="fa-solid fa-calendar mr-1"></i>Du</label>
          <input
            id="replay-from"
            type="date"
            class="input"
            :value="dateFrom"
            data-test="filter-from"
            @change="setQuery({ from: ($event.target as HTMLInputElement).value })"
          />
        </div>
        <div>
          <label for="replay-to" class="block text-sm text-gray-600">Au</label>
          <input
            id="replay-to"
            type="date"
            class="input"
            :value="dateTo"
            data-test="filter-to"
            @change="setQuery({ to: ($event.target as HTMLInputElement).value })"
          />
        </div>
        <div v-if="seeAll">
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
          v-if="seeAll"
          type="button"
          :class="mine ? 'btn-primary' : 'btn-secondary'"
          :disabled="!context?.has_player"
          :title="mineTitle"
          data-test="filter-mine"
          @click="setQuery({ mine: mine ? undefined : '1' })"
        >
          <i class="fa-solid fa-plane-up mr-1"></i>Mes vols
        </button>
        <label v-if="seeAll" class="flex items-center gap-1 text-sm text-gray-600 self-center" data-test="filter-empty">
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
          @click="router.push({ query: {} })"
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
        <p class="text-sm text-gray-600 mb-3">{{ data.total }} enregistrement{{ data.total > 1 ? 's' : '' }}</p>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-left border-b border-gray-200">
                <th class="py-2 pr-3">Date</th>
                <th class="py-2 pr-3">Serveur</th>
                <th class="py-2 pr-3">Mission</th>
                <th class="py-2 pr-3 text-right" title="Le temps enregistré par Tacview, pauses de la mission exclues">
                  Temps de vol enregistré
                </th>
                <th class="py-2 pr-3 text-right">Avions</th>
                <th class="py-2 text-right">Taille</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="r in data.rows"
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
        <div v-if="pageCount > 1" class="flex justify-center items-center gap-3 mt-4">
          <button
            class="btn-secondary text-sm"
            :disabled="page <= 1"
            @click="setQuery({ page: String(page - 1) })"
          >
            <i class="fa-solid fa-chevron-left mr-1"></i>Précédents
          </button>
          <span class="text-sm text-gray-600">Page {{ page }} / {{ pageCount }}</span>
          <button
            class="btn-secondary text-sm"
            :disabled="page >= pageCount"
            data-test="next-page"
            @click="setQuery({ page: String(page + 1) })"
          >
            Suivants<i class="fa-solid fa-chevron-right ml-1"></i>
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import axios from 'axios'
import {
  getCampaignCopies,
  getCampaignCopy,
  getCampaignRestores,
  restoreCampaignCopy,
} from '@/api/campaignHistory'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import { useAuthStore } from '@/stores/auth'
import type { CampaignCopy, CampaignCopyDetail, CampaignRestoreEntry } from '@/types/campaignHistory'

const props = defineProps<{ campaignKey: string }>()

const auth = useAuthStore()
const { confirm } = useConfirm()
const toast = useToast()

// A campaign admin (or a site admin) restores even with players connected, and may warn them first; a game master
// restores only when nobody is connected (the bot checks it)
const isCampaignAdmin = computed(() => {
  const roles = auth.user?.roles ?? []
  return roles.includes('ROLE_ADMIN') || roles.includes('ROLE_CAMPAIGN_ADMIN')
})

const TIERS: Record<string, string> = {
  hour: 'Heure en cours',
  hourly: '12 dernières heures',
  daily: '30 derniers jours',
  'before-restore': 'Avant restauration',
}
const SIDES: Record<string, string> = { blue: 'Bleu', red: 'Rouge', neutral: 'Neutre' }
const REASONS: Record<string, string> = {
  players_connected:
    'Des joueurs sont connectés : seul un administrateur de campagne peut restaurer maintenant.',
  restore_running: 'Une restauration de cette campagne est déjà en cours.',
  server_not_running: 'Le serveur de cette campagne n’est pas lancé.',
  unknown_copy: 'Cette copie n’existe plus (elle a pu être éclaircie depuis).',
  history_disabled: 'L’historique des sauvegardes n’est pas configuré.',
  server_unknown: 'Le serveur de cette campagne est inconnu du bot.',
  bot_unreachable: 'Le bot est injoignable.',
}

const copies = ref<CampaignCopy[]>([])
const restores = ref<CampaignRestoreEntry[]>([])
const restoresTotal = ref(0)
const restoresPage = ref(1)
const pageSize = 50
const restoresPages = computed(() => Math.max(1, Math.ceil(restoresTotal.value / pageSize)))
const loading = ref(false)

const tiered = computed(() => copies.value.filter((c) => c.tier !== 'before-restore'))
const beforeRestore = computed(() => copies.value.filter((c) => c.tier === 'before-restore'))

const detail = ref<CampaignCopyDetail | null>(null)
const detailCard = ref<HTMLElement | null>(null)
const warn = ref(false)
const delayMinutes = ref(2)
const restoring = ref(false)

// a copy every 6 minutes at most: the seconds say nothing, and without them the date fits on one line
function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
}

// `copies/20261213T101500Z` → the date of the save, what a reader of the restore log wants to see
function copyLabel(copy: string): string {
  const match = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(copy)
  if (!match) return copy
  const [, y, mo, d, h, mi, s] = match
  const date = formatDate(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`)
  return copy.startsWith('before-restore/') ? `${date} (avant restauration)` : date
}

// the mission's own clock (`timer.getTime()` when the save was written): the time since the mission started,
// back to 0 h 00 at each start or restore
function formatMissionTime(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return '—'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return `${h} h ${String(m).padStart(2, '0')}`
}

function zones(c: CampaignCopy): string {
  return Object.entries(c.zones ?? {})
    .map(([side, n]) => `${SIDES[side] ?? side} ${n}`)
    .join(' · ')
}

function changes(c: CampaignCopy): string {
  const changed = c.since_previous?.zones_changed ?? []
  const lost = Object.entries(c.since_previous?.units_lost ?? {})
  // the bot writes no owner (null) for a neutral zone, as it counts them
  const owner = (side: string | null) => SIDES[side ?? 'neutral'] ?? side
  const parts = changed.map((z) => `${z.zone} : ${owner(z.from)} → ${owner(z.to)}`)
  for (const [side, n] of lost) parts.push(`${SIDES[side] ?? side} : ${n} unité(s) perdue(s)`)
  return parts.join(', ')
}

// what the « since the previous copy » cell says: the bot compares only the zone owners and the unit counts, so an
// empty comparison means neither changed (the stocks, the convoys or the clock may have). No comparison at all: the
// first copy of the campaign, or a « before restore » one (compared with nothing)
function changesText(c: CampaignCopy): string {
  if (!c.since_previous) return c.kind === 'before-restore' ? '—' : 'Première copie'
  return changes(c) || 'Aucun changement de zone ni perte'
}

function sideText(values: { resources?: number; stock?: number; credits?: number; air?: number }): string {
  const parts: string[] = []
  if (values.resources !== undefined) parts.push(`Ressources ${values.resources}`)
  // the air stock, made by the side's airbases (VMCT FEAT-CAMPAIGN-AIR-ECONOMY)
  if (values.air !== undefined) parts.push(`Air ${values.air}`)
  if (values.stock !== undefined) parts.push(`Stock ${values.stock}`)
  if (values.credits !== undefined) parts.push(`Crédits ${values.credits}`)
  return parts.join(' · ')
}

function reasonOf(e: unknown): string | null {
  if (!axios.isAxiosError(e) && !(e as { isAxiosError?: boolean })?.isAxiosError) return null
  const detailBody = (e as { response?: { data?: { detail?: { reason?: string } } } }).response?.data?.detail
  return detailBody?.reason ?? null
}

function showError(e: unknown) {
  const reason = reasonOf(e)
  toast.error(reason ? (REASONS[reason] ?? `Refusé (${reason})`) : e)
}

async function loadCopies() {
  const result = await getCampaignCopies(props.campaignKey, { skip: 0, limit: 100 })
  copies.value = result.items
}

async function loadRestores() {
  const result = await getCampaignRestores(props.campaignKey, {
    skip: (restoresPage.value - 1) * pageSize,
    limit: pageSize,
  })
  restores.value = result.items
  restoresTotal.value = result.total
}

async function load() {
  loading.value = true
  try {
    await Promise.all([loadCopies(), loadRestores()])
  } catch (e) {
    showError(e)
  } finally {
    loading.value = false
  }
}

async function open(c: CampaignCopy) {
  try {
    detail.value = await getCampaignCopy(props.campaignKey, c.copy)
    warn.value = false
    delayMinutes.value = 2
    // under the lists on a narrow screen: bring it into view (side by side, it is already there)
    await nextTick()
    detailCard.value?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  } catch (e) {
    showError(e)
  }
}

async function restore() {
  if (!detail.value) return
  const summary = detail.value.summary
  const withWarning = isCampaignAdmin.value && warn.value
  const delay = withWarning ? Math.max(0, Math.round(delayMinutes.value * 60)) : 0
  const message = withWarning
    ? `Restaurer la sauvegarde du ${formatDate(summary.saved_at)} ? Les joueurs seront prévenus (DCS, Discord, garde SRS), puis la mission s’arrêtera dans ${delayMinutes.value} min et redémarrera sur cette sauvegarde. L’état actuel sera gardé comme copie « avant restauration ».`
    : `Restaurer la sauvegarde du ${formatDate(summary.saved_at)} ? La mission s’arrêtera tout de suite et redémarrera sur cette sauvegarde. L’état actuel sera gardé comme copie « avant restauration ».`
  if (!(await confirm(message, { button: { label: 'Restaurer', icon: 'fa-solid fa-clock-rotate-left' } }))) return
  restoring.value = true
  try {
    await restoreCampaignCopy(props.campaignKey, { copy: detail.value.copy, warn: withWarning, delay })
    toast.success(
      withWarning
        ? `Restauration programmée dans ${delayMinutes.value} min, joueurs prévenus.`
        : 'Restauration lancée : la mission redémarre.',
    )
    await loadRestores()
  } catch (e) {
    showError(e)
  } finally {
    restoring.value = false
  }
}

async function goToRestoresPage(page: number) {
  restoresPage.value = page
  try {
    await loadRestores()
  } catch (e) {
    showError(e)
  }
}

const STATUSES: Record<string, string> = { scheduled: 'Programmée', done: 'Faite', failed: 'Échec' }

onMounted(load)
</script>


<template>
  <div>
    <AppBreadcrumb />
    <p class="card text-gray-600 mb-4 text-sm">
      Le bot garde une copie de la sauvegarde de la campagne <strong>{{ campaignKey }}</strong> après chaque
      sauvegarde complète : une toutes les 6 minutes sur l’heure en cours, une par heure sur les 12 dernières heures,
      une par jour sur les 30 derniers jours. Une restauration garde d’abord l’état actuel comme copie « avant
      restauration » (les 5 dernières sont gardées). Un maître de jeu ne restaure que si aucun joueur n’est connecté ;
      un administrateur de campagne restaure même avec des joueurs, et peut les prévenir avant.
    </p>

    <!-- the lists and the open copy side by side on a wide screen (the copy stays in view while the list scrolls),
         one under the other below -->
    <div class="grid gap-4 xl:grid-cols-5 items-start">
      <div class="space-y-4 min-w-0 xl:col-span-3">
        <div class="card overflow-x-auto">
          <h2 class="font-semibold p-2"><i class="fa-solid fa-clock-rotate-left mr-1"></i>Copies</h2>
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b text-left whitespace-nowrap">
                <th class="p-2">Sauvegarde</th>
                <th class="p-2 hidden sm:table-cell">Temps de mission</th>
                <th class="p-2 hidden sm:table-cell">Zones</th>
                <th class="p-2 hidden md:table-cell">Depuis la précédente</th>
                <th class="p-2"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!tiered.length && !loading">
                <td colspan="5" class="p-4 text-center text-gray-500">Aucune copie</td>
              </tr>
              <tr
                v-for="c in tiered"
                :key="c.copy"
                :class="['border-b hover:bg-gray-50 align-top', detail?.copy === c.copy ? 'bg-veaf-50' : '']"
                data-test="copy-row"
              >
                <td class="p-2">
                  <div class="whitespace-nowrap">{{ formatDate(c.saved_at) }}</div>
                  <div class="text-xs text-gray-500">{{ TIERS[c.tier ?? ''] ?? '—' }}</div>
                  <!-- the columns a narrow screen hides -->
                  <div class="sm:hidden text-xs text-gray-600 mt-1">
                    Mission {{ formatMissionTime(c.mission_time) }} · {{ zones(c) }}
                  </div>
                  <div class="md:hidden text-xs text-gray-500 mt-1">{{ changesText(c) }}</div>
                </td>
                <td class="p-2 whitespace-nowrap hidden sm:table-cell">{{ formatMissionTime(c.mission_time) }}</td>
                <td class="p-2 hidden sm:table-cell">
                  <span v-for="(n, side) in c.zones" :key="side" class="whitespace-nowrap mr-2">
                    {{ SIDES[side] ?? side }} {{ n }}
                  </span>
                </td>
                <td class="p-2 text-xs hidden md:table-cell" :class="{ 'text-gray-500': !changes(c) }" data-test="changes">
                  {{ changesText(c) }}
                </td>
                <td class="p-2 text-right">
                  <button type="button" class="btn-secondary text-xs whitespace-nowrap" data-test="open" @click="open(c)">
                    <i class="fa-solid fa-map mr-1"></i>Voir
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="card overflow-x-auto">
          <h2 class="font-semibold p-2"><i class="fa-solid fa-life-ring mr-1"></i>Copies « avant restauration »</h2>
          <table class="w-full text-sm">
            <thead v-if="beforeRestore.length">
              <tr class="border-b text-left whitespace-nowrap">
                <th class="p-2">Sauvegarde</th>
                <th class="p-2 hidden sm:table-cell">Temps de mission</th>
                <th class="p-2 hidden sm:table-cell">Zones</th>
                <th class="p-2"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!beforeRestore.length && !loading">
                <td class="p-4 text-center text-gray-500">Aucune restauration n’a encore eu lieu</td>
              </tr>
              <tr
                v-for="c in beforeRestore"
                :key="c.copy"
                :class="['border-b hover:bg-gray-50 align-top', detail?.copy === c.copy ? 'bg-veaf-50' : '']"
                data-test="before-restore-row"
              >
                <td class="p-2">
                  <div class="whitespace-nowrap">{{ formatDate(c.saved_at) }}</div>
                  <div class="sm:hidden text-xs text-gray-600 mt-1">
                    Mission {{ formatMissionTime(c.mission_time) }} · {{ zones(c) }}
                  </div>
                </td>
                <td class="p-2 whitespace-nowrap hidden sm:table-cell">{{ formatMissionTime(c.mission_time) }}</td>
                <td class="p-2 hidden sm:table-cell">
                  <span v-for="(n, side) in c.zones" :key="side" class="whitespace-nowrap mr-2">
                    {{ SIDES[side] ?? side }} {{ n }}
                  </span>
                </td>
                <td class="p-2 text-right">
                  <button type="button" class="btn-secondary text-xs whitespace-nowrap" data-test="open" @click="open(c)">
                    <i class="fa-solid fa-map mr-1"></i>Voir
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- capped to the window so the restore button stays reachable while it follows the scroll -->
      <div class="min-w-0 xl:col-span-2 xl:sticky xl:top-4 xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto">
        <div v-if="detail" ref="detailCard" class="card p-3 space-y-3" data-test="copy-detail">
          <h2 class="font-semibold">
            <i class="fa-solid fa-map-location-dot mr-1"></i>Copie du {{ formatDate(detail.summary.saved_at) }}
            <span class="text-sm font-normal text-gray-500">({{ detail.summary.kind === 'before-restore' ? 'avant restauration' : 'copie' }})</span>
          </h2>
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt class="text-gray-500">Temps de mission</dt>
            <dd>{{ formatMissionTime(detail.summary.mission_time) }}</dd>
            <dt class="text-gray-500">Zones</dt>
            <dd>{{ zones(detail.summary) }}</dd>
            <template v-for="(values, side) in detail.summary.sides" :key="side">
              <dt class="text-gray-500">Camp {{ SIDES[side] ?? side }}</dt>
              <dd>{{ sideText(values) }}</dd>
            </template>
            <dt class="text-gray-500">Depuis la précédente</dt>
            <dd>{{ changesText(detail.summary) }}</dd>
          </dl>

          <!-- the campaign map frozen on this copy: the whole block, as a game master sees it -->
          <div class="h-[24rem] rounded overflow-hidden border">
            <CampaignMap :sitac="detail.sitac" :frozen-at="Date.parse(detail.summary.saved_at) || null" />
          </div>

          <div class="border-t pt-3 space-y-2">
            <template v-if="isCampaignAdmin">
              <label class="flex items-center gap-2 text-sm">
                <input v-model="warn" type="checkbox" autocomplete="off" data-1p-ignore data-test="warn" />
                Prévenir les joueurs avant (message DCS, Discord et garde SRS répété)
              </label>
              <label v-if="warn" class="flex items-center gap-2 text-sm">
                Délai avant la restauration
                <input v-model.number="delayMinutes" type="number" min="0" max="15" step="1" class="input w-20" autocomplete="off" data-1p-ignore data-test="delay" />
                min
              </label>
            </template>
            <p v-else class="text-xs text-gray-500">
              <i class="fa-solid fa-circle-info mr-1"></i>En tant que maître de jeu, la restauration est refusée tant
              qu’un joueur est connecté.
            </p>
            <button type="button" class="btn-danger" :disabled="restoring" data-test="restore" @click="restore">
              <i class="fa-solid fa-clock-rotate-left mr-1"></i>Restaurer cette copie
            </button>
          </div>
        </div>
        <!-- side by side, the column would be empty until a copy is opened: say what goes there -->
        <div v-else class="card p-6 text-center text-sm text-gray-500 hidden xl:block" data-test="copy-placeholder">
          <i class="fa-solid fa-map-location-dot text-3xl mb-2 text-gray-400"></i>
          <p>Choisissez une copie avec <strong>Voir</strong> : sa carte s’affiche ici, avec le bouton pour la restaurer.</p>
        </div>
      </div>
    </div>

    <div class="card overflow-x-auto mt-4" data-test="restore-log">
      <h2 class="font-semibold p-2"><i class="fa-solid fa-list mr-1"></i>Journal des restaurations</h2>
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left whitespace-nowrap">
            <th class="p-2">Date</th>
            <th class="p-2 hidden sm:table-cell">Par</th>
            <th class="p-2">Copie</th>
            <th class="p-2 hidden sm:table-cell">Joueurs</th>
            <th class="p-2">État</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!restores.length && !loading">
            <td colspan="5" class="p-4 text-center text-gray-500">Aucune restauration</td>
          </tr>
          <tr v-for="(r, i) in restores" :key="`${r.at}-${r.status}-${i}`" class="border-b align-top">
            <td class="p-2">
              <div class="whitespace-nowrap">{{ formatDate(r.at) }}</div>
              <!-- the column a narrow screen hides -->
              <div class="sm:hidden text-xs text-gray-500">par {{ r.by }}</div>
            </td>
            <td class="p-2 hidden sm:table-cell">
              {{ r.by }}
              <div class="text-xs text-gray-500">{{ r.role === 'admin' ? 'Administrateur' : 'Maître de jeu' }}</div>
            </td>
            <td class="p-2" :title="r.copy">{{ copyLabel(r.copy) }}</td>
            <td class="p-2 hidden sm:table-cell">
              {{ r.players ?? '—' }}
              <div v-if="r.warned" class="text-xs text-amber-700"><i class="fa-solid fa-bullhorn mr-1"></i>Prévenus</div>
            </td>
            <td class="p-2">
              <span :class="r.status === 'failed' ? 'text-red-700' : r.status === 'done' ? 'text-green-700' : ''">
                {{ STATUSES[r.status] ?? r.status }}
              </span>
              <div v-if="r.step" class="text-xs text-gray-500">Étape : {{ r.step }}</div>
              <div v-if="r.error" class="text-xs text-gray-500">{{ r.error }}</div>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="restoresPages > 1" class="flex flex-wrap items-center justify-between gap-2 p-3 border-t">
        <span class="text-sm text-gray-600">{{ restoresTotal }} ligne(s) au total</span>
        <div class="flex items-center space-x-2">
          <button class="btn-secondary text-sm" :disabled="restoresPage <= 1" @click="goToRestoresPage(restoresPage - 1)">
            <i class="fa-solid fa-chevron-left mr-1"></i>Précédent
          </button>
          <span class="text-sm text-gray-600">Page {{ restoresPage }} sur {{ restoresPages }}</span>
          <button
            class="btn-secondary text-sm"
            :disabled="restoresPage >= restoresPages"
            @click="goToRestoresPage(restoresPage + 1)"
          >
            Suivant<i class="fa-solid fa-chevron-right ml-1"></i>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

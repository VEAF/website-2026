<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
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
const warn = ref(false)
const delayMinutes = ref(2)
const restoring = ref(false)

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR')
}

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
  const parts = changed.map((z) => `${z.zone} : ${SIDES[z.from ?? ''] ?? z.from ?? '?'} → ${SIDES[z.to ?? ''] ?? z.to ?? '?'}`)
  for (const [side, n] of lost) parts.push(`${SIDES[side] ?? side} : ${n} unité(s) perdue(s)`)
  return parts.join(', ')
}

function sideText(values: { resources?: number; stock?: number; credits?: number }): string {
  const parts: string[] = []
  if (values.resources !== undefined) parts.push(`Ressources ${values.resources}`)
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

    <div class="grid gap-4 lg:grid-cols-2">
      <div class="space-y-4">
        <div class="card overflow-x-auto">
          <h2 class="font-semibold p-2"><i class="fa-solid fa-clock-rotate-left mr-1"></i>Copies</h2>
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b text-left">
                <th class="p-2">Date</th>
                <th class="p-2">Palier</th>
                <th class="p-2">Heure de mission</th>
                <th class="p-2">Zones</th>
                <th class="p-2">Depuis la précédente</th>
                <th class="p-2"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!tiered.length && !loading">
                <td colspan="6" class="p-4 text-center text-gray-500">Aucune copie</td>
              </tr>
              <tr
                v-for="c in tiered"
                :key="c.copy"
                :class="['border-b hover:bg-gray-50 align-top', detail?.copy === c.copy ? 'bg-veaf-50' : '']"
                data-test="copy-row"
              >
                <td class="p-2 whitespace-nowrap">{{ formatDate(c.saved_at) }}</td>
                <td class="p-2 whitespace-nowrap">{{ TIERS[c.tier ?? ''] ?? '—' }}</td>
                <td class="p-2 whitespace-nowrap">{{ formatMissionTime(c.mission_time) }}</td>
                <td class="p-2 whitespace-nowrap">{{ zones(c) }}</td>
                <td class="p-2 text-xs">{{ changes(c) }}</td>
                <td class="p-2">
                  <button type="button" class="btn-secondary text-xs" data-test="open" @click="open(c)">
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
            <tbody>
              <tr v-if="!beforeRestore.length && !loading">
                <td class="p-4 text-center text-gray-500">Aucune restauration n’a encore eu lieu</td>
              </tr>
              <tr
                v-for="c in beforeRestore"
                :key="c.copy"
                :class="['border-b hover:bg-gray-50', detail?.copy === c.copy ? 'bg-veaf-50' : '']"
                data-test="before-restore-row"
              >
                <td class="p-2 whitespace-nowrap">{{ formatDate(c.saved_at) }}</td>
                <td class="p-2 whitespace-nowrap">{{ formatMissionTime(c.mission_time) }}</td>
                <td class="p-2 whitespace-nowrap">{{ zones(c) }}</td>
                <td class="p-2">
                  <button type="button" class="btn-secondary text-xs" data-test="open" @click="open(c)">
                    <i class="fa-solid fa-map mr-1"></i>Voir
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="card overflow-x-auto" data-test="restore-log">
          <h2 class="font-semibold p-2"><i class="fa-solid fa-list mr-1"></i>Journal des restaurations</h2>
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b text-left">
                <th class="p-2">Date</th>
                <th class="p-2">Par</th>
                <th class="p-2">Copie</th>
                <th class="p-2">Joueurs</th>
                <th class="p-2">État</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!restores.length && !loading">
                <td colspan="5" class="p-4 text-center text-gray-500">Aucune restauration</td>
              </tr>
              <tr v-for="(r, i) in restores" :key="`${r.at}-${r.status}-${i}`" class="border-b align-top">
                <td class="p-2 whitespace-nowrap">{{ formatDate(r.at) }}</td>
                <td class="p-2">
                  {{ r.by }}
                  <div class="text-xs text-gray-500">{{ r.role === 'admin' ? 'Administrateur' : 'Maître de jeu' }}</div>
                </td>
                <td class="p-2 font-mono text-xs">{{ r.copy }}</td>
                <td class="p-2">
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
          <div v-if="restoresPages > 1" class="flex items-center justify-between p-3 border-t">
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

      <div v-if="detail" class="card p-3 space-y-3" data-test="copy-detail">
        <h2 class="font-semibold">
          <i class="fa-solid fa-map-location-dot mr-1"></i>Copie du {{ formatDate(detail.summary.saved_at) }}
          <span class="text-sm font-normal text-gray-500">({{ detail.summary.kind === 'before-restore' ? 'avant restauration' : 'copie' }})</span>
        </h2>
        <dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          <dt class="text-gray-500">Heure de mission</dt>
          <dd>{{ formatMissionTime(detail.summary.mission_time) }}</dd>
          <dt class="text-gray-500">Zones</dt>
          <dd>{{ zones(detail.summary) }}</dd>
          <template v-for="(values, side) in detail.summary.sides" :key="side">
            <dt class="text-gray-500">Camp {{ SIDES[side] ?? side }}</dt>
            <dd>{{ sideText(values) }}</dd>
          </template>
          <dt class="text-gray-500">Depuis la précédente</dt>
          <dd>{{ changes(detail.summary) || '—' }}</dd>
        </dl>

        <!-- the campaign map frozen on this copy: the whole block, as a game master sees it -->
        <div class="h-[28rem] rounded overflow-hidden border">
          <CampaignMap :sitac="detail.sitac" />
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
    </div>
  </div>
</template>

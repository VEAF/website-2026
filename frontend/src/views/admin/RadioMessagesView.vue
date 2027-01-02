<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { createRadioBan, getRadioMessages } from '@/api/radio'
import RadioBanModal from '@/components/radio/RadioBanModal.vue'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useDebounce } from '@/composables/useDebounce'
import { useToast } from '@/composables/useToast'
import type { RadioMessageLog } from '@/types/radio'

const toast = useToast()

const COALITIONS: Record<number, string> = { 0: 'Tous', 1: 'Rouge', 2: 'Bleu' }

const messages = ref<RadioMessageLog[]>([])
const total = ref(0)
const loading = ref(false)
const searchInput = ref('')
const search = ref('')
const applySearch = useDebounce(() => {
  search.value = searchInput.value
})
const acceptedFilter = ref<boolean | null>(null)
const sort = ref('-created_at')
const currentPage = ref(1)
const pageSize = 50
const totalPages = ref(1)

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR')
}

function outcome(m: RadioMessageLog): string {
  if (m.status_code === 202) return 'Accepté'
  if (m.status_code === null) return 'Passerelle injoignable'
  return `Refusé (${m.status_code})`
}

let lastRequest = 0

async function load() {
  const request = ++lastRequest
  loading.value = true
  try {
    const result = await getRadioMessages({
      search: search.value || undefined,
      accepted: acceptedFilter.value ?? undefined,
      sort: sort.value,
      skip: (currentPage.value - 1) * pageSize,
      limit: pageSize,
    })
    if (request !== lastRequest) return // a later choice was asked meanwhile
    messages.value = result.items
    total.value = result.total
    totalPages.value = Math.max(1, Math.ceil(result.total / pageSize))
  } catch (e) {
    if (request !== lastRequest) return
    toast.error(e)
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

// Author of the message being banned, null when the form is closed
const banTarget = ref<{ user_id: number; nickname: string } | null>(null)
const banning = ref(false)

function canBan(m: RadioMessageLog): boolean {
  return m.user_id !== null && !m.author_is_admin && !m.author_banned
}

function openBan(m: RadioMessageLog) {
  if (m.user_id !== null) banTarget.value = { user_id: m.user_id, nickname: m.author_nickname }
}

async function ban(reason: string, endsAt: string | null) {
  if (!banTarget.value) return
  banning.value = true
  try {
    await createRadioBan({ user_id: banTarget.value.user_id, reason, ends_at: endsAt })
    toast.success(`${banTarget.value.nickname} est banni de la radio`)
    banTarget.value = null
    await load()
  } catch (e) {
    toast.error(e)
  } finally {
    banning.value = false
  }
}

function goToPage(page: number) {
  currentPage.value = page
  load()
}

watch([search, acceptedFilter, sort], () => {
  currentPage.value = 1
  load()
})

onMounted(load)
</script>

<template>
  <div>
    <AppBreadcrumb own-title />
    <div class="card mb-6">
      <h1 class="text-2xl font-bold mb-2">Messages radio</h1>
      <p class="text-gray-600 text-sm">
        Journal des messages envoyés sur SRS depuis le site (page « Message radio »), avec la réponse de la passerelle.
        Le droit d'émettre suit le serveur, comme en jeu : sur un serveur privé (avec mot de passe), les cadets et les
        membres ; sur un serveur public, tout compte connecté. Le rôle « Radio » (ROLE_RADIO), à la main ou par un rôle
        Discord, l'ouvre partout à un invité, et le rôle « Radio : écouter » (ROLE_RADIO_LISTEN) lui ouvre l'écoute
        partout ; les administrateurs ont tout d'office. « Bannir » retire le droit d'émettre à l'auteur, pas celui d'écouter, même si Discord lui
        redonne le rôle ; la liste des bans est
        dans <RouterLink :to="{ name: 'admin-radio-bans' }" class="text-veaf-600 hover:underline">Bannis radio</RouterLink>.
      </p>
    </div>

    <div class="flex flex-wrap gap-4 mb-4">
      <div class="relative flex-1 min-w-[200px]">
        <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"></i>
        <input
          v-model="searchInput"
          type="text"
          placeholder="Rechercher par auteur, serveur, fréquence ou texte..."
          class="input pl-9 w-full"
          data-test="search"
          @input="applySearch"
        />
      </div>
      <select v-model="acceptedFilter" class="input w-full sm:w-52" aria-label="Tous les résultats" data-test="filter-accepted">
        <option :value="null">Tous les résultats</option>
        <option :value="true">Acceptés</option>
        <option :value="false">Refusés ou perdus</option>
      </select>
    </div>

    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <SortableTh v-model="sort" column="created_at" desc-first class="p-2">Date</SortableTh>
            <SortableTh v-model="sort" column="author" class="p-2">Auteur</SortableTh>
            <SortableTh v-model="sort" column="server" class="p-2">Serveur</SortableTh>
            <th class="p-2">Fréquences</th>
            <SortableTh v-model="sort" column="coalition" class="p-2">Coalition</SortableTh>
            <th class="p-2">Texte</th>
            <SortableTh v-model="sort" column="result" class="p-2">Résultat</SortableTh>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!messages.length && !loading">
            <td colspan="7" class="p-4 text-center text-gray-500">Aucun message radio</td>
          </tr>
          <tr v-for="m in messages" :key="m.id" class="border-b hover:bg-gray-50 align-top">
            <td class="p-2 whitespace-nowrap">{{ formatDate(m.created_at) }}</td>
            <td class="p-2">
              {{ m.author_nickname }}
              <div v-if="m.author_banned" class="text-xs text-red-700"><i class="fa-solid fa-ban mr-1"></i>Banni</div>
              <button
                v-else-if="canBan(m)"
                type="button"
                class="block text-xs text-red-600 hover:text-red-800"
                data-test="ban"
                @click="openBan(m)"
              >
                <i class="fa-solid fa-ban mr-1"></i>Bannir
              </button>
            </td>
            <td class="p-2">{{ m.server_name }} <span class="text-xs text-gray-500">(SRS {{ m.srs_port }})</span></td>
            <td class="p-2 whitespace-nowrap">
              {{ m.frequencies }}
              <div v-if="m.on_guard" class="text-xs font-semibold text-red-700" data-test="on-guard">
                <i class="fa-solid fa-triangle-exclamation mr-1"></i>Garde
              </div>
            </td>
            <td class="p-2">{{ COALITIONS[m.coalition] ?? m.coalition }}</td>
            <td class="p-2 max-w-md wrap-break-word">
              {{ m.text }}
              <div v-if="m.voice" class="text-xs text-gray-500">Voix : {{ m.voice }}</div>
            </td>
            <td class="p-2">
              <span :class="m.status_code === 202 ? 'text-green-700' : 'text-red-700'">{{ outcome(m) }}</span>
              <div v-if="m.gateway_id" class="text-xs text-gray-500 font-mono">{{ m.gateway_id }}</div>
              <div v-if="m.error" class="text-xs text-gray-500">{{ m.error }}</div>
            </td>
          </tr>
        </tbody>
      </table>

      <div v-if="totalPages > 1" class="flex items-center justify-between p-3 border-t">
        <span class="text-sm text-gray-600">{{ total }} message(s) au total</span>
        <div class="flex items-center space-x-2">
          <button class="btn-secondary text-sm" :disabled="currentPage <= 1" @click="goToPage(currentPage - 1)">
            <i class="fa-solid fa-chevron-left mr-1"></i>Précédent
          </button>
          <span class="text-sm text-gray-600">Page {{ currentPage }} sur {{ totalPages }}</span>
          <button class="btn-secondary text-sm" :disabled="currentPage >= totalPages" @click="goToPage(currentPage + 1)">
            Suivant<i class="fa-solid fa-chevron-right ml-1"></i>
          </button>
        </div>
      </div>
    </div>

    <RadioBanModal
      :visible="banTarget !== null"
      :nickname="banTarget?.nickname ?? ''"
      :saving="banning"
      @submit="ban"
      @close="banTarget = null"
    />
  </div>
</template>

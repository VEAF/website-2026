<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { getRadioMessages } from '@/api/radio'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import { useToast } from '@/composables/useToast'
import type { RadioMessageLog } from '@/types/radio'

const toast = useToast()

const COALITIONS: Record<number, string> = { 0: 'Tous', 1: 'Rouge', 2: 'Bleu' }

const messages = ref<RadioMessageLog[]>([])
const total = ref(0)
const loading = ref(false)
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

async function load() {
  loading.value = true
  try {
    const result = await getRadioMessages({ skip: (currentPage.value - 1) * pageSize, limit: pageSize })
    messages.value = result.items
    total.value = result.total
    totalPages.value = Math.max(1, Math.ceil(result.total / pageSize))
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

function goToPage(page: number) {
  currentPage.value = page
  load()
}

onMounted(load)
</script>

<template>
  <div>
    <AppBreadcrumb />
    <h1 class="text-2xl font-bold mb-2">Messages radio</h1>
    <p class="text-gray-600 mb-4 text-sm">
      Journal des messages envoyés sur SRS depuis le site (page « Message radio »), avec la réponse de la passerelle.
      Le droit d'émettre est le rôle « Radio » (ROLE_RADIO), donné à la main ou par un rôle Discord ; les administrateurs
      l'ont d'office.
    </p>

    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <th class="p-2">Date</th>
            <th class="p-2">Auteur</th>
            <th class="p-2">Serveur</th>
            <th class="p-2">Fréquences</th>
            <th class="p-2">Coalition</th>
            <th class="p-2">Texte</th>
            <th class="p-2">Résultat</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!messages.length && !loading">
            <td colspan="7" class="p-4 text-center text-gray-500">Aucun message radio</td>
          </tr>
          <tr v-for="m in messages" :key="m.id" class="border-b hover:bg-gray-50 align-top">
            <td class="p-2 whitespace-nowrap">{{ formatDate(m.created_at) }}</td>
            <td class="p-2">{{ m.author_nickname }}</td>
            <td class="p-2">{{ m.server_name }} <span class="text-xs text-gray-500">(SRS {{ m.srs_port }})</span></td>
            <td class="p-2 whitespace-nowrap">{{ m.frequencies }}</td>
            <td class="p-2">{{ COALITIONS[m.coalition] ?? m.coalition }}</td>
            <td class="p-2 max-w-md break-words">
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
  </div>
</template>

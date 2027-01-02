<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { getRosterBmsPlayers, getRosterPilots } from '@/api/roster'
import type { RosterUser } from '@/api/roster'
import TableHead from '@/components/ui/TableHead.vue'
import { useRosterHelpers } from '@/composables/useRosterHelpers'
import { useTable } from '@/composables/useTable'
import { useAuthStore } from '@/stores/auth'
import { matchesSearch } from '@/utils/table'

const props = defineProps<{
  group: string
  /** only the pilots who have Falcon BMS */
  bms?: boolean
}>()

const { statusIcon, statusRank } = useRosterHelpers()
const authStore = useAuthStore()

const users = ref<RosterUser[]>([])
const loading = ref(true)

const search = ref('')
const searched = computed(() => users.value.filter((u) => matchesSearch(search.value, u.nickname)))
const { table, shown } = useTable(
  () => searched.value,
  {
    status: { label: 'Statut', value: (u) => statusIcon(u.status).title, order: (u) => statusRank(u.status), class: 'w-24' },
    nickname: { label: 'Pseudo' },
    modules: { label: 'Modules actifs', kind: 'number', value: (u) => u.active_module_count, class: 'text-right' },
  },
  { sort: 'nickname' },
)

async function fetchPilots() {
  loading.value = true
  try {
    users.value = await (props.bms ? getRosterBmsPlayers : getRosterPilots)(props.group)
  } finally {
    loading.value = false
  }
}

watch(() => [props.group, props.bms], fetchPilots, { immediate: true })
</script>

<template>
  <div v-if="loading" class="text-center py-8 text-gray-500">Chargement...</div>

  <div v-else class="card overflow-x-auto">
    <div class="relative mb-3 max-w-sm">
      <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
      <input v-model="search" type="search" class="input pl-9 w-full" placeholder="Rechercher un pilote..." data-test="search" />
    </div>
    <table class="w-full text-sm">
      <TableHead :table="table" cell-class="py-2 px-3" />
      <tbody>
        <tr v-if="!shown.length">
          <td colspan="3" class="py-4 px-3 text-center text-gray-500">Aucun pilote</td>
        </tr>
        <tr v-for="u in shown" :key="u.id" class="border-b hover:bg-gray-50">
          <td class="py-2 px-3">
            <i
              :class="[statusIcon(u.status).icon, statusIcon(u.status).class]"
              :title="statusIcon(u.status).title"
            ></i>
          </td>
          <td class="py-2 px-3">
            <RouterLink
              :to="`/user/${u.nickname}`"
              class="text-veaf-600 hover:text-veaf-800 font-medium"
            >
              {{ u.nickname }}
            </RouterLink>
            <span
              v-if="authStore.isMember && u.is_ready_to_promote"
              class="ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full text-xs bg-green-100 text-green-700"
              title="Prêt à rejoindre l'association"
            >
              <i class="fa-solid fa-circle-check"></i>
            </span>
            <span
              v-if="authStore.isMember && u.need_presentation"
              class="ml-2 inline-flex items-center px-1.5 py-0.5 rounded-full text-xs bg-yellow-100 text-yellow-700"
              title="Ce pilote a besoin d'une présentation de l'association"
            >
              <i class="fa-solid fa-bullhorn"></i>
            </span>
          </td>
          <td class="py-2 px-3 text-right">
            <span
              v-if="u.active_module_count > 0"
              class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-veaf-100 text-veaf-800"
              :title="`${u.active_module_count} module(s) actif(s)`"
            >
              {{ u.active_module_count }}
            </span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

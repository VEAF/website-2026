<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { getRosterBmsPlayers, getRosterPilots } from '@/api/roster'
import type { RosterUser } from '@/api/roster'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useRosterHelpers } from '@/composables/useRosterHelpers'
import { useTableSort } from '@/composables/useTableSort'
import { useAuthStore } from '@/stores/auth'
import { matchesSearch } from '@/utils/tableSort'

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
const shown = computed(() => users.value.filter((u) => matchesSearch(search.value, u.nickname)))
const { sort, sorted } = useTableSort(
  () => shown.value,
  { nickname: (u) => u.nickname, status: (u) => statusRank(u.status), modules: (u) => u.active_module_count },
  'nickname',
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
      <thead>
        <tr class="border-b text-left">
          <SortableTh v-model="sort" column="status" class="w-24 py-2 px-3">Statut</SortableTh>
          <SortableTh v-model="sort" column="nickname" class="py-2 px-3">Pseudo</SortableTh>
          <SortableTh v-model="sort" column="modules" desc-first class="py-2 px-3 text-right">Modules actifs</SortableTh>
        </tr>
      </thead>
      <tbody>
        <tr v-if="!sorted.length">
          <td colspan="3" class="py-4 px-3 text-center text-gray-500">Aucun pilote</td>
        </tr>
        <tr v-for="u in sorted" :key="u.id" class="border-b hover:bg-gray-50">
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

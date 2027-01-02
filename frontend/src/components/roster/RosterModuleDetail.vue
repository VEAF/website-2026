<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { getRosterModuleDetail } from '@/api/roster'
import type { RosterModuleDetail } from '@/api/roster'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useRosterHelpers } from '@/composables/useRosterHelpers'
import { useTableSort } from '@/composables/useTableSort'
import { TYPES_WITH_LEVEL } from '@/constants/modules'
import { matchesSearch } from '@/utils/tableSort'

const props = defineProps<{
  moduleId: number
  group: string
  moduleType: number
}>()

const emit = defineEmits<{
  back: []
}>()

const { statusIcon, statusRank } = useRosterHelpers()

const detail = ref<RosterModuleDetail | null>(null)
const loading = ref(true)
let fetchId = 0

const search = ref('')
const shown = computed(() => (detail.value?.users ?? []).filter((u) => matchesSearch(search.value, u.nickname)))
const { sort, sorted } = useTableSort(
  () => shown.value,
  {
    nickname: (u) => u.nickname,
    status: (u) => statusRank(u.status),
    active: (u) => Number(u.active),
    // as the icons: no level given reads as a beginner
    level: (u) => Math.max(u.level, 1),
  },
  'nickname',
)

const hasLevel = computed(() => TYPES_WITH_LEVEL.includes(props.moduleType))

async function fetchDetail() {
  const id = ++fetchId
  loading.value = true
  try {
    const result = await getRosterModuleDetail(props.moduleId, props.group)
    if (id !== fetchId) return // stale response — discard
    detail.value = result
  } finally {
    if (id === fetchId) loading.value = false
  }
}

watch([() => props.moduleId, () => props.group], fetchDetail, { immediate: true })
</script>

<template>
  <div v-if="loading" class="text-center py-8 text-gray-500">Chargement...</div>

  <div v-else-if="detail">
    <!-- Back button -->
    <button class="btn-secondary text-sm mb-4" @click="emit('back')">
      <i class="fa-solid fa-arrow-left mr-1"></i>Retour
    </button>

    <!-- Header image -->
    <div
      v-if="detail.module.image_header_uuid"
      class="mb-4 bg-white shadow-lg rounded-lg p-4"
    >
      <div class="relative overflow-hidden rounded-sm">
        <img
          :src="`/api/files/${detail.module.image_header_uuid}`"
          :alt="detail.module.long_name"
          class="w-full h-48 object-cover"
        />
        <div class="absolute inset-0 bg-black/30 flex items-end p-4">
          <h2 class="text-white text-xl font-bold">{{ detail.module.long_name }}</h2>
        </div>
      </div>
    </div>
    <h2 v-else class="text-lg font-semibold mb-4">{{ detail.module.long_name }}</h2>

    <!-- Legend (only for types with level) -->
    <div
      v-if="hasLevel"
      class="bg-gray-50 rounded-lg p-4 mb-4 text-sm text-gray-700"
    >
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <p class="font-medium mb-1">Activit&eacute; :</p>
          <ul class="space-y-1 ml-1">
            <li>
              <i class="fa-solid fa-plane text-green-600 mr-2 w-4 text-center"></i>Vole
              dessus
            </li>
            <li>
              <i class="fa-solid fa-warehouse text-gray-400 mr-2 w-4 text-center"></i>Au
              hangar
            </li>
          </ul>
        </div>
        <div>
          <p class="font-medium mb-1">Niveau :</p>
          <ul class="space-y-1 ml-1">
            <li>
              <i
                class="fa-solid fa-book-open-reader text-yellow-500 mr-2 w-4 text-center"
              ></i>D&eacute;butant
            </li>
            <li>
              <i
                class="fa-solid fa-shield-halved text-green-600 mr-2 w-4 text-center"
              ></i>Mission
            </li>
            <li>
              <i
                class="fa-solid fa-user-tie text-veaf-600 mr-2 w-4 text-center"
              ></i>Instructeur
            </li>
          </ul>
        </div>
      </div>
    </div>

    <!-- Pilots table -->
    <div class="card overflow-x-auto">
      <div class="relative mb-3 max-w-sm">
        <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
        <input v-model="search" type="search" class="input pl-9 w-full" placeholder="Rechercher un pilote..." data-test="search" />
      </div>
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <SortableTh v-model="sort" column="status" class="w-24 py-2 px-3">Statut</SortableTh>
            <SortableTh v-model="sort" column="nickname" class="py-2 px-3">Pseudo</SortableTh>
            <SortableTh v-model="sort" column="active" desc-first class="py-2 px-3 text-right">Activité</SortableTh>
            <SortableTh v-if="hasLevel" v-model="sort" column="level" desc-first class="py-2 px-3 text-right">Niveau</SortableTh>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!sorted.length">
            <td :colspan="hasLevel ? 4 : 3" class="py-4 px-3 text-center text-gray-500">Aucun pilote</td>
          </tr>
          <tr
            v-for="u in sorted"
            :key="u.id"
            class="border-b hover:bg-gray-50"
          >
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
            </td>
            <td class="py-2 px-3 text-right">
              <i v-if="u.active" class="fa-solid fa-plane text-green-600" title="Vole dessus"></i>
              <i v-else class="fa-solid fa-warehouse text-gray-400" title="Au hangar"></i>
            </td>
            <td v-if="hasLevel" class="py-2 px-3 text-right">
              <i v-if="u.level === 3" class="fa-solid fa-user-tie text-veaf-600" title="Instructeur"></i>
              <i v-else-if="u.level === 2" class="fa-solid fa-shield-halved text-green-600" title="Mission"></i>
              <i v-else class="fa-solid fa-book-open-reader text-yellow-500" title="Débutant"></i>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

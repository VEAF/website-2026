<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import apiClient from '@/api/client'
import SortableTh from '@/components/ui/SortableTh.vue'
import { matchesSearch, sortRows } from '@/utils/tableSort'

interface MatrixModule {
  id: number
  code: string
  name: string
  type: number
}

interface MatrixRow {
  user_id: number
  nickname: string
  modules: Record<string, { level: number | null; active: boolean }>
}

/** The answer of `GET /mission-maker/matrix`: the modules in columns, one row per pilot. */
interface MissionMakerMatrix {
  modules: MatrixModule[]
  matrix: MatrixRow[]
}

const matrix = ref<MissionMakerMatrix | null>(null)
const group = ref('members')

// The pilots searched, sorted by name or by their level on a module (`module:<code>`); without a level, they come last
const search = ref('')
const sort = ref('nickname')
const rows = computed(() =>
  sortRows(
    (matrix.value?.matrix ?? []).filter((r) => matchesSearch(search.value, r.nickname)),
    sort.value,
    {
      nickname: (r) => r.nickname,
      ...Object.fromEntries(
        (matrix.value?.modules ?? []).map((m) => [`module:${m.code}`, (r: MatrixRow) => r.modules[m.code]?.level || null]),
      ),
    },
  ),
)

async function fetchMatrix() {
  const { data } = await apiClient.get<MissionMakerMatrix>('/mission-maker/matrix', { params: { group: group.value } })
  matrix.value = data
}

async function exportCsv() {
  const response = await apiClient.post('/mission-maker/export', null, {
    params: { group: group.value },
    responseType: 'blob',
  })
  const url = URL.createObjectURL(response.data)
  const a = document.createElement('a')
  a.href = url
  a.download = 'mission-maker.csv'
  a.click()
  URL.revokeObjectURL(url)
}

onMounted(fetchMatrix)
</script>

<template>
  <div>
    <div class="card flex items-center justify-between mb-6">
      <h1 class="text-2xl font-bold">Mission Maker</h1>
      <button @click="exportCsv" class="btn-secondary text-sm">Export CSV</button>
    </div>

    <div class="flex space-x-2 mb-4">
      <button @click="group = 'members'; fetchMatrix()" :class="group === 'members' ? 'btn-primary' : 'btn-secondary'" class="text-sm">Membres</button>
      <button @click="group = 'cadets-members'; fetchMatrix()" :class="group === 'cadets-members' ? 'btn-primary' : 'btn-secondary'" class="text-sm">Cadets + Membres</button>
    </div>

    <div class="relative mb-4 max-w-sm">
      <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
      <input v-model="search" type="search" class="input pl-9 w-full" placeholder="Rechercher un pilote..." data-test="search" />
    </div>

    <div v-if="matrix" class="card overflow-x-auto">
      <table class="text-xs border-collapse">
        <thead>
          <tr>
            <SortableTh v-model="sort" column="nickname" class="border px-2 py-1 bg-gray-50 sticky left-0">Pilote</SortableTh>
            <SortableTh
              v-for="m in matrix.modules"
              :key="m.id"
              v-model="sort"
              :column="`module:${m.code}`"
              desc-first
              class="border px-2 py-1 bg-gray-50 whitespace-nowrap"
            >{{ m.code }}</SortableTh>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.user_id">
            <td class="border px-2 py-1 sticky left-0 bg-white font-medium">{{ row.nickname }}</td>
            <td v-for="m in matrix.modules" :key="m.id" class="border px-2 py-1 text-center"
              :class="{
                'bg-green-100': row.modules[m.code]?.level === 3,
                'bg-blue-100': row.modules[m.code]?.level === 2,
                'bg-yellow-100': row.modules[m.code]?.level === 1,
              }">
              {{ row.modules[m.code]?.level === 3 ? 'I' : row.modules[m.code]?.level === 2 ? 'M' : row.modules[m.code]?.level === 1 ? 'R' : '' }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

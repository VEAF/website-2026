<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import apiClient from '@/api/client'
import TableHead from '@/components/ui/TableHead.vue'
import { useTable } from '@/composables/useTable'
import { matchesSearch, type Columns } from '@/utils/table'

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
const searched = computed(() => (matrix.value?.matrix ?? []).filter((r) => matchesSearch(search.value, r.nickname)))
const LEVELS: Record<number, string> = { 1: 'R', 2: 'M', 3: 'I' }
const LEVEL_CLASSES: Record<number, string> = { 1: 'bg-yellow-100', 2: 'bg-blue-100', 3: 'bg-green-100' }
const { table, shown: rows } = useTable(
  () => searched.value,
  (): Columns<MatrixRow> => ({
    nickname: { label: 'Pilote', class: 'sticky left-0 z-10 text-left' },
    ...Object.fromEntries(
      (matrix.value?.modules ?? []).map((m) => [
        `module:${m.code}`,
        {
          label: m.code,
          title: m.name,
          value: (r: MatrixRow) => r.modules[m.code]?.level || null,
          order: (r: MatrixRow) => r.modules[m.code]?.level || null,
          format: (level: unknown) => LEVELS[Number(level)] ?? String(level),
          descFirst: true,
        },
      ]),
    ),
  }),
  { sort: 'nickname' },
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
        <TableHead :table="table" cell-class="border px-2 py-1 bg-gray-50" row-class="" />
        <tbody>
          <tr v-for="row in rows" :key="row.user_id">
            <td class="border px-2 py-1 sticky left-0 bg-white font-medium">{{ row.nickname }}</td>
            <td
              v-for="m in matrix.modules"
              :key="m.id"
              class="border px-2 py-1 text-center"
              :class="LEVEL_CLASSES[row.modules[m.code]?.level ?? 0]"
            >
              {{ LEVELS[row.modules[m.code]?.level ?? 0] }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

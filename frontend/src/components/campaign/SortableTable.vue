<script setup lang="ts" generic="Row extends Record<string, unknown>">
// A compact table whose columns sort on a click of their header (a second click reverses the order).
// Cells render through the `cell` slot when one is given, else as the row's value for the column key.
import { computed, ref } from 'vue'

export interface Column {
  key: string
  label: string
  numeric?: boolean
  title?: string
}

const props = defineProps<{
  columns: Column[]
  rows: Row[]
  initialSort?: string
  initialDesc?: boolean
  clickable?: boolean // rows answer a click (`rowClick`)
}>()
defineSlots<{ cell?(props: { row: Row; column: Column; value: unknown }): unknown }>()
const emit = defineEmits<{ rowClick: [row: Row] }>()

const sortKey = ref<string | null>(props.initialSort ?? null)
const desc = ref(props.initialDesc ?? false)

function sortBy(key: string) {
  if (sortKey.value === key) desc.value = !desc.value
  else {
    sortKey.value = key
    // numbers read best largest first, names A to Z
    desc.value = !!props.columns.find((c) => c.key === key)?.numeric
  }
}

const sorted = computed(() => {
  const key = sortKey.value
  if (!key) return props.rows
  const factor = desc.value ? -1 : 1
  return [...props.rows].sort((a, b) => {
    const x = a[key]
    const y = b[key]
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * factor
    return String(x ?? '').localeCompare(String(y ?? '')) * factor
  })
})
</script>

<template>
  <table class="w-full text-xs" data-testid="sortable-table">
    <thead>
      <tr class="border-b border-gray-200 text-xs uppercase tracking-wide text-gray-500">
        <th
          v-for="c in columns"
          :key="c.key"
          class="cursor-pointer select-none whitespace-nowrap px-1.5 py-1.5 font-semibold hover:text-veaf-700"
          :class="c.numeric ? 'text-right' : 'text-left'"
          :title="c.title"
          :aria-sort="sortKey === c.key ? (desc ? 'descending' : 'ascending') : 'none'"
          :data-column="c.key"
          @click="sortBy(c.key)"
        >
          {{ c.label }}
          <i
            v-if="sortKey === c.key"
            :class="['fa-solid ml-0.5 text-[10px]', desc ? 'fa-caret-down' : 'fa-caret-up']"
          ></i>
        </th>
      </tr>
    </thead>
    <tbody>
      <tr
        v-for="(row, i) in sorted"
        :key="i"
        class="border-b border-gray-100 last:border-0 hover:bg-veaf-50"
        :class="{ 'cursor-pointer': clickable }"
        @click="emit('rowClick', row)"
      >
        <td
          v-for="c in columns"
          :key="c.key"
          class="px-1.5 py-1.5"
          :class="c.numeric ? 'text-right tabular-nums' : 'text-left'"
        >
          <slot name="cell" :row="row" :column="c" :value="row[c.key]">{{ row[c.key] ?? '' }}</slot>
        </td>
      </tr>
    </tbody>
  </table>
</template>

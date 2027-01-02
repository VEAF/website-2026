<script setup lang="ts">
// The header of a column that sorts its table: `v-model` is the table's sort (utils/tableSort.ts).
import { computed } from 'vue'
import { nextSort } from '@/utils/tableSort'

const props = defineProps<{
  column: string
  descFirst?: boolean // a number or a date reads best largest or latest first
}>()
const sort = defineModel<string>({ required: true })

const direction = computed(() => {
  if (sort.value === props.column) return 'ascending'
  return sort.value === `-${props.column}` ? 'descending' : 'none'
})
const icon = computed(() => ({ ascending: 'fa-sort-up', descending: 'fa-sort-down', none: 'fa-sort' })[direction.value])
</script>

<template>
  <th :aria-sort="direction">
    <button
      type="button"
      class="cursor-pointer whitespace-nowrap font-bold hover:text-veaf-700"
      title="Trier"
      :data-sort="column"
      @click="sort = nextSort(sort, column, descFirst)"
    >
      <slot /><i
        :class="['fa-solid ml-1 text-xs', icon, direction === 'none' ? 'text-gray-400' : 'text-veaf-600']"
        aria-hidden="true"
      ></i>
    </button>
  </th>
</template>

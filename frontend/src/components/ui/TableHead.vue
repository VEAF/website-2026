<script setup lang="ts">
// The header of every table: each column sorts on a click of its name, and its funnel opens the sort and the filter
// (`ColumnMenu`), as in a spreadsheet. `table` comes from `useTable` or `usePaginatedList`.
// Only a column of buttons goes without (`kind: 'actions'`). The filters at work are said on a line of their own.
import { computed, nextTick, ref } from 'vue'
import { filterLabel, nextSort, type ColumnDef, type TableModel } from '@/utils/table'
import { TABLE_TEXTS } from '@/utils/tableTexts'
import ColumnMenu from './ColumnMenu.vue'

const props = withDefaults(
  defineProps<{
    table: TableModel
    /** Classes of every header cell, besides the column's own. */
    cellClass?: string
    rowClass?: string
  }>(),
  { cellClass: 'p-2', rowClass: 'border-b text-left' },
)
defineSlots<{ [column: string]: (props: { column: string }) => unknown }>()

const table = computed(() => props.table)
const texts = computed(() => TABLE_TEXTS[props.table.locale ?? 'fr'])

function direction(column: string): 'ascending' | 'descending' | 'none' {
  if (table.value.sort === column) return 'ascending'
  return table.value.sort === `-${column}` ? 'descending' : 'none'
}
const SORT_ICONS = { ascending: 'fa-sort-up', descending: 'fa-sort-down', none: 'fa-sort' }

function descFirst(def: ColumnDef): boolean {
  return def.descFirst ?? ['number', 'date', 'flag'].includes(def.kind ?? 'text')
}
function sortBy(column: string, def: ColumnDef) {
  table.value.sort = nextSort(table.value.sort, column, descFirst(def))
}

const open = ref<{ column: string; anchor: HTMLElement } | null>(null)
function toggle(column: string, event: MouseEvent) {
  const anchor = event.currentTarget as HTMLElement
  open.value = open.value?.column === column ? null : { column, anchor }
}

const active = computed(() => Object.keys(table.value.filters).filter((column) => table.value.columns[column]))
const line = ref<HTMLElement | null>(null)
async function clear(column?: string) {
  const { [column ?? '']: _gone, ...others } = table.value.filters
  table.value.filters = column ? others : {}
  // the button goes with its filter: the focus would be lost
  await nextTick()
  line.value?.querySelector('button')?.focus()
}
</script>

<template>
  <thead>
    <tr v-if="active.length" class="border-b bg-veaf-50" data-test="active-filters">
      <td ref="line" :colspan="Object.keys(table.columns).length" class="p-2 text-left text-sm font-normal normal-case">
        <!-- in view whatever the scroll, and no wider than a phone: the table may be wider than both -->
        <div class="sticky left-2 flex w-max max-w-[min(100%,calc(100vw-7rem))] flex-wrap items-center gap-2">
          <span class="text-gray-700" aria-live="polite">
            <i class="fa-solid fa-filter mr-1 text-veaf-600" aria-hidden="true"></i>{{ texts.rows(table.shown, table.total) }}
          </span>
          <button
            v-for="column in active"
            :key="column"
            type="button"
            class="inline-flex items-center rounded-full border border-veaf-200 bg-white px-2 py-0.5 text-left text-xs hover:border-veaf-500"
            :title="texts.clearColumn(table.columns[column]!.label)"
            :data-clear="column"
            @click="clear(column)"
          >
            <strong class="mr-1">{{ table.columns[column]!.label }} :</strong>
            {{ filterLabel(table.filters[column]!, table.columns[column]!, table.locale) }}
            <i class="fa-solid fa-xmark ml-1" aria-hidden="true"></i>
          </button>
          <button type="button" class="text-xs text-veaf-700 underline hover:text-veaf-900" data-test="clear-filters" @click="clear()">
            {{ texts.clearAll }}
          </button>
        </div>
      </td>
    </tr>
    <tr :class="rowClass">
      <template v-for="(def, column) in table.columns" :key="column">
        <th v-if="def.kind === 'actions'" :class="[cellClass, def.class]">{{ def.label }}</th>
        <th v-else :class="[cellClass, def.class]" :aria-sort="direction(column)" :title="def.title">
          <span class="inline-flex items-center whitespace-nowrap">
            <button
              type="button"
              class="cursor-pointer font-bold hover:text-veaf-700"
              :title="texts.sort(def.label)"
              :data-sort="column"
              @click="sortBy(column, def)"
            >
              <i v-if="def.icon" :class="[def.icon, 'mr-1']" aria-hidden="true"></i
              ><slot :name="column" :column="column">{{ def.label }}</slot
              ><i
                :class="[
                  'fa-solid ml-1 text-xs',
                  SORT_ICONS[direction(column)],
                  direction(column) === 'none' ? 'text-gray-400' : 'text-veaf-600',
                ]"
                aria-hidden="true"
              ></i>
            </button>
            <button
              type="button"
              class="ml-0.5 cursor-pointer rounded-sm px-1 py-0.5 text-xs"
              :class="table.filters[column] ? 'bg-veaf-600 text-white' : 'text-gray-400 hover:text-veaf-700'"
              :title="texts.filter(def.label)"
              :aria-label="texts.filterColumn(def.label, !!table.filters[column])"
              aria-haspopup="dialog"
              :aria-expanded="open?.column === column"
              :data-filter="column"
              @click="toggle(column, $event)"
            >
              <i class="fa-solid fa-filter" aria-hidden="true"></i>
            </button>
          </span>
        </th>
      </template>
    </tr>
    <ColumnMenu
      v-if="open && table.columns[open.column]"
      :key="open.column"
      :table="table"
      :column="open.column"
      :anchor="open.anchor"
      @close="open = null"
    />
  </thead>
</template>

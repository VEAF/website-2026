<script setup lang="ts" generic="Row extends Record<string, unknown>">
// A compact table of the campaign panels: every column sorts and filters (`TableHead`), in the language of the campaign.
// Cells render through the `cell` slot when one is given, else as the row's value for the column key.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useTable } from '@/composables/useTable'
import TableHead from '@/components/ui/TableHead.vue'
import type { ColumnDef, Columns } from '@/utils/table'

export interface Column extends Pick<ColumnDef, 'title' | 'format' | 'unit' | 'descFirst'> {
  key: string
  label: string
  numeric?: boolean
}

const props = defineProps<{
  columns: Column[]
  rows: Row[]
  initialSort?: string // a column, with a « - » before it for the reverse
  clickable?: boolean // rows answer a click (`rowClick`)
}>()
defineSlots<{ cell?(props: { row: Row; column: Column; value: unknown }): unknown }>()
const emit = defineEmits<{ rowClick: [row: Row] }>()

const { locale } = useCampaignMessages()
const { table, shown } = useTable<Row>(
  () => props.rows,
  (): Columns<Row> =>
    Object.fromEntries(
      props.columns.map(({ key, numeric, ...def }) => [
        key,
        { ...def, kind: numeric ? 'number' : 'text', class: numeric ? 'text-right' : 'text-left' },
      ]),
    ),
  { sort: props.initialSort, locale: () => locale.value },
)
</script>

<template>
  <table class="w-full text-xs" data-testid="sortable-table">
    <TableHead
      :table="table"
      cell-class="px-1.5 py-1.5"
      row-class="border-b border-gray-200 text-xs uppercase tracking-wide text-gray-500"
    />
    <tbody>
      <tr
        v-for="(row, i) in shown"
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

import { computed, reactive, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  columnValues,
  filterRows,
  sortRows,
  type Columns,
  type TableFilters,
  type TableModel,
} from '@/utils/table'
import type { TableLocale } from '@/utils/tableTexts'

interface TableOptions {
  /** The first sort; none, and the rows keep their order until a click. A ref for a table that remembers it. */
  sort?: string | Ref<string>
  filters?: Ref<TableFilters>
  /** Cuts the rows in pages of this size (`ListPagination` shows the page buttons). */
  pageSize?: number
  /** The language of the header, for a page that has one. */
  locale?: () => TableLocale
}

/**
 * The sort and the filters, on every column, of a table whose rows are all in the page (`usePaginatedList` does it for
 * a list the backend cuts in pages).
 *
 * `table` goes to the `TableHead` of the table, `shown` are the rows to draw.
 * Show the table while `rows` has some, not while `shown` has: the filters are in its header.
 */
export function useTable<Row>(
  rows: () => readonly Row[],
  columns: Columns<Row> | (() => Columns<Row>),
  options: TableOptions = {},
): {
  table: TableModel
  shown: ComputedRef<Row[]>
  sort: Ref<string>
  filters: Ref<TableFilters>
  page: Ref<number>
  pages: ComputedRef<number>
} {
  const defs = computed(() => (typeof columns === 'function' ? columns() : columns))
  const sort = ref(options.sort ?? '')
  const filters = options.filters ?? ref<TableFilters>({})
  const kept = computed(() => sortRows(filterRows(rows(), filters.value, defs.value), sort.value, defs.value))

  const asked = ref(1)
  const pages = computed(() => (options.pageSize ? Math.max(1, Math.ceil(kept.value.length / options.pageSize)) : 1))
  // fewer rows than before: the last page there is
  const page = computed({ get: () => Math.min(asked.value, pages.value), set: (to) => (asked.value = Math.max(1, to)) })
  watch([sort, filters], () => (asked.value = 1))
  const shown = computed(() =>
    options.pageSize ? kept.value.slice((page.value - 1) * options.pageSize, page.value * options.pageSize) : kept.value,
  )

  const table = reactive({
    columns: defs,
    sort,
    filters,
    shown: computed(() => kept.value.length),
    total: computed(() => rows().length),
    locale: computed(() => options.locale?.() ?? 'fr'),
    async values(column: string, search: string) {
      const others = filterRows(rows(), filters.value, defs.value, column)
      return columnValues(others, column, defs.value[column]!, search, options.locale?.())
    },
  }) as unknown as TableModel

  return { table, shown, sort, filters, page, pages }
}

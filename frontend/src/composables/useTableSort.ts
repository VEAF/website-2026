import { computed, ref, type ComputedRef, type Ref } from 'vue'
import { sortRows } from '@/utils/tableSort'

/**
 * The sort of a table whose rows are all in the page (a paginated list is sorted by the backend instead).
 *
 * `sort` goes to the `SortableTh` of the table; an empty one keeps the order the rows came in.
 */
export function useTableSort<Row>(
  rows: () => readonly Row[],
  values: Record<string, (row: Row) => unknown>,
  initial = '',
): { sort: Ref<string>; sorted: ComputedRef<Row[]> } {
  const sort = ref(initial)
  const sorted = computed(() => sortRows(rows(), sort.value, values))
  return { sort, sorted }
}

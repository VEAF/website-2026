import {
  computed, onMounted, reactive, ref, shallowRef, watch,
  type ComputedRef, type Ref, type ShallowRef, type WatchSource,
} from 'vue'
import { getColumnValues, type PageRequest } from '@/api/table'
import { useDebounce } from '@/composables/useDebounce'
import { useToast } from '@/composables/useToast'
import type { Columns, TableFilters, TableModel } from '@/utils/table'

interface PageAnswer<Item> {
  items: Item[]
  total: number
}

interface PaginatedListOptions<Answer> {
  /** The address of the list: the values of a column are read under it. */
  url: string
  /** Its columns, for the `TableHead`; the backend knows them by the same names. */
  columns: Columns | (() => Columns)
  /** Asks the backend for a page. */
  fetch: (page: PageRequest) => Promise<Answer>
  /** What the list asks besides (`fetch` adds it too), and what changes it: a change goes back to the first page. */
  params?: () => Record<string, unknown>
  watched?: WatchSource[]
  /** The first sort, as the backend's `sort` parameter. */
  sort: string | Ref<string>
  /** Refs kept by the caller for a list that remembers them (`useStoredRef`), or that opens on a search. */
  search?: Ref<string>
  filters?: Ref<TableFilters>
  currentPage?: Ref<number>
  pageSize?: Ref<number>
}

export interface PaginatedList<Item, Answer> {
  items: Ref<Item[]>
  total: Ref<number>
  /** The last answer shown, for what it holds besides the rows. */
  answer: ShallowRef<Answer | null>
  loading: Ref<boolean>
  /** What is typed in the search field; the search itself follows once the typing stops. */
  searchInput: Ref<string>
  onSearchInput: (event: Event) => void
  /** What the `TableHead` of the list shows and changes: its sort and its filters. */
  table: TableModel
  filters: Ref<TableFilters>
  currentPage: Ref<number>
  pageSize: Ref<number>
  totalPages: ComputedRef<number>
  goToPage: (page: number) => void
  load: () => Promise<void>
}

/**
 * A list the backend sorts, filters and cuts in pages: the admin's tables (`ListPagination` shows the page buttons).
 *
 * Loads the first page when the component is mounted, then again at each change of page, sort, search or filter.
 * Every column sorts and filters: `table` goes to the list's `TableHead`.
 */
export function usePaginatedList<Answer extends PageAnswer<unknown>>(
  options: PaginatedListOptions<Answer>,
): PaginatedList<Answer['items'][number], Answer> {
  type Item = Answer['items'][number]
  const toast = useToast()

  const items = ref([]) as Ref<Item[]>
  const total = ref(0)
  const answer = shallowRef(null) as ShallowRef<Answer | null>
  const loading = ref(false)

  const search = options.search ?? ref('')
  const searchInput = ref(search.value)
  const applySearch = useDebounce(() => {
    search.value = searchInput.value
  })
  function onSearchInput(event: Event) {
    searchInput.value = (event.target as HTMLInputElement).value
    applySearch()
  }

  const sort = ref(options.sort)
  const filters = options.filters ?? ref<TableFilters>({})
  const columns = computed(() => (typeof options.columns === 'function' ? options.columns() : options.columns))
  // a filter the browser remembers may name a column that is gone
  const filtersText = computed(() => {
    const known = Object.entries(filters.value).filter(([column]) => columns.value[column])
    return known.length ? JSON.stringify(Object.fromEntries(known)) : undefined
  })
  const currentPage = options.currentPage ?? ref(1)
  const pageSize = options.pageSize ?? ref(50)
  const pagesOf = (count: number) => Math.max(1, Math.ceil(count / pageSize.value))
  const totalPages = computed(() => pagesOf(total.value))

  let lastRequest = 0

  async function load(): Promise<void> {
    const request = ++lastRequest
    loading.value = true
    try {
      const result = await options.fetch({
        skip: (currentPage.value - 1) * pageSize.value,
        limit: pageSize.value,
        search: search.value || undefined,
        sort: sort.value || undefined,
        filters: filtersText.value,
      })
      if (request !== lastRequest) return // a later choice was asked meanwhile
      answer.value = result
      items.value = result.items
      total.value = result.total
      // the page no longer exists (its last row was deleted, or it was remembered from another visit)
      const lastPage = pagesOf(result.total)
      if (currentPage.value > lastPage) {
        currentPage.value = lastPage
        await load()
      }
    } catch (e) {
      if (request !== lastRequest) return
      toast.error(e)
    } finally {
      if (request === lastRequest) loading.value = false
    }
  }

  function goToPage(page: number) {
    if (page < 1 || page > totalPages.value) return
    currentPage.value = page
    load()
  }

  watch([sort, search, pageSize, filtersText, ...(options.watched ?? [])], () => {
    currentPage.value = 1
    load()
  })

  onMounted(load)

  const table = reactive({
    columns,
    sort,
    filters,
    shown: total,
    values: (column: string, find: string) =>
      getColumnValues(options.url, {
        ...options.params?.(),
        column,
        find: find || undefined,
        search: search.value || undefined,
        filters: filtersText.value,
      }),
  }) as unknown as TableModel

  return {
    items, total, answer, loading, searchInput, onSearchInput, table, filters, currentPage, pageSize, totalPages, goToPage, load,
  }
}

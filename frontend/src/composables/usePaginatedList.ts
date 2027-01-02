import { computed, onMounted, ref, shallowRef, watch, type ComputedRef, type Ref, type ShallowRef, type WatchSource } from 'vue'
import { useDebounce } from '@/composables/useDebounce'
import { useToast } from '@/composables/useToast'

/** What every paginated list asks the backend, besides its own filters. */
export interface PageRequest {
  skip: number
  limit: number
  search?: string
  sort?: string
}

interface PageAnswer<Item> {
  items: Item[]
  total: number
}

interface PaginatedListOptions<Answer> {
  /** Asks the backend for a page, the list's own filters added to `page`. */
  fetch: (page: PageRequest) => Promise<Answer>
  /** The list's own filters: a change goes back to the first page. */
  filters?: WatchSource[]
  /** The first sort, as the backend's `sort` parameter. */
  sort: string | Ref<string>
  /** Refs kept by the caller for a list that remembers them (`useStoredRef`), or that opens on a search. */
  search?: Ref<string>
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
  sort: Ref<string>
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

  watch([sort, search, pageSize, ...(options.filters ?? [])], () => {
    currentPage.value = 1
    load()
  })

  onMounted(load)

  return {
    items, total, answer, loading, searchInput, onSearchInput, sort, currentPage, pageSize, totalPages, goToPage, load,
  }
}

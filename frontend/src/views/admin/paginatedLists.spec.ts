// @vitest-environment happy-dom
// What the eleven paginated lists of the administration have in common: what they ask the backend, and when.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { Component } from 'vue'
import MenuListView from '@/components/admin/MenuListView.vue'
import ActivitiesView from '@/views/admin/ActivitiesView.vue'
import CalendarAdminView from '@/views/admin/CalendarAdminView.vue'
import FilesView from '@/views/admin/FilesView.vue'
import PagesView from '@/views/admin/PagesView.vue'
import PlayersView from '@/views/admin/PlayersView.vue'
import RadioBansView from '@/views/admin/RadioBansView.vue'
import RadioMessagesView from '@/views/admin/RadioMessagesView.vue'
import ServersView from '@/views/admin/ServersView.vue'
import UrlsView from '@/views/admin/UrlsView.vue'
import UsersView from '@/views/admin/UsersView.vue'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
const route = vi.hoisted(() => ({ query: {} as Record<string, string> }))
vi.mock('@/api/client', () => ({ default: { get: vi.fn() } }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: vi.fn() }) }))
import apiClient from '@/api/client'

interface List {
  name: string
  view: Component
  url: string
  /** the parameters of the first request, besides the page */
  first: Record<string, unknown>
  /** a column whose header sorts the list */
  column: string
  /** the prefix of what the browser remembers, when the list remembers something */
  stored?: string
}

const LISTS: List[] = [
  { name: 'activities', view: ActivitiesView, url: '/admin/recruitment', first: { sort: '-event_at' }, column: 'user', stored: 'admin.activities.' },
  { name: 'events', view: CalendarAdminView, url: '/admin/events', first: { sort: '-start_date' }, column: 'title', stored: 'admin.events.' },
  { name: 'files', view: FilesView, url: '/admin/files', first: { sort: '-created_at' }, column: 'original_name', stored: 'admin.files.' },
  { name: 'users', view: UsersView, url: '/admin/users', first: { sort: 'nickname' }, column: 'email', stored: 'admin.users.' },
  { name: 'menu', view: MenuListView, url: '/admin/menu', first: {}, column: 'label' },
  { name: 'pages', view: PagesView, url: '/admin/pages', first: { sort: 'title' }, column: 'route' },
  { name: 'players', view: PlayersView, url: '/admin/players', first: { sort: 'nickname' }, column: 'ucid' },
  { name: 'radio bans', view: RadioBansView, url: '/admin/radio-bans', first: { active: true, sort: '-created_at' }, column: 'user' },
  { name: 'radio messages', view: RadioMessagesView, url: '/admin/radio-messages', first: { sort: '-created_at' }, column: 'author' },
  { name: 'servers', view: ServersView, url: '/admin/servers', first: { sort: 'name' }, column: 'code' },
  { name: 'urls', view: UrlsView, url: '/admin/urls', first: { sort: 'slug' }, column: 'target' },
]

const get = vi.mocked(apiClient.get)
let total = 120

/** The parameters of the list's own requests, in order, as they go on the wire (axios leaves out the undefined ones). */
function requests({ url }: List): Record<string, unknown>[] {
  return get.mock.calls
    .filter(([asked, config]) => asked === url && (config?.params as { limit?: number } | undefined)?.limit !== 100)
    .map(([, config]) => JSON.parse(JSON.stringify(config?.params)))
}

async function open(list: List): Promise<VueWrapper> {
  const wrapper = mount(list.view, {
    attachTo: document.body,
    global: { stubs: { AppBreadcrumb: true, RouterLink: true, MergeAccounts: true, MenuTreeView: true } },
  })
  await flushPromises()
  return wrapper
}

const button = (wrapper: VueWrapper, label: string) => wrapper.findAll('button').find((b) => b.text() === label)

describe.each(LISTS)('the list of $name', (list) => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    route.query = {}
    total = 120
    get.mockImplementation(async () => ({ data: { items: [], total, total_size: 0 } }))
  })

  it('asks for the first fifty rows', async () => {
    await open(list)
    expect(requests(list)).toEqual([{ skip: 0, limit: 50, ...list.first }])
  })

  it('turns the pages, and no further than the last one', async () => {
    const wrapper = await open(list)
    expect(wrapper.text()).toContain('Page 1 sur 3')
    expect(button(wrapper, 'Précédent')!.attributes('disabled')).toBeDefined()

    await button(wrapper, 'Suivant')!.trigger('click')
    await flushPromises()
    await button(wrapper, 'Suivant')!.trigger('click')
    await flushPromises()
    expect(requests(list).map((r) => r.skip)).toEqual([0, 50, 100])
    expect(wrapper.text()).toContain('Page 3 sur 3')
    expect(button(wrapper, 'Suivant')!.attributes('disabled')).toBeDefined()

    await button(wrapper, 'Précédent')!.trigger('click')
    await flushPromises()
    expect(requests(list).at(-1)).toMatchObject({ skip: 50 })
  })

  it('shows no page buttons when everything fits in one page', async () => {
    total = 50
    const wrapper = await open(list)
    expect(button(wrapper, 'Suivant')).toBeUndefined()
    expect(wrapper.text()).not.toContain('Page 1')
  })

  it('goes back to the first page on a new sort', async () => {
    const wrapper = await open(list)
    await button(wrapper, 'Suivant')!.trigger('click')
    await flushPromises()
    await wrapper.find(`[data-sort="${list.column}"]`).trigger('click')
    await flushPromises()
    const last = requests(list).at(-1)!
    expect(last.skip).toBe(0)
    expect(String(last.sort).replace('-', '')).toBe(list.column)
    expect(requests(list)).toHaveLength(3)
  })

  it('filters every column, from the first page, on the values the backend gives', async () => {
    get.mockImplementation(async (url) => ({
      data: url.endsWith('/values')
        ? { values: [{ value: null, count: 3 }], more: false }
        : { items: [], total, total_size: 0 },
    }))
    const wrapper = await open(list)
    const columns = wrapper.findAll('[data-sort]').map((b) => b.attributes('data-sort')!)
    expect(wrapper.findAll('[data-filter]').map((b) => b.attributes('data-filter'))).toEqual(columns)
    await button(wrapper, 'Suivant')!.trigger('click')
    await flushPromises()

    for (const column of columns) {
      await wrapper.find(`[data-filter="${column}"]`).trigger('click')
      await flushPromises()
      const asked = get.mock.lastCall!
      expect(asked[0]).toBe(`${list.url}/values`)
      expect(asked[1]?.params).toMatchObject({ column })
      const menu = document.querySelector<HTMLFormElement>('[data-test="column-menu"]')!
      menu.querySelector<HTMLElement>('[data-value="null"]')!.click()
      await flushPromises()
      menu.dispatchEvent(new Event('submit', { cancelable: true }))
      await flushPromises()
      const last = requests(list).at(-1)!
      expect(last.skip).toBe(0)
      expect(JSON.parse(String(last.filters))[column]).toEqual({ out: [null] })
    }
    wrapper.unmount()
  })

  it('searches once the typing stops, from the first page', async () => {
    const wrapper = await open(list)
    await button(wrapper, 'Suivant')!.trigger('click')
    await flushPromises()
    vi.useFakeTimers()
    try {
      const input = wrapper.find('input[placeholder^="Rechercher"]')
      await input.setValue('al')
      vi.advanceTimersByTime(200)
      await input.setValue('alpha')
      vi.advanceTimersByTime(299)
      expect(requests(list)).toHaveLength(2)
      vi.advanceTimersByTime(1)
    } finally {
      vi.useRealTimers()
    }
    await flushPromises()
    expect(requests(list)).toHaveLength(3)
    expect(requests(list).at(-1)).toMatchObject({ search: 'alpha', skip: 0 })
  })

  it('a slow answer to an earlier choice is ignored', async () => {
    const wrapper = await open(list)
    let answer: (v: unknown) => void = () => {}
    get.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const header = wrapper.find(`[data-sort="${list.column}"]`)
    await header.trigger('click')
    await header.trigger('click')
    await flushPromises()
    answer({ data: { items: [], total: 1000, total_size: 0 } })
    await flushPromises()
    expect(wrapper.text()).toContain('Page 1 sur 3')
  })

  it('says why a request failed', async () => {
    const failure = new Error('timeout')
    get.mockImplementation(async (url) => {
      if (url === list.url) throw failure
      return { data: { items: [], total: 0 } }
    })
    await open(list)
    expect(toast.error).toHaveBeenCalledWith(failure)
  })

  if (list.stored) {
    it('remembers the sort, the page and the number of rows for the next visit', async () => {
      const wrapper = await open(list)
      await wrapper.find('select[aria-label="Nombre de lignes par page"]').setValue('20')
      await flushPromises()
      expect(requests(list).at(-1)).toMatchObject({ skip: 0, limit: 20 })
      await wrapper.find(`[data-sort="${list.column}"]`).trigger('click')
      await flushPromises()
      await button(wrapper, 'Suivant')!.trigger('click')
      await flushPromises()
      const last = requests(list).at(-1)!
      wrapper.unmount()

      get.mockClear()
      await open(list)
      expect(requests(list)).toEqual([last])
      expect(last).toMatchObject({ skip: 20, limit: 20 })
    })

    it('a remembered page that no longer exists becomes the last one', async () => {
      localStorage.setItem(`${list.stored}currentPage`, '9')
      const wrapper = await open(list)
      expect(requests(list).map((r) => r.skip)).toEqual([400, 100])
      expect(wrapper.text()).toContain('Page 3 sur 3')
    })
  }
})

describe('what a list remembers of its filters', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    route.query = {}
    total = 120
    get.mockImplementation(async () => ({ data: { items: [], total, total_size: 0 } }))
  })
  const list = (name: string) => LISTS.find((l) => l.name === name)!

  it('events and files come back with their filters, users and activities without', async () => {
    for (const { stored } of LISTS.filter((l) => l.stored)) {
      localStorage.setItem(`${stored}search`, '"alpha"')
      localStorage.setItem(`${stored}filters`, '{"type":{"in":[2]},"gone":{"in":[1]}}')
    }
    for (const name of ['events', 'files', 'users', 'activities']) await open(list(name))
    expect(requests(list('events'))[0]).toMatchObject({ search: 'alpha', filters: '{"type":{"in":[2]}}' })
    expect(requests(list('files'))[0]).toMatchObject({ search: 'alpha', filters: '{"type":{"in":[2]}}' })
    expect(requests(list('users'))[0]).toEqual({ skip: 0, limit: 50, sort: 'nickname' })
    expect(requests(list('activities'))[0]).toEqual({ skip: 0, limit: 50, sort: '-event_at' })
  })

  it('activities opened on a search start at its first page, whatever the page of the last visit', async () => {
    localStorage.setItem('admin.activities.currentPage', '3')
    route.query = { search: 'alpha' }
    await open(list('activities'))
    expect(requests(list('activities'))).toEqual([{ skip: 0, limit: 50, sort: '-event_at', search: 'alpha' }])
  })

  it('users opened on a status ask for that status', async () => {
    route.query = { status: '1' }
    await open(list('users'))
    expect(requests(list('users'))[0]).toMatchObject({ filters: '{"status":{"in":[1]}}' })
  })

  it('something unreadable in the browser counts as nothing', async () => {
    localStorage.setItem('admin.files.sort', '{broken')
    await open(list('files'))
    expect(requests(list('files'))[0]).toMatchObject({ sort: '-created_at' })
  })
})

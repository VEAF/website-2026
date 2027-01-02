// @vitest-environment happy-dom
// The sorts and the filters of the users: asked to the backend, so that they hold for every page of the list.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import UsersView from '@/views/admin/UsersView.vue'
import type { AdminUser } from '@/types/user'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('@/api/users', () => ({ getAdminUsers: vi.fn(), updateAdminUser: vi.fn(), disableAdminUser: vi.fn() }))
vi.mock('@/api/admin', () => ({ getAdminStats: vi.fn(async () => ({ cadets_ready_to_promote: 0 })) }))
vi.mock('@/api/campaign', () => ({ getDiscordStatusRoles: vi.fn(async () => null) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
import { getAdminUsers } from '@/api/users'

const user = (id: number, nickname: string) => ({ id, nickname, email: 'a@b.c', status: 2, roles: [] }) as unknown as AdminUser

async function mountView() {
  const wrapper = mount(UsersView, { global: { stubs: { AppBreadcrumb: true, MergeAccounts: true, RouterLink: true } } })
  await flushPromises()
  return wrapper
}
const lastParams = () => vi.mocked(getAdminUsers).mock.lastCall?.[0]

describe('UsersView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.mocked(getAdminUsers).mockResolvedValue({ items: [user(1, 'Alpha')], total: 120 })
  })

  it('sorts the whole list from a header, goes back to the first page and keeps the sort for the next visit', async () => {
    localStorage.setItem('admin.users.currentPage', '2')
    const wrapper = await mountView()
    expect(lastParams()).toMatchObject({ sort: 'nickname', skip: 50 })

    await wrapper.find('[data-sort="created_at"]').trigger('click')
    await flushPromises()
    expect(lastParams()).toMatchObject({ sort: '-created_at', skip: 0 })

    await mountView()
    expect(lastParams()).toMatchObject({ sort: '-created_at' })
  })

  it('filters by role, simulator, Discord link and disabled account', async () => {
    const wrapper = await mountView()
    await wrapper.find('[data-test="filter-role"]').setValue('ROLE_RADIO')
    await wrapper.find('[data-test="filter-sim"]').setValue('bms')
    await wrapper.find('[data-test="filter-linked"]').findAll('option')[2].setValue()
    await wrapper.find('[data-test="filter-disabled"]').findAll('option')[2].setValue()
    await flushPromises()
    expect(lastParams()).toMatchObject({ role: 'ROLE_RADIO', sim: 'bms', discord_linked: false, disabled: true })
  })

  it('a slow answer to an earlier sort does not replace the latest one', async () => {
    const wrapper = await mountView()
    let answerFirst: (v: { items: AdminUser[]; total: number }) => void = () => {}
    vi.mocked(getAdminUsers).mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
    await wrapper.find('[data-sort="email"]').trigger('click')
    vi.mocked(getAdminUsers).mockResolvedValueOnce({ items: [user(2, 'Bravo')], total: 1 })
    await wrapper.find('[data-sort="email"]').trigger('click')
    await flushPromises()
    answerFirst({ items: [user(3, 'Charlie')], total: 1 })
    await flushPromises()
    expect(wrapper.text()).toContain('Bravo')
    expect(wrapper.text()).not.toContain('Charlie')
  })

  it('an earlier sort that fails after the latest one answered says nothing', async () => {
    const wrapper = await mountView()
    let failFirst: (e: Error) => void = () => {}
    vi.mocked(getAdminUsers).mockReturnValueOnce(new Promise((_, reject) => (failFirst = reject)))
    await wrapper.find('[data-sort="email"]').trigger('click')
    await wrapper.find('[data-sort="email"]').trigger('click')
    await flushPromises()
    failFirst(new Error('timeout'))
    await flushPromises()
    expect(toast.error).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Alpha')
  })
})

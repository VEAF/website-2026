// @vitest-environment happy-dom
// Two accounts of the same person: what changes is shown before the merge can be asked.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MergeAccounts from '@/components/admin/MergeAccounts.vue'
import { getAdminUsers, mergeUsers, previewMergeUsers } from '@/api/users'
import type { AdminUser, UserMergeResult } from '@/types/user'

vi.mock('@/api/users', () => ({ getAdminUsers: vi.fn(), previewMergeUsers: vi.fn(), mergeUsers: vi.fn() }))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const confirm = vi.fn()
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))

const account = (id: number, nickname: string, extra = {}) =>
  ({ id, nickname, email: `${nickname}@veaf.org`, status_as_string: 'membre', disabled: false, discord: null, discord_linked: false, ...extra }) as AdminUser
const keep = account(1, 'Old')
const close = account(2, 'New', { discord: 'new_discord', discord_linked: true, created_at: '2026-08-16T12:00:00Z' })
const plan: UserMergeResult = {
  keep,
  close,
  status_after: 'trésorier',
  discord_moves: true,
  player_moves: false,
  roles_added: ['ROLE_RADIO'],
  roles_gained: [],
  roles_lost: ['ROLE_X'],
  discord_unread: false,
  modules_raised: 2,
  moved: { user_module: 4 },
  left: { user_module: 3 },
}

async function mountPreview() {
  vi.mocked(getAdminUsers).mockResolvedValue({ items: [keep, close, account(3, 'Gone', { disabled: true })], total: 3 })
  vi.mocked(previewMergeUsers).mockResolvedValue(plan)
  const wrapper = mount(MergeAccounts, { props: { keep, roles: [{ value: 'ROLE_RADIO', label: 'Radio' }] } })
  await wrapper.find('input').setValue('New')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  // neither the kept account nor a disabled one is offered
  expect(wrapper.findAll('[data-test="merge-pick"]')).toHaveLength(1)
  expect(wrapper.find('[data-test="merge-confirm"]').exists()).toBe(false)
  expect(wrapper.text()).toContain('n° 2, inscrit le 16/08/2026')
  expect(wrapper.text()).toContain('Discord lié (new_discord)')
  expect(wrapper.text()).toContain('aucun Discord lié')
  await wrapper.find('[data-test="merge-pick"]').trigger('click')
  await flushPromises()
  return wrapper
}

describe('MergeAccounts', () => {
  beforeEach(() => vi.resetAllMocks())

  it('shows what changes, then merges once confirmed', async () => {
    // GIVEN
    confirm.mockResolvedValue(true)
    const wrapper = await mountPreview()
    const text = wrapper.find('[data-test="merge-plan"]').text()
    expect(text).toContain('trésorier')
    expect(text).toContain('Reçoit le Discord new_discord')
    expect(text).toContain('donnés à la main : Radio')
    expect(text).toContain('ne les donnent pas : ROLE_X')
    expect(text).toContain('appareils et cartes : 4')
    expect(text).toContain('appareils et cartes : 3')
    expect(mergeUsers).not.toHaveBeenCalled()

    // WHEN
    vi.mocked(mergeUsers).mockResolvedValue(keep)
    await wrapper.find('[data-test="merge-confirm"]').trigger('click')
    await flushPromises()

    // THEN
    expect(mergeUsers).toHaveBeenCalledWith(1, 2)
    expect(wrapper.emitted('done')).toHaveLength(1)
  })

  it('changes nothing when the confirmation is refused', async () => {
    confirm.mockResolvedValue(false)
    const wrapper = await mountPreview()
    await wrapper.find('[data-test="merge-confirm"]').trigger('click')
    await flushPromises()
    expect(mergeUsers).not.toHaveBeenCalled()
  })
})

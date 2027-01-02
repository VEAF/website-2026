// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { AxiosError, type AxiosResponse } from 'axios'
import CadetRoleView from './CadetRoleView.vue'
import * as api from '@/api/cadets'

const confirm = vi.fn()
const error = vi.fn()
vi.mock('@/api/cadets')
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ success: vi.fn(), error }) }))

const person = (name: string, more: Partial<api.DiscordMember> = {}): api.DiscordMember => ({
  discord_id: name,
  name,
  username: name.toLowerCase(),
  is_cadet: false,
  is_member: false,
  site_nickname: null,
  ...more,
})

async function searched() {
  const wrapper = mount(CadetRoleView, { global: { stubs: { AppBreadcrumb: true, RouterLink: true } } })
  await flushPromises()
  await wrapper.get('#cadet-search').setValue('al')
  await wrapper.get('form').trigger('submit')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.resetAllMocks()
  confirm.mockResolvedValue(true)
  vi.mocked(api.getCadetsReady).mockResolvedValue(true)
  vi.mocked(api.searchDiscordMembers).mockResolvedValue([
    person('Alice'),
    person('Albert', { is_cadet: true }),
    person('Alain', { is_member: true }),
  ])
})

describe('CadetRoleView', () => {
  it('offers to give, to take back, and nothing for a member', async () => {
    const wrapper = await searched()
    const rows = wrapper.findAll('[data-test="person"]')
    expect(rows.map((r) => r.find('button').exists() && r.get('button').text())).toEqual([
      'Donner le rôle cadet',
      'Retirer le rôle cadet',
      false,
    ])
  })

  it('gives the role after a confirmation, and shows it', async () => {
    vi.mocked(api.setCadetRole).mockResolvedValue(person('Alice', { is_cadet: true }))
    const wrapper = await searched()
    await wrapper.get('[data-test="person"] button').trigger('click')
    await flushPromises()

    expect(api.setCadetRole).toHaveBeenCalledWith('Alice', true)
    expect(wrapper.get('[data-test="person"] button').text()).toBe('Retirer le rôle cadet')
  })

  it('changes nothing without the confirmation', async () => {
    confirm.mockResolvedValue(false)
    const wrapper = await searched()
    await wrapper.get('[data-test="person"] button').trigger('click')
    await flushPromises()
    expect(api.setCadetRole).not.toHaveBeenCalled()
  })

  it('says what the backend refused', async () => {
    vi.mocked(api.setCadetRole).mockRejectedValue(
      new AxiosError('refused', undefined, undefined, undefined, {
        status: 502,
        data: { detail: { reason: 'discord_refused', message: 'Discord refuse' } },
      } as AxiosResponse),
    )
    const wrapper = await searched()
    await wrapper.get('[data-test="person"] button').trigger('click')
    await flushPromises()
    expect(error).toHaveBeenCalledWith('Discord refuse')
  })

  it('tells what is missing before an admin picked the role', async () => {
    vi.mocked(api.getCadetsReady).mockResolvedValue(false)
    const wrapper = mount(CadetRoleView, { global: { stubs: { AppBreadcrumb: true } } })
    await flushPromises()
    expect(wrapper.find('[data-test="not-ready"]').exists()).toBe(true)
    expect(wrapper.find('form').exists()).toBe(false)
  })
})

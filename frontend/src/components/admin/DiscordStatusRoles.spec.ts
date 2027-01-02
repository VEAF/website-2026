// @vitest-environment happy-dom
// The status follows two Discord roles: who would change is shown before it can be turned on.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import DiscordStatusRoles from '@/components/admin/DiscordStatusRoles.vue'

vi.mock('@/api/campaign', () => ({
  getDiscordStatusRoles: vi.fn(),
  previewDiscordStatusRoles: vi.fn(),
  setDiscordStatusRoles: vi.fn(),
  clearDiscordStatusRoles: vi.fn(),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm: async () => true }) }))
import {
  clearDiscordStatusRoles,
  getDiscordStatusRoles,
  previewDiscordStatusRoles,
  setDiscordStatusRoles,
} from '@/api/campaign'

const CADET = '111111111111111111'
const MEMBER = '222222222222222222'
const PAIR = { cadet_role_id: CADET, member_role_id: MEMBER }
const guildRoles = [
  { id: MEMBER, name: 'Membre VEAF', color: 0, position: 2, managed: false },
  { id: CADET, name: 'Cadet VEAF', color: 0, position: 1, managed: false },
  { id: '3', name: 'Un bot', color: 0, position: 3, managed: true },
]

async function mountBlock() {
  const wrapper = mount(DiscordStatusRoles, { props: { guildRoles } })
  await flushPromises()
  return wrapper
}

describe('DiscordStatusRoles', () => {
  beforeEach(() => vi.resetAllMocks())

  it('shows who would change, then turns the pair on', async () => {
    // GIVEN no role chosen yet
    vi.mocked(getDiscordStatusRoles).mockResolvedValue(null)
    vi.mocked(previewDiscordStatusRoles).mockResolvedValue({
      changes: [{ user_id: 1, nickname: 'Alpha', from_status: 'membre', to_status: 'invité' }],
      unlinked: [{ user_id: 2, nickname: 'Bravo', status: 'membre' }],
      unread: 0,
    })
    vi.mocked(setDiscordStatusRoles).mockResolvedValue(PAIR)
    const wrapper = await mountBlock()
    expect(wrapper.find('[data-test="status-inactive"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="status-activate"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="status-cadet"]').text()).not.toContain('Un bot')

    // WHEN
    await wrapper.find('[data-test="status-cadet"]').setValue(CADET)
    await wrapper.find('[data-test="status-member"]').setValue(MEMBER)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // THEN
    const result = wrapper.find('[data-test="status-result"]').text()
    expect(result).toContain('Alpha : membre → invité')
    expect(result).toContain('Bravo : membre')
    expect(wrapper.find('[data-test="status-unread"]').exists()).toBe(false)

    // WHEN
    await wrapper.find('[data-test="status-activate"]').trigger('click')
    await flushPromises()

    // THEN
    expect(setDiscordStatusRoles).toHaveBeenCalledWith(PAIR)
    expect(wrapper.find('[data-test="status-active"]').text()).toContain('cadet = Cadet VEAF, membre = Membre VEAF')
  })

  it('drops the preview when a role changes', async () => {
    // GIVEN a preview
    vi.mocked(getDiscordStatusRoles).mockResolvedValue(PAIR)
    vi.mocked(previewDiscordStatusRoles).mockResolvedValue({ changes: [], unlinked: [], unread: 2 })
    const wrapper = await mountBlock()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-test="status-unread"]').text()).toContain('2 compte(s)')
    expect(wrapper.find('[data-test="status-activate"]').attributes('disabled')).toBeDefined() // incomplete list

    // WHEN
    await wrapper.find('[data-test="status-cadet"]').setValue(MEMBER)

    // THEN: no activation of a pair nobody previewed, and the same role twice cannot be previewed
    expect(wrapper.find('[data-test="status-activate"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="status-preview"]').attributes('disabled')).toBeDefined()
  })

  it('asks again by itself until every account is read', async () => {
    // GIVEN Discord slows the site down: two calls are not enough
    vi.mocked(getDiscordStatusRoles).mockResolvedValue(PAIR)
    vi.mocked(previewDiscordStatusRoles)
      .mockResolvedValueOnce({ changes: [], unlinked: [], unread: 26 })
      .mockResolvedValueOnce({ changes: [], unlinked: [], unread: 4 })
      .mockResolvedValueOnce({
        changes: [{ user_id: 1, nickname: 'Alpha', from_status: 'membre', to_status: 'invité' }],
        unlinked: [],
        unread: 0,
      })
    const wrapper = await mountBlock()

    // WHEN one click
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // THEN
    expect(previewDiscordStatusRoles).toHaveBeenCalledTimes(3)
    expect(wrapper.find('[data-test="status-result"]').text()).toContain('Alpha')
    expect(wrapper.find('[data-test="status-unread"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="status-activate"]').attributes('disabled')).toBeUndefined()
  })

  it('goes back to a status given by hand', async () => {
    // GIVEN
    vi.mocked(getDiscordStatusRoles).mockResolvedValue(PAIR)
    const wrapper = await mountBlock()

    // WHEN
    await wrapper.find('[data-test="status-clear"]').trigger('click')
    await flushPromises()

    // THEN
    expect(clearDiscordStatusRoles).toHaveBeenCalled()
    expect(wrapper.find('[data-test="status-inactive"]').exists()).toBe(true)
  })
})

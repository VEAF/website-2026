// @vitest-environment happy-dom
// The Discord roles screen: « Invité », the virtual role every user holds, is a fixed entry that cannot be deleted;
// its website roles are given and taken like a Discord role's.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import DiscordRolesView from '@/views/admin/DiscordRolesView.vue'

vi.mock('@/api/campaign', () => ({
  getDiscordRoleMappings: vi.fn(),
  createDiscordRoleMapping: vi.fn(),
  deleteDiscordRoleMapping: vi.fn(),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm: async () => true }) }))
import { createDiscordRoleMapping, deleteDiscordRoleMapping, getDiscordRoleMappings } from '@/api/campaign'

async function mountView() {
  const wrapper = mount(DiscordRolesView, { global: { stubs: { AppBreadcrumb: true } } })
  await flushPromises()
  return wrapper
}

describe('DiscordRolesView « Invité »', () => {
  beforeEach(() => vi.clearAllMocks())

  it('shows « Invité » even with no mapping, with no delete button', async () => {
    // GIVEN no mapping
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([])

    // WHEN
    const wrapper = await mountView()

    // THEN
    const row = wrapper.find('[data-test="guest-row"]')
    expect(row.text()).toContain('Invité')
    expect(row.find('[title="Supprimer"]').exists()).toBe(false)
  })

  it('lists the guest roles on its row, apart from the Discord roles, and takes one back', async () => {
    // GIVEN
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([
      { id: 1, discord_role_id: 'guest', label: 'Invité', role: 'ROLE_RADIO_LISTEN' },
      { id: 2, discord_role_id: '111111111111111111', label: 'Pilote', role: 'ROLE_CAMPAIGN_MAP' },
    ])
    const wrapper = await mountView()

    // THEN the guest's role sits on the fixed row, the Discord role on its own
    expect(wrapper.find('[data-test="guest-row"]').text()).toContain('ROLE_RADIO_LISTEN')
    expect(wrapper.findAll('[data-test="mapping-row"]')).toHaveLength(1)

    // WHEN the guest's role is taken back
    await wrapper.find('[data-test="guest-remove-1"]').trigger('click')
    await flushPromises()

    // THEN
    expect(deleteDiscordRoleMapping).toHaveBeenCalledWith(1)
  })

  it('maps a website role to « Invité » from the form', async () => {
    // GIVEN
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([])
    vi.mocked(createDiscordRoleMapping).mockResolvedValue({} as never)
    const wrapper = await mountView()

    // WHEN
    await wrapper.find('[data-test="guest-toggle"]').setValue(true)
    await wrapper.find('select').setValue('ROLE_RADIO_LISTEN')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // THEN
    expect(createDiscordRoleMapping).toHaveBeenCalledWith({ discord_role_id: 'guest', label: 'Invité', role: 'ROLE_RADIO_LISTEN' })
  })
})

// VMCT CHORE-CAMPAIGN-FOLLOWUPS-2026-12-14 02: since FEAT-CAMPAIGN-SITAC-ACCESS the campaign view reads no ROLE_CAMPAIGN_MAP
describe('DiscordRolesView form default', () => {
  beforeEach(() => vi.clearAllMocks())

  it('preselects a role that still does something, and shows ROLE_CAMPAIGN_MAP as obsolete', async () => {
    // GIVEN
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([])
    const wrapper = await mountView()

    // THEN
    const select = wrapper.find('select').element as HTMLSelectElement
    expect(select.value).toBe('ROLE_CAMPAIGN_CONTROLLER')
    const obsolete = wrapper.find('option[value="ROLE_CAMPAIGN_MAP"]')
    expect(obsolete.text()).toContain('obsolète, sans effet')
  })
})

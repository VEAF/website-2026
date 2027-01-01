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
  getDiscordGuildRoles: vi.fn(),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm: async () => true }) }))
import {
  createDiscordRoleMapping,
  deleteDiscordRoleMapping,
  getDiscordGuildRoles,
  getDiscordRoleMappings,
} from '@/api/campaign'

async function mountView() {
  const wrapper = mount(DiscordRolesView, { global: { stubs: { AppBreadcrumb: true, DiscordStatusRoles: true } } })
  await flushPromises()
  return wrapper
}

describe('DiscordRolesView « Invité »', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDiscordGuildRoles).mockResolvedValue([])
  })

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
    await wrapper.find('[data-test="site-role-select"]').setValue('ROLE_RADIO_LISTEN')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // THEN
    expect(createDiscordRoleMapping).toHaveBeenCalledWith({ discord_role_id: 'guest', label: 'Invité', role: 'ROLE_RADIO_LISTEN' })
  })
})

// VMCT CHORE-CAMPAIGN-FOLLOWUPS-2026-12-14 02: since FEAT-CAMPAIGN-SITAC-ACCESS the campaign view reads no ROLE_CAMPAIGN_MAP
describe('DiscordRolesView form default', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDiscordGuildRoles).mockResolvedValue([])
  })

  it('preselects a role that still does something, and shows ROLE_CAMPAIGN_MAP as obsolete', async () => {
    // GIVEN
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([])
    const wrapper = await mountView()

    // THEN
    const select = wrapper.find('[data-test="site-role-select"]').element as HTMLSelectElement
    expect(select.value).toBe('ROLE_CAMPAIGN_CONTROLLER')
    const obsolete = wrapper.find('option[value="ROLE_CAMPAIGN_MAP"]')
    expect(obsolete.text()).toContain('obsolète, sans effet')
  })
})

// The Discord server's roles in a dropdown, instead of an id copied from Discord in developer mode
const GUILD_ROLES = [
  { id: '444444444444444444', name: 'Server Booster', color: 0xf47fff, position: 6, managed: true },
  { id: '333333333333333333', name: 'Contrôleur SITAC', color: 0xe74c3c, position: 5, managed: false },
  { id: '111111111111111111', name: 'Pilote', color: 0, position: 2, managed: false },
]

describe('DiscordRolesView Discord server roles', () => {
  beforeEach(() => vi.clearAllMocks())

  it('picks a role in the list: the id is filled and the name pre-filled', async () => {
    // GIVEN
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([])
    vi.mocked(getDiscordGuildRoles).mockResolvedValue(GUILD_ROLES)
    vi.mocked(createDiscordRoleMapping).mockResolvedValue({} as never)
    const wrapper = await mountView()

    // WHEN
    const select = wrapper.find('[data-test="guild-role-select"]')
    expect(select.findAll('option').map((o) => o.text())).toEqual(['Choisir un rôle…', '● Contrôleur SITAC', '● Pilote'])
    await select.setValue('333333333333333333')
    await wrapper.find('[data-test="site-role-select"]').setValue('ROLE_SITAC_RECORDER')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // THEN
    expect(wrapper.find('[data-test="guild-role-id"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="guild-role-dot"]').attributes('style')).toContain('background-color')
    expect(createDiscordRoleMapping).toHaveBeenCalledWith({
      discord_role_id: '333333333333333333',
      label: 'Contrôleur SITAC',
      role: 'ROLE_SITAC_RECORDER',
    })
  })

  it('keeps the « Invité » checkbox working with the list', async () => {
    // GIVEN
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([])
    vi.mocked(getDiscordGuildRoles).mockResolvedValue(GUILD_ROLES)
    vi.mocked(createDiscordRoleMapping).mockResolvedValue({} as never)
    const wrapper = await mountView()

    // WHEN
    await wrapper.find('[data-test="guest-toggle"]').setValue(true)
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // THEN
    expect((wrapper.find('[data-test="guild-role-select"]').element as HTMLSelectElement).disabled).toBe(true)
    expect(createDiscordRoleMapping).toHaveBeenCalledWith({
      discord_role_id: 'guest',
      label: 'Invité',
      role: 'ROLE_CAMPAIGN_CONTROLLER',
    })
  })

  it('shows the Discord name of each mapping and flags an id the server no longer has', async () => {
    // GIVEN
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([
      { id: 1, discord_role_id: '111111111111111111', label: 'Pilote', role: 'ROLE_RADIO' },
      { id: 2, discord_role_id: '999999999999999999', label: 'Ancien rôle', role: 'ROLE_RADIO' },
      { id: 3, discord_role_id: '444444444444444444', label: 'Boosters', role: 'ROLE_RADIO' },
    ])
    vi.mocked(getDiscordGuildRoles).mockResolvedValue(GUILD_ROLES)

    // WHEN
    const wrapper = await mountView()

    // THEN
    const [known, gone, managed] = wrapper.findAll('[data-test="mapping-discord-role"]')
    expect(known.text()).toContain('Pilote')
    expect(known.text()).toContain('111111111111111111')
    expect(known.find('[data-test="mapping-role-missing"]').exists()).toBe(false)
    expect(gone.find('[data-test="mapping-role-missing"]').text()).toContain('absent du Discord')
    expect(gone.text()).toContain('999999999999999999')
    // a role Discord hands out itself is not offered in the list, but it exists: named, not flagged
    expect(managed.text()).toContain('Server Booster')
    expect(managed.find('[data-test="mapping-role-missing"]').exists()).toBe(false)
  })

  it('falls back to typing the id when Discord does not answer', async () => {
    // GIVEN
    vi.mocked(getDiscordRoleMappings).mockResolvedValue([
      { id: 1, discord_role_id: '111111111111111111', label: 'Pilote', role: 'ROLE_RADIO' },
    ])
    vi.mocked(getDiscordGuildRoles).mockRejectedValue(new Error('503'))
    vi.mocked(createDiscordRoleMapping).mockResolvedValue({} as never)
    const wrapper = await mountView()

    // THEN the page says so, and no role is flagged as missing for want of a list
    expect(wrapper.find('[data-test="guild-unavailable"]').text()).toContain("n'a pas pu lire")
    expect(wrapper.find('[data-test="guild-role-select"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="mapping-role-missing"]').exists()).toBe(false)

    // WHEN the id is typed
    await wrapper.find('[data-test="guild-role-id"]').setValue(' 222222222222222222 ')
    await wrapper.find('form').trigger('submit')
    await flushPromises()

    // THEN
    expect(createDiscordRoleMapping).toHaveBeenCalledWith({
      discord_role_id: '222222222222222222',
      label: '',
      role: 'ROLE_CAMPAIGN_CONTROLLER',
    })
  })
})

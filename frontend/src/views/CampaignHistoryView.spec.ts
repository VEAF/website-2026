// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CampaignHistoryView from '@/views/CampaignHistoryView.vue'
import type { CampaignCopy } from '@/types/campaignHistory'

const auth = { user: null as { roles: string[] } | null }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/api/campaignHistory', () => ({
  getCampaignCopies: vi.fn(),
  getCampaignCopy: vi.fn(),
  getCampaignRestores: vi.fn(),
  restoreCampaignCopy: vi.fn(),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const confirm = vi.fn()
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
import { getCampaignCopies, getCampaignCopy, getCampaignRestores, restoreCampaignCopy } from '@/api/campaignHistory'

const KEY = 'foothold2_server@Bouclier de l_Oronte'

function copy(fields: Partial<CampaignCopy>): CampaignCopy {
  return {
    id: '20261213T100000Z',
    copy: 'copies/20261213T100000Z',
    tier: 'hour',
    kind: 'copy',
    saved_at: '2026-12-13T10:00:00Z',
    mission_time: 7200,
    campaign: 'Bouclier',
    zones: { blue: 4, red: 6 },
    sides: { blue: { credits: 1200, resources: 600, air: 300 } },
    units: { blue: 40, red: 80 },
    since_previous: { previous: null, zones_changed: [{ zone: 'Minakh', from: 'red', to: 'blue' }], units_lost: {} },
    ...fields,
  }
}

async function page(roles: string[]) {
  auth.user = { roles }
  const wrapper = mount(CampaignHistoryView, {
    props: { campaignKey: KEY },
    global: { stubs: { AppBreadcrumb: true, RouterLink: true, CampaignMap: true } },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

describe('CampaignHistoryView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = ''
    vi.mocked(getCampaignCopies).mockResolvedValue({
      items: [
        copy({}),
        copy({ id: '20261213T095800Z', copy: 'before-restore/20261213T095800Z', tier: 'before-restore', kind: 'before-restore' }),
        copy({ id: '20261213T060000Z', copy: 'copies/20261213T060000Z', tier: 'hourly' }),
      ],
      total: 3,
    })
    vi.mocked(getCampaignRestores).mockResolvedValue({
      items: [{ at: '2026-12-13T09:58:00Z', by: 'Zip', role: 'admin', copy: 'copies/20261213T095000Z', status: 'done', warned: true, players: 2 }],
      total: 1,
    })
    vi.mocked(getCampaignCopy).mockResolvedValue({
      copy: 'copies/20261213T100000Z',
      summary: copy({}),
      sitac: { campaign: 'Bouclier', zones: [] },
    })
    vi.mocked(restoreCampaignCopy).mockResolvedValue({ status: 'scheduled' })
    confirm.mockResolvedValue(true)
  })

  it('lists the tiered copies apart from the before-restore ones, and the restore log', async () => {
    const wrapper = await page(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'])

    const tiered = wrapper.findAll('[data-test="copy-row"]')
    expect(tiered).toHaveLength(2)
    expect(tiered[0].text()).toContain('Heure en cours')
    expect(tiered[1].text()).toContain('12 dernières heures')
    expect(wrapper.findAll('[data-test="before-restore-row"]')).toHaveLength(1)
    expect(wrapper.find('[data-test="restore-log"]').text()).toContain('Zip')
  })

  it('says what changed since the previous copy, and says so when nothing did', async () => {
    vi.mocked(getCampaignCopies).mockResolvedValue({
      items: [
        copy({ since_previous: { previous: 'a', zones_changed: [], units_lost: {} } }),
        copy({ id: 'b', copy: 'copies/b', since_previous: null }),
        copy({
          id: 'c',
          copy: 'copies/c',
          since_previous: { previous: 'd', zones_changed: [{ zone: 'Minakh', from: 'red', to: null }], units_lost: { blue: 3 } },
        }),
      ],
      total: 3,
    })
    const wrapper = await page(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'])

    const cells = wrapper.findAll('[data-test="changes"]').map((c) => c.text())
    // the bot compares the zone owners and the unit counts: an empty comparison is not a missing one
    expect(cells[0]).toBe('Aucun changement de zone ni perte')
    expect(cells[1]).toBe('Première copie')
    // a zone left without owner is neutral, as the bot counts it
    expect(cells[2]).toBe('Minakh : Rouge → Neutre, Bleu : 3 unité(s) perdue(s)')
  })

  it('shows where the open copy goes until one is opened, and the restored copy by its date', async () => {
    const wrapper = await page(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'])

    expect(wrapper.find('[data-test="copy-placeholder"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="restore-log"]').text()).not.toContain('copies/')

    await wrapper.find('[data-test="copy-row"] [data-test="open"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="copy-placeholder"]').exists()).toBe(false)
  })

  it('opens a copy on the frozen campaign map', async () => {
    const wrapper = await page(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'])

    await wrapper.find('[data-test="copy-row"] [data-test="open"]').trigger('click')
    await flushPromises()

    expect(getCampaignCopy).toHaveBeenCalledWith(KEY, 'copies/20261213T100000Z')
    expect(wrapper.findComponent({ name: 'CampaignMap' }).exists()).toBe(true)
    // frozen on the copy: its losses are aged from when it was written, not from now
    expect(wrapper.findComponent({ name: 'CampaignMap' }).props('frozenAt')).toBe(Date.parse('2026-12-13T10:00:00Z'))
    expect(wrapper.find('[data-test="copy-detail"]').text()).toContain('Minakh')
    // each side's stock and credits (a v-for variable once shadowed the function that writes them)
    expect(wrapper.find('[data-test="copy-detail"]').text()).toContain('Crédits 1200')
    expect(wrapper.find('[data-test="copy-detail"]').text()).toContain('Ressources 600 · Air 300')
  })

  it('a game master restores without the warning option, after a confirmation', async () => {
    const wrapper = await page(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'])
    await wrapper.find('[data-test="copy-row"] [data-test="open"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="warn"]').exists()).toBe(false)
    await wrapper.find('[data-test="restore"]').trigger('click')
    await flushPromises()

    expect(confirm).toHaveBeenCalledWith(expect.any(String), { button: expect.objectContaining({ label: 'Restaurer' }) })
    expect(restoreCampaignCopy).toHaveBeenCalledWith(KEY, { copy: 'copies/20261213T100000Z', warn: false, delay: 0 })
    expect(toast.success).toHaveBeenCalled()
  })

  it('an admin may warn the players and choose the delay', async () => {
    const wrapper = await page(['ROLE_USER', 'ROLE_CAMPAIGN_ADMIN'])
    await wrapper.find('[data-test="copy-row"] [data-test="open"]').trigger('click')
    await flushPromises()

    await wrapper.find('[data-test="warn"]').setValue(true)
    await wrapper.find('[data-test="delay"]').setValue('3')
    await wrapper.find('[data-test="restore"]').trigger('click')
    await flushPromises()

    expect(restoreCampaignCopy).toHaveBeenCalledWith(KEY, { copy: 'copies/20261213T100000Z', warn: true, delay: 180 })
  })

  it('says why a game master is refused while players are connected', async () => {
    vi.mocked(restoreCampaignCopy).mockRejectedValue({ isAxiosError: true, response: { status: 409, data: { detail: { reason: 'players_connected' } } } })
    const wrapper = await page(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'])
    await wrapper.find('[data-test="copy-row"] [data-test="open"]').trigger('click')
    await flushPromises()

    await wrapper.find('[data-test="restore"]').trigger('click')
    await flushPromises()

    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('joueurs sont connectés'))
  })

  it('does nothing when the confirmation is declined', async () => {
    confirm.mockResolvedValue(false)
    const wrapper = await page(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'])
    await wrapper.find('[data-test="copy-row"] [data-test="open"]').trigger('click')
    await flushPromises()

    await wrapper.find('[data-test="restore"]').trigger('click')
    await flushPromises()

    expect(restoreCampaignCopy).not.toHaveBeenCalled()
  })
})

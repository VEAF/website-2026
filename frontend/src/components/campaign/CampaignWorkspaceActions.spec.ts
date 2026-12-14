// @vitest-environment happy-dom
// A website user's actions in the mission (VMCT FEAT-CAMPAIGN-SITAC-GAME-MASTER): the menu of a right click on the map
// and the « Campagne » panel, per campaign role, and the notice of each answer.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { buildMapModel } from '@/utils/campaign'
import type { CampaignData, CampaignSitac, LatLon } from '@/types/campaign'
import realFull from '@/utils/fixtures/northern-syria-full.json'

const auth = { canSendRadio: false, canListenRadio: false, user: null as { roles: string[] } | null }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const confirm = vi.fn(async () => true)
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
const runCampaignAction = vi.fn()
vi.mock('@/api/campaign', () => ({
  runCampaignAction: (...args: unknown[]) => runCampaignAction(...args),
  getCampaignPoint: vi.fn(async () => ({ elevation: 0, latitude: 0, longitude: 0 })),
}))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} })

const DATA = realFull as unknown as CampaignData
const SHOP = {
  items: [
    {
      id: 'cap',
      title: 'CAP',
      price: 500,
      targets: [
        { name: 'Kutaisi', title: 'Kutaisi' },
        { name: 'Senaki', title: 'Senaki-Kolkhi' },
      ],
    },
  ],
  upgrades: [],
  upgrade_zones: [],
}
const MapStub = {
  name: 'CampaignMap',
  props: ['sitac', 'fullscreen', 'tool', 'rulerPoints', 'markpoints', 'coordFormat', 'unit', 'radioReady', 'speakers'],
  emits: ['cursor', 'mapClick', 'markpointClick', 'radioTarget', 'mapMenu'],
  methods: { focus: vi.fn() },
  template: '<div class="map-stub" />',
}

/** The backend's `action_role` for the roles a spec gives; `PILOT` stands for a base pilot (a member, say). */
function actionRoleOf(roles: string[] | null): string | null {
  if (!roles) return null
  if (roles.includes('ROLE_CAMPAIGN_GAMEMASTER')) return 'game_master'
  if (roles.includes('ROLE_CAMPAIGN_CONTROLLER')) return 'controller'
  return roles.includes('PILOT') ? 'pilot' : null
}

async function mountWorkspace(roles: string[] | null, view = 'advanced', sitac: CampaignSitac = { ...(DATA.sitac as CampaignSitac), shop: SHOP }) {
  auth.user = roles ? { roles } : null
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(`/campaign/${encodeURIComponent(DATA.key)}/fullscreen`)
  const data = { ...DATA, view, sitac, action_role: actionRoleOf(roles) } as CampaignData
  const wrapper = mount(CampaignWorkspace, {
    props: { data, sitac, model: buildMapModel(sitac), fetchedAt: Date.now(), nextRefreshAt: Date.now() + 30_000, wide: true },
    global: { plugins: [router], stubs: { CampaignMap: MapStub, RadioTool: true } },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
type Wrapper = Awaited<ReturnType<typeof mountWorkspace>>
const POINT: LatLon = [42.1, 41.7]
async function rightClick(w: Wrapper) {
  w.findComponent({ name: 'CampaignMap' }).vm.$emit('mapMenu', POINT, { x: 100, y: 120 })
  await flushPromises()
}

describe('CampaignWorkspace actions', () => {
  let wrapper: Wrapper | null = null
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.clearAllMocks()
    confirm.mockImplementation(async () => true)
  })

  it('opens no menu and no campaign panel for a visitor', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'ROLE_CAMPAIGN_MAP'], 'public')

    // WHEN
    await rightClick(wrapper)

    // THEN
    expect(wrapper.find('[data-testid="action-menu"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="rail-campaign"]').exists()).toBe(false)
  })

  it('lets a pilot pop a red smoke at the point, and tells him it was done', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'Zip (site) : -smoke, color red' })

    // WHEN
    await rightClick(wrapper)
    expect(wrapper.find('[data-testid="action-group-fire"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="action-group-task"]').exists()).toBe(false)
    await wrapper.find('[data-testid="action-smoke.red"]').trigger('click')
    await flushPromises()

    // THEN
    expect(confirm).not.toHaveBeenCalled()
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, { kind: 'marker', lat: 42.1, lon: 41.7, text: '-smoke, color red' })
    expect(toast.success).toHaveBeenCalledWith('Zip (site) : -smoke, color red')
    expect(wrapper.find('[data-testid="action-menu"]').exists()).toBe(false)
    expect(wrapper.emitted('refresh')).toHaveLength(1)
  })

  it("asks the game master to confirm a shelling, and sends nothing when he declines", async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'], 'full')
    confirm.mockImplementation(async () => false)

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-shell"]').trigger('click')
    await flushPromises()

    // THEN
    expect(confirm).toHaveBeenCalledOnce()
    expect(runCampaignAction).not.toHaveBeenCalled()
  })

  it("posts the game master's free task with its order", async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'ROLE_CAMPAIGN_GAMEMASTER'], 'full')
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'Tâche n°3 postée' })

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-task.free"]').trigger('click')
    await wrapper.find('#action-task-text').setValue('Escort the convoy')
    await wrapper.find('[data-testid="action-task-form"]').trigger('submit')
    await flushPromises()

    // THEN
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, {
      kind: 'marker',
      lat: 42.1,
      lon: 41.7,
      text: '_task free, text Escort the convoy',
    })
  })

  it("tells why the mission refused", async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: false, reason: 'level', message: null })

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-typed"]').setValue('-shell')
    await wrapper.find('[data-testid="action-typed-form"]').trigger('submit')
    await flushPromises()

    // THEN
    expect(toast.warning).toHaveBeenCalledWith('Refusé : votre rôle ne le permet pas')
    expect(wrapper.emitted('refresh')).toBeUndefined()
  })

  it('tells a refusal of the bot by its reason', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockRejectedValue(
      Object.assign(new Error('429'), { isAxiosError: true, response: { status: 429, data: { detail: { reason: 'rate_limited' } } } }),
    )

    // WHEN
    await rightClick(wrapper)
    await wrapper.find('[data-testid="action-smoke.green"]').trigger('click')
    await flushPromises()

    // THEN
    expect(toast.warning).toHaveBeenCalledWith("Trop d'actions : attendez une minute")
  })

  it('lets a pilot buy a shop item from the campaign panel, after confirming its price', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true, message: 'Zip (site) : CAP' })

    // WHEN
    await wrapper.find('[data-testid="rail-campaign"]').trigger('click')
    await wrapper.find('[data-testid="shop-buy-cap"]').trigger('click')
    await flushPromises()

    // THEN the destination shown is the one sent, and the confirmation names it
    expect((wrapper.find('[data-testid="shop-item"] select').element as HTMLSelectElement).value).toBe('Kutaisi')
    expect(confirm).toHaveBeenCalledWith('CAP → Kutaisi pour 500 crédits : confirmer ?')
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, { kind: 'campaign', action: 'buy', item: 'cap', target: 'Kutaisi' })
    expect(toast.success).toHaveBeenCalledWith('Zip (site) : CAP')
  })

  it('sends the destination the user picked', async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'PILOT'])
    runCampaignAction.mockResolvedValue({ key: DATA.key, id: '1', ok: true })

    // WHEN
    await wrapper.find('[data-testid="rail-campaign"]').trigger('click')
    await wrapper.find('[data-testid="shop-item"] select').setValue('Senaki')
    await wrapper.find('[data-testid="shop-buy-cap"]').trigger('click')
    await flushPromises()

    // THEN
    expect(confirm).toHaveBeenCalledWith('CAP → Senaki-Kolkhi pour 500 crédits : confirmer ?')
    expect(runCampaignAction).toHaveBeenCalledWith(DATA.key, { kind: 'campaign', action: 'buy', item: 'cap', target: 'Senaki' })
  })
})

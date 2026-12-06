// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import CampaignMapView from '@/views/CampaignMapView.vue'
import type { CampaignData } from '@/types/campaign'

vi.mock('@/api/campaign', () => ({ getCampaign: vi.fn() }))
import { getCampaign } from '@/api/campaign'

const KEY = 'foothold2_server@Bouclier de l_Oronte'

const DATA: CampaignData = {
  key: KEY,
  server_name: 'VEAF - Foothold 2',
  campaign: 'Bouclier',
  theatre: 'Syria',
  kind: 'veaf',
  view: 'advanced',
  updated_at: '2026-12-05T10:00:00+00:00',
  age_seconds: 42,
  stale: false,
  server_status: 'Running',
  sitac: {
    zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }],
    supply: { blue: { stock: 10, routes: [], deliveries: [] } },
  },
} as CampaignData

async function mountAt(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(path)
  const route = router.currentRoute.value
  const props = route.name === 'campaign-fullscreen' ? { campaignKey: KEY, fullscreen: true } : { campaignKey: KEY }
  const wrapper = mount(CampaignMapView, {
    props,
    global: {
      plugins: [router],
      stubs: {
        // same props as the real component (a bare `fullscreen` attribute is a boolean true)
        CampaignMap: {
          name: 'CampaignMap',
          props: { sitac: Object, fullscreen: Boolean, fullscreenHref: String, view: String, extras: Array },
          emits: ['update:extras'],
          template: '<div class="map-stub" />',
        },
      },
    },
  })
  await flushPromises()
  return wrapper
}

describe('CampaignMapView', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.mocked(getCampaign).mockResolvedValue(DATA)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(getCampaign).mockReset()
  })

  it('offers the full-screen map of the same campaign in a new tab', async () => {
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}`)

    const map = wrapper.findComponent({ name: 'CampaignMap' })
    expect(map.props('fullscreenHref')).toBe('/campaign/foothold2_server@Bouclier%20de%20l_Oronte/fullscreen')
    expect(map.props('fullscreen')).toBeFalsy()
    expect(wrapper.find('[data-testid="supply-panel"]').exists()).toBe(true)
  })

  it('renders the map alone in full screen: no title, no panels, no full-screen button', async () => {
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)

    const map = wrapper.findComponent({ name: 'CampaignMap' })
    expect(map.exists()).toBe(true)
    expect(map.props('sitac')).toEqual(DATA.sitac)
    expect(map.props('fullscreen')).toBe(true)
    expect(map.props('fullscreenHref')).toBeUndefined()
    expect(wrapper.find('h1').exists()).toBe(false)
    expect(wrapper.find('[data-testid="supply-panel"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="campaign-fullscreen"]').classes()).toContain('h-screen')
  })

  it('asks the backend with the key only, and refreshes like the page', async () => {
    await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)
    expect(getCampaign).toHaveBeenCalledTimes(1)
    expect(vi.mocked(getCampaign).mock.calls[0]).toEqual([KEY])

    vi.advanceTimersByTime(30_000)
    await flushPromises()
    expect(getCampaign).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['public', 'Vue publique'],
    ['advanced', 'Vue avancée'],
    ['full', 'Vue maître de jeu'],
  ] as const)('labels the level the server returned (%s) on the full-screen map', async (view, label) => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, view })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)

    expect(wrapper.find('[data-testid="view-level"]').text()).toBe(label)
  })

  it('labels the level on the normal page too', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, view: 'public' })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}`)

    expect(wrapper.find('[data-testid="view-level"]').text()).toContain('Vue publique')
  })

  it('says the data is frozen on the full-screen map, like the page', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, stale: true, age_seconds: 600 })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)

    expect(wrapper.find('[data-testid="freshness"]').text()).toContain('Données figées')
    expect(wrapper.find('[data-testid="freshness"]').text()).toContain('10 min')
  })

  it('keeps the last map and says the refresh failed on the full-screen map', async () => {
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)
    expect(wrapper.find('[data-testid="refresh-error"]').exists()).toBe(false)

    vi.mocked(getCampaign).mockRejectedValue(new Error('network'))
    vi.advanceTimersByTime(30_000)
    await flushPromises()

    expect(wrapper.findComponent({ name: 'CampaignMap' }).exists()).toBe(true)
    expect(wrapper.find('[data-testid="refresh-error"]').text()).toContain('Le bot DCS a renvoyé une erreur.')
    expect(wrapper.find('[data-testid="refresh-error"]').text()).toContain('Sauvegarde du')
  })

  it("labels the panels own side and enemy from player_side", async () => {
    vi.mocked(getCampaign).mockResolvedValue({
      ...DATA,
      view: 'full',
      sitac: {
        player_side: 'red',
        zones: DATA.sitac.zones,
        sides: { blue: { resources: 10 }, red: { resources: 20 } },
        supply: { blue: { stock: 1 }, red: { stock: 2 } },
      },
    })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}`)
    // the enemy's side only shows once the game master switches its extras on
    await wrapper.findComponent({ name: 'CampaignMap' }).vm.$emit('update:extras', ['enemySupply', 'enemyResources'])
    await flushPromises()

    const titles = wrapper.findAll('[data-testid="supply-panel"] h2').map((h) => h.text())
    expect(titles).toEqual(['Ravitaillement de votre camp (Rouge)', 'Ravitaillement ennemi (Bleu)'])
    const stock = wrapper.findAll('[data-testid="side-stock"]').map((s) => s.text())
    expect(stock[0]).toContain('Votre camp')
    expect(stock[0]).toContain('20')
    expect(stock[1]).toContain('Ennemi')
  })

  it('reads a block with no player_side as blue', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, sitac: { ...DATA.sitac, sides: { blue: { resources: 10 } } } })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}`)

    expect(wrapper.find('[data-testid="supply-panel"] h2').text()).toBe('Ravitaillement de votre camp (Bleu)')
    expect(wrapper.find('[data-testid="side-stock"]').text()).toContain('Votre camp')
  })
})

describe('CampaignMapView game master extras', () => {
  const FULL_DATA = {
    ...DATA,
    view: 'full',
    sitac: {
      player_side: 'blue',
      zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }],
      sides: { blue: { credits: 100, resources: 50 }, red: { credits: 200, resources: 80 } },
      units: [
        { side: 'red', kind: 'sam', type: 'SA-6', group: 'seen', lat: 36.3, lon: 36.4, detected: true },
        { side: 'red', kind: 'sam', type: 'SA-6', group: 'hidden', lat: 36.3, lon: 36.4, detected: false },
      ],
      supply: {
        blue: { stock: 10, routes: [], deliveries: [] },
        red: { stock: 20, per_hour: 3, routes: [{ zone: 'Tabqa', source: 'B' }], deliveries: [] },
      },
    },
  } as unknown as CampaignData

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.mocked(getCampaign).mockResolvedValue(FULL_DATA)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(getCampaign).mockReset()
  })

  const PATH = `/campaign/${encodeURIComponent(KEY)}`

  it('hands the map the pilot view: no undetected enemy unit, no enemy supply or resources', async () => {
    const wrapper = await mountAt(PATH)

    const map = wrapper.findComponent({ name: 'CampaignMap' })
    expect(map.props('view')).toBe('full')
    expect(map.props('extras')).toEqual([])
    const sitac = map.props('sitac') as NonNullable<CampaignData['sitac']>
    expect(sitac.units!.map((u) => u.group)).toEqual(['seen'])
    expect(Object.keys(sitac.supply!)).toEqual(['blue'])
    expect(Object.keys(sitac.sides!)).toEqual(['blue'])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="supply-panel"] .card')).toHaveLength(1)
    expect(wrapper.find('[data-testid="view-level"]').text()).toContain('Vue maître de jeu')
  })

  it("shows the enemy's resources in the header and the panel once that extra is on, and keeps it after a refresh", async () => {
    const wrapper = await mountAt(PATH)
    const map = wrapper.findComponent({ name: 'CampaignMap' })

    await map.vm.$emit('update:extras', ['enemyResources'])
    await flushPromises()
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="supply-panel"]').text()).toContain('20')
    expect(wrapper.find('[data-testid="supply-panel"]').text()).not.toContain('Tabqa')

    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
    expect(vi.mocked(getCampaign).mock.calls.length).toBeGreaterThan(1)
    expect(wrapper.findComponent({ name: 'CampaignMap' }).props('extras')).toEqual(['enemyResources'])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(2)
  })

  it('has no extras for an advanced pilot: the block reaches the map as received', async () => {
    vi.mocked(getCampaign).mockResolvedValue(DATA)
    const wrapper = await mountAt(PATH)

    const map = wrapper.findComponent({ name: 'CampaignMap' })
    expect(map.props('view')).toBe('advanced')
    expect(map.props('sitac')).toEqual(DATA.sitac)
  })

  it('keeps the extras on the full-screen tab too', async () => {
    const wrapper = await mountAt(`${PATH}/fullscreen`)
    const map = wrapper.findComponent({ name: 'CampaignMap' })

    await map.vm.$emit('update:extras', ['enemyUnits'])
    await flushPromises()
    const sitac = wrapper.findComponent({ name: 'CampaignMap' }).props('sitac') as NonNullable<CampaignData['sitac']>
    expect(sitac.units!.map((u) => u.group)).toEqual(['seen', 'hidden'])
  })
})

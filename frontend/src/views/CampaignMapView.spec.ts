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
          props: { sitac: Object, fullscreen: Boolean, fullscreenHref: String },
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
})

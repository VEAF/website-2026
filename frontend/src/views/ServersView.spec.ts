// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import ServersView from '@/views/ServersView.vue'
import type { CampaignListItem } from '@/types/campaign'

vi.mock('@/api/servers', () => ({ getDcsBotServers: vi.fn() }))
vi.mock('@/api/campaign', () => ({ getCampaigns: vi.fn() }))
const auth = { canSendRadio: false, canListenRadio: false }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
import { getDcsBotServers } from '@/api/servers'
import { getCampaigns } from '@/api/campaign'

const KEY = 'foothold2_server@Northern Syria'

const server = (name: string, sitac_url: string | null) => ({
  name, status: 'Running', num_players: 0, sitac_url, mission: null, players: [],
})
const campaign = (key: string, server_name: string): CampaignListItem => ({
  key, server_name, campaign: key, theatre: 'Syria', kind: null, updated_at: null, server_status: null, server_label: null,
})

async function mapIcon(campaigns: CampaignListItem[] | Error, sitacUrl: string | null = 'https://x') {
  vi.mocked(getDcsBotServers).mockResolvedValue({ servers: [server('Campagne', sitacUrl), server('Libre', null)], stats: null } as never)
  if (campaigns instanceof Error) vi.mocked(getCampaigns).mockRejectedValue(campaigns)
  else vi.mocked(getCampaigns).mockResolvedValue(campaigns)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      ...campaignRoutes,
      { path: '/servers/:serverName', name: 'server-detail', component: { template: '<div />' } },
    ],
  })
  const wrapper = mount(ServersView, { global: { plugins: [router], stubs: { AppBreadcrumb: true } } })
  await flushPromises()
  const icons = wrapper.findAll('a[title="Carte de campagne"], a[title="SITAC Foothold"]')
  expect(icons.length).toBe(sitacUrl ? 1 : 0) // only a server with a `sitac_url` has one
  return icons[0]
}

const mapIconHref = async (campaigns: CampaignListItem[] | Error) => (await mapIcon(campaigns)).attributes('href')

describe('ServersView campaign map icon', () => {
  beforeEach(() => vi.clearAllMocks())

  it('opens the map of the server\'s only campaign', async () => {
    expect(await mapIconHref([campaign(KEY, 'Campagne'), campaign('o@x', 'Autre')])).toBe(
      "/campaign/foothold2_server@Northern%20Syria",
    )
  })

  it('keeps the list when the server has several campaigns', async () => {
    expect(await mapIconHref([campaign('a@x', 'Campagne'), campaign('b@x', 'Campagne')])).toBe('/campaign')
  })

  it('opens the old Foothold SITAC in a new tab when the server has no campaign', async () => {
    for (const campaigns of [[campaign('o@x', 'Autre')], new Error('down')]) {
      const icon = await mapIcon(campaigns, 'https://foothold.example/sitac')
      expect(icon.attributes('href')).toBe('https://foothold.example/sitac')
      expect(icon.attributes('title')).toBe('SITAC Foothold')
      expect(icon.attributes('target')).toBe('_blank')
      expect(icon.attributes('rel')).toBe('noopener noreferrer')
    }
  })
})

describe('ServersView live map icon', () => {
  beforeEach(() => vi.clearAllMocks())

  it("opens the live map of each running server's mission, never a stopped one's", async () => {
    // GIVEN a running server and a stopped one
    vi.mocked(getDcsBotServers).mockResolvedValue({
      servers: [server('VEAF - Open Training', null), { ...server('VEAF - Off', null), status: 'Shutdown' }],
      stats: null,
    } as never)
    vi.mocked(getCampaigns).mockResolvedValue([])
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [...campaignRoutes, { path: '/servers/:serverName', name: 'server-detail', component: { template: '<div />' } }],
    })

    // WHEN
    const wrapper = mount(ServersView, { global: { plugins: [router], stubs: { AppBreadcrumb: true } } })
    await flushPromises()

    // THEN
    expect(wrapper.findAll('[data-test="live-map-link"]').map((l) => l.attributes('href'))).toEqual([
      '/campaign/server:VEAF%20-%20Open%20Training',
    ])
  })
})

describe('ServersView radio button', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDcsBotServers).mockResolvedValue({
      servers: [server('VEAF - Privé 1', null), server('VEAF - Public', null)], stats: null,
    } as never)
  })

  async function radioLinks(canListenRadio: boolean, canSendRadio = canListenRadio) {
    Object.assign(auth, { canListenRadio, canSendRadio })
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        ...campaignRoutes,
        { path: '/', component: { template: '<div />' } },
        { path: '/radio', name: 'radio', component: { template: '<div />' } },
        { path: '/servers/:serverName', name: 'server-detail', component: { template: '<div />' } },
      ],
    })
    const wrapper = mount(ServersView, { global: { plugins: [router], stubs: { AppBreadcrumb: true } } })
    await flushPromises()
    return wrapper.findAll('[data-test="radio-link"]')
  }

  it('opens the radio page with each server already picked', async () => {
    const links = await radioLinks(true)

    expect(links.map((l) => l.attributes('href'))).toEqual([
      '/radio?server=VEAF+-+Priv%C3%A9+1',
      '/radio?server=VEAF+-+Public',
    ])
  })

  it('shows to a user who may listen but not send (banned): the page lets them listen', async () => {
    expect(await radioLinks(true, false)).toHaveLength(2)
  })

  it('is hidden from a user who may not listen (a visitor)', async () => {
    expect(await radioLinks(false)).toHaveLength(0)
  })
})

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

const server = (name: string, campaign_server = false, status = 'Running') => ({
  name, status, num_players: 0, campaign_server, mission: null, players: [],
})
const campaign = (key: string, server_name: string): CampaignListItem => ({
  key, server_name, campaign: key, theatre: 'Syria', kind: null, updated_at: null, server_status: null, server_label: null,
})

async function mountWith(servers: ReturnType<typeof server>[], campaigns: CampaignListItem[] | Error = []) {
  vi.mocked(getDcsBotServers).mockResolvedValue({ servers, stats: null } as never)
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
  return wrapper
}

const campaignIcons = (wrapper: Awaited<ReturnType<typeof mountWith>>) => wrapper.findAll('[data-test="campaign-map-link"]')
const liveIcons = (wrapper: Awaited<ReturnType<typeof mountWith>>) => wrapper.findAll('[data-test="live-map-link"]')

async function campaignIconHref(campaigns: CampaignListItem[] | Error) {
  const wrapper = await mountWith([server('Campagne', true), server('Libre')], campaigns)
  const icons = campaignIcons(wrapper)
  expect(icons).toHaveLength(1) // only the server marked « Serveur de campagne »
  return icons[0].attributes('href')
}

describe('ServersView campaign map icon', () => {
  beforeEach(() => vi.clearAllMocks())

  it("opens the map of the server's only campaign", async () => {
    expect(await campaignIconHref([campaign(KEY, 'Campagne'), campaign('o@x', 'Autre')])).toBe(
      '/campaign/foothold2_server@Northern%20Syria',
    )
  })

  it('opens the list of campaigns when the server has several campaigns, none saved yet, or the bot is down', async () => {
    for (const campaigns of [[campaign('a@x', 'Campagne'), campaign('b@x', 'Campagne')], [campaign('o@x', 'Autre')], new Error('down')]) {
      expect(await campaignIconHref(campaigns)).toBe('/campaign')
    }
  })

  it('never leads out of the site (the old Foothold SITAC is gone)', async () => {
    const wrapper = await mountWith([server('Campagne', true)])
    expect(wrapper.findAll('a[target="_blank"]')).toHaveLength(0)
  })

  it('does not load the campaigns when no server is a campaign server', async () => {
    await mountWith([server('Libre')])
    expect(getCampaigns).not.toHaveBeenCalled()
  })
})

describe('ServersView: a single map icon per server', () => {
  beforeEach(() => vi.clearAllMocks())

  it('shows the campaign map on a campaign server, the live map on any other running one, nothing on a stopped one', async () => {
    // GIVEN a campaign server, an Open Training, a stopped server
    const wrapper = await mountWith([
      server('VEAF - Campagne', true),
      server('VEAF - Open Training'),
      server('VEAF - Off', false, 'Shutdown'),
    ])

    // THEN
    const rows = wrapper.findAll('tbody tr')
    expect(rows.map((r) => [r.findAll('[data-test="campaign-map-link"]').length, r.findAll('[data-test="live-map-link"]').length])).toEqual([
      [1, 0],
      [0, 1],
      [0, 0],
    ])
    expect(liveIcons(wrapper).map((l) => l.attributes('href'))).toEqual(['/campaign/server:VEAF%20-%20Open%20Training'])
    expect(liveIcons(wrapper)[0].attributes('title')).toBe('Carte temps réel')
    expect(campaignIcons(wrapper)[0].attributes('title')).toBe('Carte de campagne')
  })
})

describe('ServersView radio button', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDcsBotServers).mockResolvedValue({
      servers: [server('VEAF - Privé 1'), server('VEAF - Public')], stats: null,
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

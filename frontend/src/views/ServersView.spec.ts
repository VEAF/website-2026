// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import ServersView from '@/views/ServersView.vue'
import type { CampaignListItem } from '@/types/campaign'

vi.mock('@/api/servers', () => ({ getDcsBotServers: vi.fn() }))
vi.mock('@/api/campaign', () => ({ getCampaigns: vi.fn() }))
import { getDcsBotServers } from '@/api/servers'
import { getCampaigns } from '@/api/campaign'

const KEY = 'foothold2_server@Northern Syria'

const server = (name: string, sitac_url: string | null) => ({
  name, status: 'Running', num_players: 0, sitac_url, mission: null, players: [],
})
const campaign = (key: string, server_name: string): CampaignListItem => ({
  key, server_name, campaign: key, theatre: 'Syria', kind: null, updated_at: null, server_status: null, server_label: null,
})

async function mapIconHref(campaigns: CampaignListItem[] | Error) {
  vi.mocked(getDcsBotServers).mockResolvedValue({ servers: [server('Campagne', 'https://x'), server('Libre', null)], stats: null } as never)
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
  const icons = wrapper.findAll('a[title="Carte de campagne"]')
  expect(icons).toHaveLength(1) // only the server with a campaign has one
  return icons[0].attributes('href')
}

describe('ServersView campaign map icon', () => {
  beforeEach(() => vi.clearAllMocks())

  it('opens the map of the server\'s only campaign', async () => {
    expect(await mapIconHref([campaign(KEY, 'Campagne'), campaign('o@x', 'Autre')])).toBe(
      "/campaign/foothold2_server@Northern%20Syria",
    )
  })

  it('keeps the list when the server has several campaigns, none, or the bot is down', async () => {
    expect(await mapIconHref([campaign('a@x', 'Campagne'), campaign('b@x', 'Campagne')])).toBe('/campaign')
    expect(await mapIconHref([campaign('o@x', 'Autre')])).toBe('/campaign')
    expect(await mapIconHref(new Error('down'))).toBe('/campaign')
  })
})

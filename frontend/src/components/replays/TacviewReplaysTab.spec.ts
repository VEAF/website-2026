// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import TacviewReplaysTab from '@/components/replays/TacviewReplaysTab.vue'
import type { ReplayContext, ReplayList } from '@/types/replays'

vi.mock('@/api/replays', () => ({
  getReplayContext: vi.fn(),
  getReplays: vi.fn(),
  searchReplayPilots: vi.fn(),
}))
import { getReplayContext, getReplays, searchReplayPilots } from '@/api/replays'

const LIST: ReplayList = {
  rows: [
    {
      id: 46,
      server_name: 'VEAF - Public 1',
      title: 'Foothold',
      size: 12_345_678,
      duration: 5400,
      recorded_at: '2026-12-18T20:30:00',
      aircraft: 3,
    },
  ],
  total: 1,
  offset: 0,
  limit: 25,
  indexed: true,
}

async function mountAt(query: Record<string, string> = {}, context: Partial<ReplayContext> = {}, all = LIST.rows) {
  vi.mocked(getReplayContext).mockResolvedValue({
    servers: ['VEAF - Public 1', 'VEAF - Public 2'],
    has_player: true,
    can_see_all: true,
    ...context,
  })
  vi.mocked(getReplays).mockImplementation(async ({ offset = 0, limit = 25 }) => ({
    ...LIST,
    rows: all.slice(offset, offset + limit),
    total: all.length,
  }))
  const router: Router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/replays', name: 'replays', component: TacviewReplaysTab },
      { path: '/replays/:id', name: 'replay-detail', component: { template: '<div />' } },
    ],
  })
  await router.push({ name: 'replays', query })
  const wrapper = mount(TacviewReplaysTab, { attachTo: document.body, global: { plugins: [router] } })
  await flushPromises()
  return { wrapper, router }
}

const lastCall = () => vi.mocked(getReplays).mock.lastCall?.[0]

describe('TacviewReplaysTab', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.useRealTimers())

  it('lists the recordings of the first page', async () => {
    const { wrapper } = await mountAt()

    expect(lastCall()).toMatchObject({ offset: 0, limit: 100, mine: false })
    expect(wrapper.findAll('[data-test="replay-row"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('1 enregistrement')
    expect(wrapper.text()).toContain('Foothold')
    // the retention is the bot's setting: no figure written in the page (FIX-SITE-DOC-REVIEW-6-44 04)
    expect(wrapper.text()).not.toMatch(/\d+ jours/)
  })

  it('says when each recording ran, start and end, and that its time leaves the pauses out', async () => {
    // GIVEN a run of 12:01 → 18:02 UTC whose flight time is 1 h 20
    vi.mocked(getReplays).mockResolvedValueOnce({
      ...LIST,
      rows: [{ ...LIST.rows[0], duration: 4800, recorded_at: '2026-12-19T12:01:00', ended_at: '2026-12-19T18:02:00' }],
    })
    // WHEN the list opens
    const { wrapper } = await mountAt()
    // THEN the row gives both ends, and the column says what its time is
    const row = wrapper.get('[data-test="replay-row"]').text()
    expect(row).toContain('→')
    expect(row).toContain(new Date('2026-12-19T18:02:00Z').toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }))
    expect(wrapper.text()).toContain('Temps de vol enregistré')
    expect(wrapper.text()).not.toContain('Durée')
  })

  it('reads the whole list, and the filters of its columns from the address', async () => {
    const row = (id: number, server_name: string) => ({ ...LIST.rows[0], id, server_name })
    const all = Array.from({ length: 130 }, (_, i) => row(i, i < 110 ? 'VEAF - Public 1' : 'VEAF - Public 2'))
    const filters = JSON.stringify({ server: { in: ['VEAF - Public 2'] } })
    const { wrapper } = await mountAt({ pilot: 'Viper', filters }, {}, all)

    expect(vi.mocked(getReplays).mock.calls.map(([asked]) => asked)).toEqual([
      { pilot: 'Viper', mine: false, show_empty: false, offset: 0, limit: 100 },
      { pilot: 'Viper', mine: false, show_empty: false, offset: 100, limit: 100 },
    ])
    expect(wrapper.findAll('[data-test="replay-row"]')).toHaveLength(20)
    expect(wrapper.text()).toContain('20 sur 130 lignes')
  })

  it('cuts the list in pages of 25, and goes back to the first on a sort, kept in the address', async () => {
    const all = Array.from({ length: 30 }, (_, i) => ({ ...LIST.rows[0], id: i, aircraft: i }))
    const { wrapper, router } = await mountAt({}, {}, all)
    expect(wrapper.findAll('[data-test="replay-row"]')).toHaveLength(25)
    await wrapper.findAll('button').find((b) => b.text() === 'Suivant')!.trigger('click')
    expect(wrapper.findAll('[data-test="replay-row"]')).toHaveLength(5)

    await wrapper.find('[data-sort="aircraft"]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query).toEqual({ sort: '-aircraft' })
    expect(wrapper.findAll('[data-test="replay-row"]')).toHaveLength(25)
    expect(wrapper.find('[data-test="replay-row"]').text()).toContain('29')
    expect(getReplays).toHaveBeenCalledOnce()
  })

  it('the filter of a column goes in the address and keeps the tab; « Effacer tous les filtres » takes it off', async () => {
    const { wrapper, router } = await mountAt({ tab: 'tacview', pilot: 'Viper' })

    await wrapper.find('[data-filter="mission"]').trigger('click')
    await flushPromises()
    const menu = document.querySelector<HTMLElement>('[data-test="column-menu"]')!
    const search = menu.querySelector<HTMLInputElement>('[data-test="search"]')!
    search.value = 'foot'
    search.dispatchEvent(new Event('input'))
    menu.dispatchEvent(new Event('submit', { cancelable: true }))
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ tab: 'tacview', pilot: 'Viper', filters: '{"mission":{"has":"foot"}}' })

    await wrapper.find('[data-test="clear-filters"]').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ tab: 'tacview', pilot: 'Viper' })
  })

  it('a date filter reads the time of the recording in UTC, on the clock of the visitor', async () => {
    const keep = async (from: string) =>
      (await mountAt({ filters: JSON.stringify({ date: { from } }) })).wrapper.findAll('[data-test="replay-row"]').length
    expect(await keep('2026-12-18T20:30:00.000Z')).toBe(1)
    expect(await keep('2026-12-18T20:31:00.000Z')).toBe(0)
  })


  it('the pilot box filters once typing pauses, and suggests names', async () => {
    vi.useFakeTimers()
    vi.mocked(searchReplayPilots).mockResolvedValue([{ name: 'Viper', hits: 4 }])
    const { wrapper, router } = await mountAt()

    await wrapper.find('[data-test="filter-pilot"]').setValue('Vip')
    await vi.advanceTimersByTimeAsync(300)
    await flushPromises()

    expect(router.currentRoute.value.query).toEqual({ pilot: 'Vip' })
    expect(searchReplayPilots).toHaveBeenCalledWith('Vip')
    expect(wrapper.find('datalist option').attributes('value')).toBe('Viper')
  })

  it('« Mes vols » asks for the visitor\'s own flights, without the pilot filter', async () => {
    const { wrapper, router } = await mountAt({ pilot: 'Viper' })

    await wrapper.find('[data-test="filter-mine"]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query).toMatchObject({ mine: '1' })
    expect(lastCall()).toMatchObject({ mine: true, pilot: undefined })
  })

  it('« Mes vols » is off without a linked DCS player', async () => {
    const { wrapper } = await mountAt({}, { has_player: false })

    const button = wrapper.find('[data-test="filter-mine"]')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('title')).toContain("n'est pas encore relié")
  })

  it('a member sees their own flights only: no pilot filter, no « Mes vols »', async () => {
    const { wrapper } = await mountAt({ pilot: 'Viper', mine: '1' }, { can_see_all: false })

    expect(wrapper.find('[data-test="filter-pilot"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="filter-mine"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="own-only"]').exists()).toBe(true)
    // a pilot name left in the address is not sent: the backend would refuse it
    expect(lastCall()).toMatchObject({ pilot: undefined, mine: false })
  })

  it('« Afficher les enregistrements vides » asks for them, for ROLE_REPLAYS_ALL only', async () => {
    const { wrapper, router } = await mountAt()

    expect(lastCall()).toMatchObject({ show_empty: false })
    await wrapper.find('[data-test="filter-empty"] input').setValue(true)
    await flushPromises()

    expect(router.currentRoute.value.query).toMatchObject({ empty: '1' })
    expect(lastCall()).toMatchObject({ show_empty: true, offset: 0 })
  })

  it('a member never asks for the empty recordings', async () => {
    const { wrapper } = await mountAt({ empty: '1' }, { can_see_all: false })

    expect(wrapper.find('[data-test="filter-empty"]').exists()).toBe(false)
    expect(lastCall()).toMatchObject({ show_empty: false })
  })

  it('a member without a linked DCS player is told how to link it, and nothing is asked', async () => {
    const { wrapper } = await mountAt({}, { can_see_all: false, has_player: false })

    expect(wrapper.find('[data-test="unlinked"]').text()).toContain('/linkme')
    expect(getReplays).not.toHaveBeenCalled()
  })

  it('says the bot is down on a 503', async () => {
    const { wrapper } = await mountAt()
    vi.mocked(getReplays).mockRejectedValue({ response: { status: 503 } })
    await wrapper.find('[data-test="filter-mine"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="error"]').text()).toContain('ne répond pas')
  })
})

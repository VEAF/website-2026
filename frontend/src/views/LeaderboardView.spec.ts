// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import TableHead from '@/components/ui/TableHead.vue'
import { getLeaderboard } from '@/api/dcsStats'
import LeaderboardView from './LeaderboardView.vue'

vi.mock('@/api/dcsStats', () => ({ getLeaderboard: vi.fn() }))

it('drops the range on the ranked value when another criterion is ranked', async () => {
  const row = { rank: 1, name: 'a', nickname: 'Alpha', value: 40000, aircraft: 'F-16C_50', playtime: 40000, sorties: 1, kills: 1, pvp: 0, crashes: 0 }
  vi.mocked(getLeaderboard).mockImplementation(
    async ({ metric }) => ({ available: true, metric, rows: [row], has_next: false }) as never,
  )
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', component: LeaderboardView },
    { path: '/user/:nickname', name: 'user-profile', component: LeaderboardView },
  ] })
  await router.push('/')
  const wrapper = mount(LeaderboardView, { global: { plugins: [router], stubs: { AppBreadcrumb: true } } })
  await flushPromises()
  const { table } = wrapper.findComponent(TableHead).props()
  table.filters = { value: { from: 36000 }, pilot: { has: 'al' } }

  await router.push('/?metric=kd_ratio')
  await flushPromises()

  expect(wrapper.findComponent(TableHead).props('table').filters).toEqual({ pilot: { has: 'al' } })
  wrapper.unmount()
})

// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import CampaignListView from '@/views/CampaignListView.vue'

vi.mock('@/api/campaign', () => ({ getCampaigns: vi.fn().mockResolvedValue([]) }))
// Even a user who may send radio messages: the radio is reached from the servers page and the menu
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ canSendRadio: true, isAdmin: true }) }))

describe('CampaignListView', () => {
  it('no longer carries the radio button', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<div />' } }] })
    const wrapper = mount(CampaignListView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.find('[data-test="radio-link"]').exists()).toBe(false)
    expect(wrapper.find('a[href^="/radio"]').exists()).toBe(false)
  })
})

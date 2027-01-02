// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import NavMenu from '@/components/layout/NavMenu.vue'
import type { MenuItem } from '@/types/api'

vi.mock('@/stores/header', () => ({
  useHeaderStore: () => ({ connectedPlayers: 0, nextEventsCount: 0, discordVoiceCount: 0 }),
}))

const item = (id: number, type: number, label: string, items: MenuItem[] = []): MenuItem => ({
  id, label, type, type_as_string: null, icon: null, theme_classes: null, enabled: true, position: id,
  link: null, restriction: 0, url_slug: null, page_path: null, items,
})

function menu(items: MenuItem[]) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<div />' } }] })
  return mount(NavMenu, { props: { items }, global: { plugins: [router] } })
}

describe('NavMenu radio item (type 14)', () => {
  // The backend only sends this item to users who may send radio messages
  it('links to the radio page', () => {
    const link = menu([item(1, 14, 'Radio')]).find('a')

    expect(link.attributes('href')).toBe('/radio')
    expect(link.text()).toBe('Radio')
  })

  it('links to the radio page from a dropdown too', async () => {
    const wrapper = menu([item(1, 1, 'Serveurs', [item(2, 14, 'Radio')])])
    await wrapper.find('button').trigger('click')

    expect(wrapper.find('a[href="/radio"]').text()).toBe('Radio')
  })
})

describe('a list of the menu', () => {
  it('says whether it is open, and Escape closes it and gives the focus back to its button', async () => {
    const wrapper = menu([item(1, 1, 'Serveurs', [item(2, 14, 'Radio')])])
    document.body.append(wrapper.element)
    const button = wrapper.get('button')
    expect(button.attributes('aria-expanded')).toBe('false')

    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('true')

    await wrapper.get('a[href="/radio"]').trigger('keydown', { key: 'Escape' })
    expect(button.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button.element)
    wrapper.unmount()
  })
})

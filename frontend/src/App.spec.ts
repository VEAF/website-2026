// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import App from '@/App.vue'

// The frame's own data is not under test: stores and version check do nothing
const auth = reactive({ isAuthenticated: false, user: null as { id: number } | null, canSendRadio: false, fetchUser: vi.fn() })
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
const menu = { fetchMenu: vi.fn() }
vi.mock('@/stores/menu', () => ({ useMenuStore: () => menu }))
vi.mock('@/stores/header', () => ({ useHeaderStore: () => ({ startPolling: vi.fn(), stopPolling: vi.fn() }) }))
vi.mock('@/composables/useVersionCheck', () => ({
  useVersionCheck: () => ({ startVersionCheck: vi.fn(), stopVersionCheck: vi.fn() }),
}))

// Each mounted App watches the user: unmount it, or the next test counts its reloads too
enableAutoUnmount(afterEach)

const KEY = encodeURIComponent('foothold2_server@Bouclier de l_Oronte')

async function mountAt(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(path)
  const wrapper = mount(App, {
    global: {
      plugins: [router],
      stubs: {
        AppHeader: { name: 'AppHeader', template: '<header class="site-header" />' },
        AppFooter: { name: 'AppFooter', template: '<footer class="site-footer" />' },
        RouterView: { template: '<div class="page" />' },
        ConfirmModal: true,
        DiscordSupportModal: true,
        VersionNotification: true,
      },
    },
  })
  await flushPromises()
  return wrapper
}

describe('site frame', () => {
  it('wraps the campaign page in the header, the footer and the page container', async () => {
    const wrapper = await mountAt(`/campaign/${KEY}`)

    expect(wrapper.find('.site-header').exists()).toBe(true)
    expect(wrapper.find('.site-footer').exists()).toBe(true)
    expect(wrapper.find('main').classes()).toContain('page-container')
  })

  it('keeps the site header over the wide map, which takes all the rest of the window', async () => {
    const wrapper = await mountAt(`/campaign/${KEY}/fullscreen`)

    expect(wrapper.find('.site-header').exists()).toBe(true)
    expect(wrapper.find('.site-footer').exists()).toBe(false)
    expect(wrapper.find('main').classes()).not.toContain('page-container')
    expect(wrapper.find('main').classes()).toContain('min-h-0')
    expect(wrapper.find('main').element.parentElement!.classList).toContain('h-screen')
    expect(wrapper.find('.page').exists()).toBe(true)
  })
})

describe('menu reload', () => {
  beforeEach(() => {
    menu.fetchMenu.mockClear()
    Object.assign(auth, { user: null, canSendRadio: false })
  })

  it('reloads the menu on login, on logout and when the radio right changes', async () => {
    await mountAt('/campaign')
    expect(menu.fetchMenu).toHaveBeenCalledTimes(1)

    auth.user = { id: 7 } // login
    await flushPromises()
    expect(menu.fetchMenu).toHaveBeenCalledTimes(2)

    auth.canSendRadio = true // e.g. a ban lifted, seen by the next /users/me
    await flushPromises()
    expect(menu.fetchMenu).toHaveBeenCalledTimes(3)

    auth.user = null // logout
    auth.canSendRadio = false
    await flushPromises()
    expect(menu.fetchMenu).toHaveBeenCalledTimes(4)
  })
})

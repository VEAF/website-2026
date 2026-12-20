// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import ReplaysView from '@/views/ReplaysView.vue'
import { useAuthStore } from '@/stores/auth'
import type { UserMe } from '@/types/user'

const MEMBER = 2
const GUEST = 9

function signIn(status: number, roles: string[] = []) {
  useAuthStore().user = { status, roles } as unknown as UserMe
}

async function mountAt(query: Record<string, string> = {}) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/replays', name: 'replays', component: ReplaysView }],
  })
  await router.push({ name: 'replays', query })
  const wrapper = mount(ReplaysView, {
    global: {
      plugins: [router],
      stubs: {
        AppBreadcrumb: true,
        TacviewReplaysTab: { template: '<div data-testid="body-tacview" />' },
        SitacRecordingsTab: { template: '<div data-testid="body-sitac" />' },
        MissionReplaysTab: { props: ['tacview'], template: '<div data-testid="body-missions" :data-tacview="tacview" />' },
      },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

const tabNames = (wrapper: Awaited<ReturnType<typeof mountAt>>['wrapper']) =>
  wrapper.findAll('[role="tab"]').map((t) => t.attributes('data-testid'))

describe('ReplaysView', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
  })

  it('opens a member on Tacview, the three tabs shown and the tab written in the address', async () => {
    signIn(MEMBER)

    const { wrapper, router } = await mountAt()

    expect(tabNames(wrapper)).toEqual(['tab-tacview', 'tab-sitac', 'tab-missions'])
    expect(wrapper.find('[data-testid="body-tacview"]').exists()).toBe(true)
    expect(router.currentRoute.value.query).toEqual({ tab: 'tacview' })
  })

  it('shows the tab of the address, and remembers it for the next visit', async () => {
    signIn(MEMBER)

    const first = await mountAt({ tab: 'sitac' })
    expect(first.wrapper.find('[data-testid="body-sitac"]').exists()).toBe(true)
    expect(first.wrapper.find('[data-testid="tab-sitac"]').attributes('aria-selected')).toBe('true')

    // WHEN the page is opened again without a tab
    const again = await mountAt()

    // THEN it opens on the last tab chosen
    expect(again.wrapper.find('[data-testid="body-sitac"]').exists()).toBe(true)
    expect(again.router.currentRoute.value.query).toEqual({ tab: 'sitac' })
  })

  it('a click on a tab shows it, without the filters of the other tab', async () => {
    signIn(MEMBER)
    const { wrapper, router } = await mountAt({ tab: 'tacview', server: 'VEAF - Public 1' })

    await wrapper.find('[data-testid="tab-missions"]').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query).toEqual({ tab: 'missions' })
    expect(wrapper.find('[data-testid="body-missions"]').attributes('data-tacview')).toBe('true')
    expect(localStorage.getItem('veaf-replays-tab')).toBe('missions')
  })

  it('the menu link (no tab) on the page puts the tab shown back in the address', async () => {
    signIn(MEMBER)
    const { wrapper, router } = await mountAt({ tab: 'sitac' })

    await router.push({ name: 'replays' })
    await flushPromises()

    expect(wrapper.find('[data-testid="body-sitac"]').exists()).toBe(true)
    expect(router.currentRoute.value.query).toEqual({ tab: 'sitac' })
  })

  it('an unknown tab in the address falls back to Tacview', async () => {
    signIn(MEMBER)

    const { wrapper, router } = await mountAt({ tab: 'nope' })

    expect(wrapper.find('[data-testid="body-tacview"]').exists()).toBe(true)
    expect(router.currentRoute.value.query).toEqual({ tab: 'tacview' })
  })

  it('ROLE_SITAC_BUFFER alone sees the SITAC tab only, even when the address asks for Tacview', async () => {
    signIn(GUEST, ['ROLE_SITAC_BUFFER'])

    const { wrapper, router } = await mountAt({ tab: 'tacview' })

    expect(tabNames(wrapper)).toEqual(['tab-sitac'])
    expect(wrapper.find('[data-testid="body-sitac"]').exists()).toBe(true)
    expect(router.currentRoute.value.query).toEqual({ tab: 'sitac' })
  })

  it('the recordings admin who is not a member sees SITAC and « Par mission », without Tacview in it', async () => {
    signIn(GUEST, ['ROLE_SITAC_RECORDINGS_ADMIN'])

    const { wrapper } = await mountAt({ tab: 'missions' })

    expect(tabNames(wrapper)).toEqual(['tab-sitac', 'tab-missions'])
    expect(wrapper.find('[data-testid="body-missions"]').attributes('data-tacview')).toBe('false')
  })
})

describe('the Replays page right', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('opens to whoever may see one of its tabs', () => {
    const auth = useAuthStore()
    const cases: [number, string[], boolean][] = [
      [MEMBER, [], true],
      [GUEST, ['ROLE_REPLAYS_ALL'], true],
      [GUEST, ['ROLE_SITAC_BUFFER'], true],
      [GUEST, ['ROLE_SITAC_RECORDINGS_ADMIN'], true],
      [GUEST, ['ROLE_ADMIN'], true],
      [GUEST, [], false],
    ]
    for (const [status, roles, expected] of cases) {
      auth.user = { status, roles } as unknown as UserMe
      expect(auth.canOpenReplaysPage, roles.join() || String(status)).toBe(expected)
    }
  })
})

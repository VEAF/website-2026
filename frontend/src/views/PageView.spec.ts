// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'

vi.mock('@/api/pages', () => ({ getPage: vi.fn() }))
vi.mock('@/api/urls', () => ({ getUrlBySlug: vi.fn() }))

const KEY = 'veaf.page.width'

// The choice lives in a module-level ref, read from localStorage once: each test loads the modules afresh.
async function mountPage() {
  vi.resetModules()
  const { getPage } = await import('@/api/pages')
  vi.mocked(getPage).mockResolvedValue({
    id: 1, title: 'Règlement', path: 'reglement', blocks: [{ id: 1, type: 1, content: 'Texte' }],
  } as never)
  const { default: PageView } = await import('@/views/PageView.vue')
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:slug(.*)', name: 'page', component: PageView }],
  })
  await router.push('/reglement')
  const wrapper = mount(PageView, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}

describe('PageView width', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.clearAllMocks()
  })

  it('shows a page wide by default', async () => {
    // GIVEN no choice kept in the browser

    // WHEN
    const wrapper = await mountPage()

    // THEN
    const card = wrapper.get('[data-testid="page-card"]')
    expect(card.classes()).toContain('max-w-[1800px]')
    expect(card.classes()).not.toContain('max-w-4xl')
    const toggle = wrapper.get('[data-testid="page-width-toggle"]')
    expect(toggle.attributes('title')).toBe('Réduire la largeur de la page')
    expect(toggle.find('i').classes()).toContain('fa-compress')
  })

  it('switches to the former width and back, and keeps the choice', async () => {
    // GIVEN
    const wrapper = await mountPage()
    const toggle = wrapper.get('[data-testid="page-width-toggle"]')

    // WHEN
    await toggle.trigger('click')

    // THEN
    const card = wrapper.get('[data-testid="page-card"]')
    expect(card.classes()).toContain('max-w-4xl')
    expect(card.classes()).not.toContain('max-w-[1800px]')
    expect(toggle.attributes('title')).toBe('Élargir la page')
    expect(toggle.find('i').classes()).toContain('fa-expand')
    expect(localStorage.getItem(KEY)).toBe('narrow')

    // WHEN
    await toggle.trigger('click')

    // THEN
    expect(card.classes()).toContain('max-w-[1800px]')
    expect(localStorage.getItem(KEY)).toBe('wide')
  })

  it('opens a page at the width chosen before', async () => {
    // GIVEN
    localStorage.setItem(KEY, 'narrow')

    // WHEN
    const wrapper = await mountPage()

    // THEN
    expect(wrapper.get('[data-testid="page-card"]').classes()).toContain('max-w-4xl')
  })
})

describe('PageView redirection', () => {
  const target = 'https://example.org/guide'

  // The page of an address that redirects; `answer` gives the redirection, when the test wants it.
  async function mountRedirection() {
    vi.resetModules()
    const { getPage } = await import('@/api/pages')
    vi.mocked(getPage).mockRejectedValue(new Error('404'))
    const { getUrlBySlug } = await import('@/api/urls')
    let answer!: (delay: number) => void
    vi.mocked(getUrlBySlug).mockReturnValue(new Promise((resolve) => {
      answer = (delay) => resolve({ id: 1, slug: 'rejoindre', target, delay } as never)
    }))
    const { default: PageView } = await import('@/views/PageView.vue')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:slug(.*)', name: 'page', component: PageView }],
    })
    await router.push('/rejoindre')
    const wrapper = mount(PageView, { global: { plugins: [router] } })
    await flushPromises()
    return { wrapper, answer }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('takes the place of the page in the history', async () => {
    // GIVEN
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    const { answer } = await mountRedirection()

    // WHEN
    answer(0)
    await flushPromises()

    // THEN
    expect(replace).toHaveBeenCalledExactlyOnceWith(target)
  })

  it.each([0, 3])('does not send away a visitor who left before the answer (delay %i)', async (delay) => {
    // GIVEN
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {})
    const { wrapper, answer } = await mountRedirection()

    // WHEN
    wrapper.unmount()
    answer(delay)
    await flushPromises()
    vi.advanceTimersByTime(10_000)

    // THEN
    expect(replace).not.toHaveBeenCalled()
  })
})

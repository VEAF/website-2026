// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'

vi.mock('vue-router', () => ({ useRoute: () => ({ meta: { breadcrumb: [{ label: 'Serveurs' }] } }) }))

const breadcrumb = (props: Record<string, unknown> = {}) =>
  mount(AppBreadcrumb, { props, global: { stubs: { RouterLink: true } } }).findAll('h1').map((h) => h.text())

it('gives the page its title for a screen reader, unless the page has its own', () => {
  expect(breadcrumb()).toEqual(['Serveurs'])
  expect(breadcrumb({ pageTitle: 'Public 1' })).toEqual(['Public 1'])
  expect(breadcrumb({ ownTitle: true })).toEqual([])
})

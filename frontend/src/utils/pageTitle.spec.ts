// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { routeTitle, setPageTitle } from '@/utils/pageTitle'

describe('the title of the browser tab', () => {
  it('starts with the page, and falls back on the site', () => {
    setPageTitle('Serveurs')
    expect(document.title).toBe('Serveurs - VEAF')
    setPageTitle('')
    expect(document.title).toBe('VEAF - Virtual European Air Force')
  })

  it.each([
    [{ title: 'Connexion', breadcrumb: [{ label: 'Autre' }] }, 'Connexion'],
    [{ breadcrumb: [{ label: 'Administration' }, { label: 'Pages' }] }, 'Pages'],
    [{ breadcrumb: [{ label: 'Pages' }, { label: '' }] }, ''],
    [{}, undefined],
  ])('comes from the route', (meta, title) => {
    expect(routeTitle({ meta })).toBe(title)
  })
})

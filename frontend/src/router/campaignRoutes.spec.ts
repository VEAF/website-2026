import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'

const KEY = 'foothold2_server@Bouclier de l_Oronte'

function router() {
  return createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
}

describe('wide campaign map route', () => {
  it('is the campaign page path with /fullscreen, the key kept whole', () => {
    const resolved = router().resolve({ name: 'campaign-fullscreen', params: { campaignKey: KEY } })

    expect(resolved.href).toBe('/campaign/foothold2_server@Bouclier%20de%20l_Oronte/fullscreen')
    expect(resolved.params.campaignKey).toBe(KEY)
  })

  it('is wide under the site header (not bare), the normal page at page width', () => {
    const r = router()
    const wide = r.resolve(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)
    expect(wide.meta.wide).toBe(true)
    expect(wide.meta.bare).toBeUndefined()
    const page = r.resolve(`/campaign/${encodeURIComponent(KEY)}`)
    expect(page.meta.wide).toBeUndefined()
    expect(page.meta.bare).toBeUndefined()
  })

  it('renders the same view as the page, with the key and the wide flag, and nothing about a view level', () => {
    const r = router()
    const view = (name: string) => r.resolve({ name, params: { campaignKey: KEY } }).matched[0].components?.default
    // (the same lazy import, so the router keeps the view and its data when switching size)
    expect(String(view('campaign-fullscreen'))).toBe(String(view('campaign')))

    const resolved = router().resolve({ name: 'campaign-fullscreen', params: { campaignKey: KEY } })
    const record = resolved.matched[0]
    const props = (record.props.default as (r: typeof resolved) => Record<string, unknown>)(resolved)

    expect(props).toEqual({ campaignKey: KEY, wide: true })
  })
})

describe('campaign save history route', () => {
  it('is the campaign page path with /history, behind a login, the key kept whole', () => {
    const resolved = router().resolve({ name: 'campaign-history', params: { campaignKey: KEY } })

    expect(resolved.href).toBe('/campaign/foothold2_server@Bouclier%20de%20l_Oronte/history')
    expect(resolved.params.campaignKey).toBe(KEY)
    expect(resolved.meta.requiresAuth).toBe(true)
  })
})

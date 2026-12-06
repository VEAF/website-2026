import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'

const KEY = 'foothold2_server@Bouclier de l_Oronte'

function router() {
  return createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
}

describe('full-screen campaign map route', () => {
  it('is the campaign page path with /fullscreen, the key kept whole', () => {
    const resolved = router().resolve({ name: 'campaign-fullscreen', params: { campaignKey: KEY } })

    expect(resolved.href).toBe('/campaign/foothold2_server@Bouclier%20de%20l_Oronte/fullscreen')
    expect(resolved.params.campaignKey).toBe(KEY)
  })

  it('renders without the site frame, the normal page with it', () => {
    const r = router()
    expect(r.resolve(`/campaign/${encodeURIComponent(KEY)}/fullscreen`).meta.bare).toBe(true)
    expect(r.resolve(`/campaign/${encodeURIComponent(KEY)}`).meta.bare).toBeUndefined()
  })

  it('gives the map view the same key and the full-screen flag, and nothing about a view level', () => {
    const resolved = router().resolve({ name: 'campaign-fullscreen', params: { campaignKey: KEY } })
    const record = resolved.matched[0]
    const props = (record.props.default as (r: typeof resolved) => Record<string, unknown>)(resolved)

    expect(props).toEqual({ campaignKey: KEY, fullscreen: true })
  })
})

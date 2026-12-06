// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import CampaignMap from '@/components/campaign/CampaignMap.vue'

const SITAC = { zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }] }
const HREF = '/campaign/foothold2_server@Bouclier%20de%20l_Oronte/fullscreen'

describe('CampaignMap full-screen button', () => {
  it('opens the full-screen map in a new tab', () => {
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC, fullscreenHref: HREF }, attachTo: document.body })

    const link = wrapper.find('a[data-testid="map-fullscreen"]')
    expect(link.exists()).toBe(true)
    expect(link.attributes('href')).toBe(HREF)
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toContain('noopener')
    wrapper.unmount()
  })

  it('has no button when it already fills the window', () => {
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC, fullscreen: true }, attachTo: document.body })

    expect(wrapper.find('a[data-testid="map-fullscreen"]').exists()).toBe(false)
    expect(wrapper.find('.campaign-map').classes()).toContain('campaign-map-fullscreen')
    wrapper.unmount()
  })
})

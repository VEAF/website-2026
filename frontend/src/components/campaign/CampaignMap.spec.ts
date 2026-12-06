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

describe('CampaignMap base maps', () => {
  const baseLabels = (sitac: object) => {
    const wrapper = mount(CampaignMap, { props: { sitac }, attachTo: document.body })
    const labels = wrapper.findAll('.leaflet-control-layers-base label').map((l) => l.text())
    wrapper.unmount()
    return labels
  }

  it('offers the Olympus tiles of the campaign theatre next to the generic ones', () => {
    expect(baseLabels({ ...SITAC, theatre: 'Syria' })).toEqual(['Satellite', 'Plan', 'Relief', 'Olympus'])
  })

  it('offers no Olympus tiles for a theatre without known ones, or without a theatre', () => {
    expect(baseLabels({ ...SITAC, theatre: 'Sinai' })).toEqual(['Satellite', 'Plan', 'Relief'])
    expect(baseLabels(SITAC)).toEqual(['Satellite', 'Plan', 'Relief'])
  })
})

describe('CampaignMap game master switches', () => {
  const GM_LABELS = [
    'MJ : unités ennemies non détectées',
    'MJ : réseau de ravitaillement ennemi',
    'MJ : ressources de l\'ennemi',
  ]
  const overlays = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())
  const mountView = (view?: string, extras: string[] = []) =>
    mount(CampaignMap, { props: { sitac: SITAC, view, extras } as never, attachTo: document.body })

  it('offers the three extras, off, in the layer control of the game master view only', () => {
    const wrapper = mountView('full')

    expect(overlays(wrapper)).toEqual(expect.arrayContaining(GM_LABELS))
    for (const label of GM_LABELS) {
      const input = wrapper.findAll('.leaflet-control-layers-overlays label').find((l) => l.text() === label)!.find('input')
      expect((input.element as HTMLInputElement).checked).toBe(false)
    }
    wrapper.unmount()
  })

  it('offers none of them to an advanced pilot, a visitor, or when the level is unknown', () => {
    for (const view of ['advanced', 'public', undefined]) {
      const wrapper = mountView(view)
      for (const label of GM_LABELS) expect(overlays(wrapper)).not.toContain(label)
      wrapper.unmount()
    }
  })

  it('shows an extra as on when the page says so', () => {
    const wrapper = mountView('full', ['enemySupply'])

    const row = wrapper.findAll('.leaflet-control-layers-overlays label').find((l) => l.text() === GM_LABELS[1])!
    expect((row.find('input').element as HTMLInputElement).checked).toBe(true)
    wrapper.unmount()
  })

  it('tells the page which extras are on when one is switched, then off', async () => {
    const wrapper = mountView('full')
    const input = () =>
      wrapper.findAll('.leaflet-control-layers-overlays label').find((l) => l.text() === GM_LABELS[0])!.find('input')

    await input().trigger('click')
    expect(wrapper.emitted('update:extras')!.at(-1)).toEqual([['enemyUnits']])
    await wrapper.setProps({ extras: ['enemyUnits'] } as never) // the page keeps the choice and hands it back
    await input().trigger('click')
    expect(wrapper.emitted('update:extras')!.at(-1)).toEqual([[]])
    wrapper.unmount()
  })
})

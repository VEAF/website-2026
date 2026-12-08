// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import type { CampaignSitac } from '@/types/campaign'
import { PREFS_KEY, readPrefs } from '@/utils/campaignPrefs'

// Node's own (empty) `localStorage` global shadows the DOM one here: a plain in-memory one instead
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

const SITAC = { zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }] }
describe('CampaignMap size', () => {
  it('fills its parent in the workspace, with no button of its own (the workspace bar switches the size)', () => {
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC, fullscreen: true }, attachTo: document.body })

    expect(wrapper.find('a[data-testid="map-fullscreen"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="campaign-map-wrapper"]').classes()).toContain('campaign-map-fullscreen')
    wrapper.unmount()
  })
})

// Regression (2026-12-08, production): a reactive `class` on the Leaflet container wiped `leaflet-container` at the
// first zoom or tool change, and Tailwind's `img { max-width: 100% }` then drew every tile 0px wide
describe('CampaignMap keeps the Leaflet classes on its container', () => {
  it('keeps leaflet-container when the label level and the tool change', async () => {
    // GIVEN a mounted map, whose container Leaflet has classed
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC }, attachTo: document.body })
    const container = () => wrapper.find('.campaign-map')
    const outer = wrapper.find('[data-testid="campaign-map-wrapper"]')
    expect(container().classes()).toContain('leaflet-container')
    const before = container().attributes('data-label-level')

    // WHEN the zoom changes the label level, then a tool is picked
    ;(wrapper.vm as unknown as { focus: (p: [number, number], z: number) => void }).focus([36.5, 36.9], 12)
    await wrapper.vm.$nextTick()
    await wrapper.setProps({ tool: 'ruler' })

    // THEN the level and the tool show on the wrapper, and Leaflet's classes are still on the container
    expect(container().attributes('data-label-level')).toBe('detail')
    expect(container().attributes('data-label-level')).not.toBe(before)
    expect(outer.classes()).toContain('campaign-labels-detail')
    expect(outer.classes()).toContain('campaign-map-tool')
    expect(container().classes()).toContain('leaflet-container')
    expect(container().classes()).toContain('campaign-map')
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

  it('asks the password managers to ignore the boxes of its layer control, which Leaflet builds again at each draw', () => {
    // GIVEN a map with a layer of units (an overlay box next to the base maps)
    const wrapper = mount(CampaignMap, {
      props: { sitac: { ...SITAC, units: [{ side: 'blue', kind: 'convoy', type: 'M-939', group: 'G', lat: 36.1, lon: 36.2 }] } },
      attachTo: document.body,
    })
    // WHEN its layer control is read THEN each box carries the ignore attributes
    const inputs = wrapper.findAll('.leaflet-control-layers input')
    expect(inputs.length).toBeGreaterThan(3)
    for (const input of inputs) {
      expect(input.attributes('data-1p-ignore')).toBe('')
      expect(input.attributes('autocomplete')).toBe('off')
    }
    wrapper.unmount()
  })

  it('offers no Olympus tiles for a theatre without known ones, or without a theatre', () => {
    expect(baseLabels({ ...SITAC, theatre: 'Sinai' })).toEqual(['Satellite', 'Plan', 'Relief'])
    expect(baseLabels(SITAC)).toEqual(['Satellite', 'Plan', 'Relief'])
  })
})

describe('CampaignMap remembers the base map and the layers', () => {
  const WITH_UNITS = {
    zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }],
    front: [[[36.4, 36.7], [36.4, 37.1]]],
    units: [{ side: 'blue', kind: 'convoy', type: 'M-939', group: 'G', lat: 36.1, lon: 36.2 }],
  }
  const mountMap = (sitac: object = WITH_UNITS) => mount(CampaignMap, { props: { sitac }, attachTo: document.body })
  const row = (w: ReturnType<typeof mount>, group: string, label: string) =>
    w.findAll(`.leaflet-control-layers-${group} label`).find((l) => l.text() === label)!.find('input')
  const checkedBase = (w: ReturnType<typeof mount>) =>
    w
      .findAll('.leaflet-control-layers-base label')
      .filter((l) => (l.find('input').element as HTMLInputElement).checked)
      .map((l) => l.text())

  beforeEach(() => store.clear())

  it('opens on Satellite with every layer on when nothing is remembered', () => {
    const wrapper = mountMap()
    expect(checkedBase(wrapper)).toEqual(['Satellite'])
    expect((row(wrapper, 'overlays', 'Unités').element as HTMLInputElement).checked).toBe(true)
    wrapper.unmount()
  })

  it('restores the remembered base map and hidden layers', () => {
    store.set(PREFS_KEY, JSON.stringify({ base: 'streets', hidden: ['units'] }))
    const wrapper = mountMap()

    expect(checkedBase(wrapper)).toEqual(['Plan'])
    expect((row(wrapper, 'overlays', 'Unités').element as HTMLInputElement).checked).toBe(false)
    expect((row(wrapper, 'overlays', 'Zones').element as HTMLInputElement).checked).toBe(true)
    wrapper.unmount()
  })

  it('remembers a base map change, a layer switched off and the same layer switched back on', async () => {
    const wrapper = mountMap()

    await row(wrapper, 'base', 'Relief').trigger('click')
    expect(readPrefs().base).toBe('topo')

    await row(wrapper, 'overlays', 'Unités').trigger('click')
    expect(readPrefs().hidden).toEqual(['units'])
    await row(wrapper, 'overlays', 'Unités').trigger('click')
    expect(readPrefs().hidden).toEqual([])
    wrapper.unmount()
  })

  it('keeps the boxes of its layer control across a redraw that changes no layer, in the order of the layers', async () => {
    // GIVEN a map whose data carries zones and units, then only zones
    const overlays = (w: ReturnType<typeof mount>) => w.findAll('.leaflet-control-layers-overlays label')
    const wrapper = mountMap({ zones: WITH_UNITS.zones })
    const order = mountMap()
    const expected = overlays(order).map((l) => l.text())
    order.unmount()

    // WHEN the units come (a layer appears) THEN it takes its place in the order, not the last one
    await wrapper.setProps({ sitac: { ...WITH_UNITS } as unknown as CampaignSitac })
    expect(overlays(wrapper).map((l) => l.text())).toEqual(expected)

    // WHEN the same data comes again (the 30 s refresh, every second in real time) THEN Leaflet builds no new box
    const before = overlays(wrapper).map((l) => l.find('input').element)
    await wrapper.setProps({ sitac: { ...WITH_UNITS } as unknown as CampaignSitac })
    expect(overlays(wrapper).map((l) => l.find('input').element)).toEqual(before)
    expect(overlays(wrapper).every((l, i) => l.find('input').element === before[i])).toBe(true)
    wrapper.unmount()
  })

  it('does not take the closing of the map for the user switching every layer off', () => {
    const wrapper = mountMap()
    wrapper.unmount()
    expect(readPrefs().hidden ?? []).toEqual([])
  })

  it('survives a reload: what one map wrote the next one reads', async () => {
    const first = mountMap()
    await row(first, 'base', 'Plan').trigger('click')
    await row(first, 'overlays', 'Ligne de front').trigger('click')
    first.unmount()

    const second = mountMap()
    expect(checkedBase(second)).toEqual(['Plan'])
    expect((row(second, 'overlays', 'Ligne de front').element as HTMLInputElement).checked).toBe(false)
    second.unmount()
  })

  it('falls back on Satellite for a base map that does not exist here (Olympus without a known theatre, a removed one)', () => {
    for (const base of ['olympus', 'gone']) {
      store.set(PREFS_KEY, JSON.stringify({ base }))
      const wrapper = mountMap()
      expect(checkedBase(wrapper)).toEqual(['Satellite'])
      wrapper.unmount()
    }
  })

  it('keeps the remembered Olympus map where the theatre has one', () => {
    store.set(PREFS_KEY, JSON.stringify({ base: 'olympus' }))
    const wrapper = mountMap({ ...WITH_UNITS, theatre: 'Syria' })
    expect(checkedBase(wrapper)).toEqual(['Olympus'])
    wrapper.unmount()
  })

  it('ignores unreadable preferences and unknown layer names without an error', () => {
    store.set(PREFS_KEY, '{not json')
    let wrapper = mountMap()
    expect(checkedBase(wrapper)).toEqual(['Satellite'])
    wrapper.unmount()

    store.set(PREFS_KEY, JSON.stringify({ hidden: ['nope', 7], base: 5 }))
    wrapper = mountMap()
    expect(checkedBase(wrapper)).toEqual(['Satellite'])
    expect((row(wrapper, 'overlays', 'Unités').element as HTMLInputElement).checked).toBe(true)
    wrapper.unmount()
  })
})

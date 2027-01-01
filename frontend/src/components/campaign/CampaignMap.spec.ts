// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import L from 'leaflet'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import type { CampaignSitac } from '@/types/campaign'
import { olympusBasemap } from '@/utils/campaign'
import { LOSS_WINDOWS, PREFS_KEY, readPrefs, writePrefs } from '@/utils/campaignPrefs'
import { TilePreloader } from '@/utils/tilePreload'
import { clearAirfieldCache } from '@/utils/airfields'
import { clearAirspaceCache } from '@/utils/airspaces'
import { SIDE_COLORS } from '@/utils/campaign'
import { clearUnitNameCache } from '@/utils/unitNames'
import { AIRSPACES } from '@/utils/fixtures/airspaces'
import { BATUMI } from '@/utils/fixtures/airfields'
import { setCampaignLocale } from '@/composables/useCampaignMessages'
import { useCampaignControl } from '@/composables/useCampaignControl'
import type { MapNote } from '@/types/campaignControl'

// Node's own (empty) `localStorage` global shadows the DOM one here: a plain in-memory one instead
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})
// GET /api, the server's Esri key: none unless a test gives one
const siteInfo = vi.hoisted(() => ({
  known: null as { esri_api_key?: string | null } | null,
  answer: Promise.resolve({}) as Promise<{ esri_api_key?: string | null }>,
}))
vi.mock('@/api/siteInfo', () => ({
  knownSiteInfo: () => siteInfo.known,
  getSiteInfo: () => siteInfo.answer,
}))

// no airfield file unless a test gives one: the map asks for its theatre's (VMCT FEAT-SITAC-AIRFIELD-DIAGRAMS)
vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))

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

describe('CampaignMap Satellite base map (Esri)', () => {
  afterEach(() => {
    siteInfo.known = null
    siteInfo.answer = Promise.resolve({})
  })
  const imageryOf = (tileLayer: { mock: { calls: unknown[][]; results: { value: unknown }[] } }) => {
    const i = tileLayer.mock.calls.findIndex(([url]) => String(url).includes('World_Imagery'))
    return tileLayer.mock.results[i].value as L.TileLayer
  }

  it('reads its tiles with the server key, and says Powered by Esri with the data providers', () => {
    // GIVEN the key already known (the header asked GET /api at page load)
    siteInfo.known = { esri_api_key: 'test-key' }
    const tileLayer = vi.spyOn(L, 'tileLayer')

    // WHEN
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC }, attachTo: document.body })

    // THEN
    const imagery = imageryOf(tileLayer)
    expect((imagery as unknown as { _url: string })._url).toBe(
      'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=test-key',
    )
    expect(imagery.getAttribution!()).toMatch(/^Powered by <a href="https:\/\/www\.esri\.com"/)
    tileLayer.mockRestore()
    wrapper.unmount()
  })

  it('takes the key when GET /api answers after the map opened', async () => {
    // GIVEN no answer yet
    let answer: (info: { esri_api_key: string }) => void = () => {}
    siteInfo.answer = new Promise((resolve) => (answer = resolve))
    const tileLayer = vi.spyOn(L, 'tileLayer')
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC }, attachTo: document.body })
    const imagery = imageryOf(tileLayer)
    expect((imagery as unknown as { _url: string })._url).toContain('server.arcgisonline.com')

    // WHEN the key comes
    answer({ esri_api_key: 'late-key' })
    await flushPromises()

    // THEN the layer reads its tiles with it
    expect((imagery as unknown as { _url: string })._url).toContain('ibasemaps-api.arcgis.com')
    expect((imagery as unknown as { _url: string })._url).toContain('token=late-key')
    tileLayer.mockRestore()
    wrapper.unmount()
  })

  it('keeps the keyless tiles when the server has no key', async () => {
    // GIVEN / WHEN
    siteInfo.answer = Promise.resolve({ esri_api_key: null })
    const tileLayer = vi.spyOn(L, 'tileLayer')
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC }, attachTo: document.body })
    await flushPromises()

    // THEN
    expect((imageryOf(tileLayer) as unknown as { _url: string })._url).toBe(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    )
    tileLayer.mockRestore()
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

  it('keeps the Olympus layer to the tiles its set has', () => {
    // GIVEN / WHEN a map of Syria
    const tileLayer = vi.spyOn(L, 'tileLayer')
    const wrapper = mount(CampaignMap, { props: { sitac: { ...SITAC, theatre: 'Syria' } }, attachTo: document.body })
    // THEN only that layer is bounded: the others cover the world
    const bounded = tileLayer.mock.calls.filter(([, options]) => options?.bounds)
    expect(bounded).toHaveLength(1)
    expect(bounded[0][0]).toContain('/tiles/olympus/alt-syria/')
    expect(bounded[0][1]).toMatchObject({ bounds: olympusBasemap('Syria')!.bounds, minNativeZoom: 1, maxNativeZoom: 16 })
    tileLayer.mockRestore()
    wrapper.unmount()
  })

  // the first and last column and row each set has at zoom 9, from the index of maps.dcsolympus.com (2026-12-15);
  // one more column for two sets, whose zoom 13 goes a little further (west of WWII Marianas, east of Normandy)
  it.each([
    ['Caucasus', [302, 321], [181, 193]],
    ['Syria', [298, 315], [197, 208]],
    ['PersianGulf', [323, 347], [206, 223]],
    ['MarianaIslands', [451, 472], [223, 240]],
    ['MarianaIslandsWWII', [450, 472], [223, 240]],
    ['Nevada', [86, 97], [194, 204]],
    ['Normandy', [250, 261], [168, 177]],
    ['GermanyCW', [263, 280], [159, 178]],
  ])('asks for every tile of the %s set and for nothing further', (theatre, columns, rows) => {
    // GIVEN the bounds of the set, and Leaflet's test of a tile against them
    const bounds = L.latLngBounds(olympusBasemap(theatre)!.bounds)
    const asked = (x: number, y: number) => {
      const corner = (cx: number, cy: number) => L.CRS.EPSG3857.pointToLatLng(L.point(cx * 256, cy * 256), 9)
      return bounds.overlaps(L.latLngBounds(corner(x, y), corner(x + 1, y + 1)))
    }
    // WHEN every tile of zoom 9 goes through it
    const tiles = Array.from({ length: 512 * 512 }, (_, i) => [i % 512, Math.floor(i / 512)]).filter(([x, y]) => asked(x, y))
    // THEN what is left is exactly the extent of the set
    expect([Math.min(...tiles.map(([x]) => x)), Math.max(...tiles.map(([x]) => x))]).toEqual(columns)
    expect([Math.min(...tiles.map(([, y]) => y)), Math.max(...tiles.map(([, y]) => y))]).toEqual(rows)
  })

  it.each([
    ['imagery', null],
    ['streets', null],
    ['topo', '/tiles/otm/{z}/{x}/{y}.png'],
    ['olympus', '/tiles/olympus/alt-syria/{z}/{x}/{y}.png'],
  ])('preloads only where the provider allows it: %s', (base, url) => {
    // GIVEN the base map remembered, whose terms are quoted in CampaignMap.vue
    store.set(PREFS_KEY, JSON.stringify({ base }))
    const setLayer = vi.spyOn(TilePreloader.prototype, 'setLayer')
    // WHEN the map opens
    const wrapper = mount(CampaignMap, { props: { sitac: { ...SITAC, theatre: 'Syria' } }, attachTo: document.body })
    // THEN
    expect(setLayer).toHaveBeenCalledTimes(1)
    expect(setLayer.mock.calls[0][1]?.url ?? null).toBe(url)
    setLayer.mockRestore()
    wrapper.unmount()
    store.clear()
  })

  it('preloads for the base map switched to, and stops for one that forbids it', async () => {
    // GIVEN a map opened on the satellite
    const setLayer = vi.spyOn(TilePreloader.prototype, 'setLayer')
    const wrapper = mount(CampaignMap, { props: { sitac: { ...SITAC, theatre: 'Syria' } }, attachTo: document.body })
    const choose = (label: string) =>
      wrapper.findAll('.leaflet-control-layers-base label').find((l) => l.text() === label)!.find('input').trigger('click')
    // WHEN switching to Olympus, then to the plan THEN
    await choose('Olympus')
    expect(setLayer.mock.lastCall?.[1]?.url).toBe('/tiles/olympus/alt-syria/{z}/{x}/{y}.png')
    await choose('Plan')
    expect(setLayer).toHaveBeenCalledTimes(3)
    expect(setLayer.mock.lastCall?.[1]).toBeNull()
    setLayer.mockRestore()
    wrapper.unmount()
    store.clear()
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

  it("sets a controller's own layers, apart from those of the other profiles", async () => {
    // GIVEN a reader who switched the units off under another profile
    store.set(PREFS_KEY, JSON.stringify({ hidden: ['units'] }))
    const wrapper = mountMap({
      ...WITH_UNITS,
      territory: [{ side: 'blue', polygon: [[36, 36], [36, 37], [37, 37]] }],
    })
    const on = (label: string) => (row(wrapper, 'overlays', label).element as HTMLInputElement).checked
    expect([on('Unités'), on('Territoire')]).toEqual([false, true])

    // WHEN he takes the controller's profile THEN its first layers show, and nothing is taken for his choice
    await wrapper.setProps({ controllerLayers: true } as never)
    expect([on('Unités'), on('Territoire'), on('Zones')]).toEqual([true, false, true])
    expect(readPrefs().hidden).toEqual(['units'])

    // WHEN he changes a layer there THEN it stays there
    await row(wrapper, 'overlays', 'Territoire').trigger('click')
    await row(wrapper, 'overlays', 'Zones').trigger('click')
    expect(readPrefs().hidden).toEqual(['units'])
    await wrapper.setProps({ controllerLayers: false } as never)
    expect([on('Unités'), on('Territoire'), on('Zones')]).toEqual([false, true, true])
    await wrapper.setProps({ controllerLayers: true } as never)
    expect([on('Unités'), on('Territoire'), on('Zones')]).toEqual([true, true, false])
    wrapper.unmount()
  })

  it('writes no layer of one profile into the other when the data changes with the profile', async () => {
    // GIVEN the controller's map, where the radar draws the players itself
    const territory = [{ side: 'blue', polygon: [[36, 36], [36, 37], [37, 37]] }]
    const wrapper = mount(CampaignMap, {
      props: { sitac: { ...WITH_UNITS, territory }, controllerLayers: true } as never,
      attachTo: document.body,
    })
    expect(store.get(PREFS_KEY)).toBeUndefined()

    // WHEN another profile brings a layer at the same time
    const players = [{ playerName: 'Zip', coalition: 'blue', latitude: 36.2, longitude: 36.3 }]
    await wrapper.setProps({ sitac: { ...WITH_UNITS, territory, players }, controllerLayers: false } as never)

    // THEN its layers are its own, and nothing was written
    expect((row(wrapper, 'overlays', 'Territoire').element as HTMLInputElement).checked).toBe(true)
    expect((row(wrapper, 'overlays', 'Joueurs').element as HTMLInputElement).checked).toBe(true)
    expect(store.get(PREFS_KEY)).toBeUndefined()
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

describe('CampaignMap radio button', () => {
  const RADIO_SITAC = {
    zones: [
      { name: 'Minakh', kind: 'airfield', lat: 36.5, lon: 36.9 },
      { name: 'Depot 1', kind: 'depot', lat: 36.6, lon: 36.8 },
    ],
    players: [{ playerName: 'Zip', coalition: 'blue', unitType: 'F-16C_50', latitude: 36.4, longitude: 37 }],
    support: [{ name: 'AWACS Magic', kind: 'awacs', side: 'blue', frequency: 282.2, latitude: 36.3, longitude: 37.1 }],
  } as unknown as CampaignSitac

  function clickIcon(wrapper: ReturnType<typeof mount>, text: string) {
    const icon = wrapper.findAll('.leaflet-marker-icon').find((m) => m.text().includes(text))
    if (!icon) throw new Error(`no icon ${text}`)
    icon.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }

  it('offers the radio in the panel of an airfield, an aircraft and a support aircraft, while the radio is ready', async () => {
    // GIVEN a map whose radio listens to the campaign server
    const wrapper = mount(CampaignMap, { props: { sitac: RADIO_SITAC, radioReady: true }, attachTo: document.body })

    // WHEN the airfield, the player, then the AWACS are clicked
    for (const name of ['Minakh', 'Zip', 'AWACS Magic']) {
      clickIcon(wrapper, name)
      await wrapper.vm.$nextTick()
      await wrapper.find('[data-testid="panel-radio"]').trigger('click')
    }

    // THEN each panel's button hands its object to the workspace
    expect(wrapper.emitted('radioTarget')).toEqual([
      [{ kind: 'airfield', name: 'Minakh' }],
      [{ kind: 'aircraft', player: 'Zip', unitName: null, side: 'blue' }],
      [{ kind: 'support', name: 'AWACS Magic', frequency: 282.2 }],
    ])
    wrapper.unmount()
  })

  it('no radio button without the radio, nor for a depot', async () => {
    // GIVEN
    const wrapper = mount(CampaignMap, { props: { sitac: RADIO_SITAC }, attachTo: document.body })

    // WHEN
    clickIcon(wrapper, 'Minakh')
    await wrapper.vm.$nextTick()

    // THEN the panel opens as before, without the button
    expect(wrapper.find('[data-testid="coordinate-panel"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="panel-radio"]').exists()).toBe(false)

    await wrapper.setProps({ radioReady: true })
    clickIcon(wrapper, 'Depot 1')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="coordinate-panel"]').text()).toContain('Depot 1')
    expect(wrapper.find('[data-testid="panel-radio"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('CampaignMap sleeping zones (FEAT-CAMPAIGN-SITAC-PARITY 05)', () => {
  const ZONES = {
    zones: [
      { name: 'Minakh', lat: 36.5, lon: 36.9, owner: 'blue', awake: false },
      { name: 'Afrin', lat: 36.6, lon: 36.8, owner: 'blue', awake: true, wake_reason: 'player' },
    ],
  }

  it('shows a sleeping zone without a click: a moon on its icon, a dashed border, a legend', async () => {
    const wrapper = mount(CampaignMap, { props: { sitac: ZONES }, attachTo: document.body })
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('[data-asleep="true"]')).toHaveLength(1)
    const dashed = wrapper.findAll('path').filter((p) => p.attributes('stroke-dasharray') === '6, 6')
    expect(dashed).toHaveLength(1)
    // the explanation lives in the layer control, not in a floating banner over the map
    const legend = wrapper.find('.leaflet-control-layers [data-testid="legend-asleep"]')
    expect(legend.exists()).toBe(true)
    expect(legend.text()).toContain('Zone endormie')
    expect(legend.find('.fa-moon').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="legend-asleep"]')).toHaveLength(1)
    expect(wrapper.find('.leaflet-control-layers').element.contains(wrapper.find('.campaign-map').element)).toBe(false)
    wrapper.unmount()
  })

  it('follows the data: the legend appears when a zone falls asleep and goes when none does', async () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: { zones: [{ name: 'Afrin', lat: 36.6, lon: 36.8, awake: true }] } },
      attachTo: document.body,
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="legend-asleep"]').exists()).toBe(false)

    await wrapper.setProps({ sitac: ZONES })
    expect(wrapper.find('.leaflet-control-layers [data-testid="legend-asleep"]').exists()).toBe(true)

    await wrapper.setProps({ sitac: { zones: [{ name: 'Afrin', lat: 36.6, lon: 36.8, awake: true }] } })
    expect(wrapper.find('[data-testid="legend-asleep"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('has no legend when every zone is awake', async () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: { zones: [{ name: 'Afrin', lat: 36.6, lon: 36.8, awake: true }] } },
      attachTo: document.body,
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="legend-asleep"]').exists()).toBe(false)
    expect(wrapper.find('[data-asleep="true"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('says on hover why a zone is awake when the block carries the reason (the game master), asleep otherwise', async () => {
    const wrapper = mount(CampaignMap, { props: { sitac: ZONES }, attachTo: document.body })
    const icons = wrapper.findAll('.leaflet-marker-icon.campaign-icon')
    const hover = async (name: string) => {
      const marker = icons.find((i) => i.text().includes(name))!
      marker.element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      await wrapper.vm.$nextTick()
      return document.querySelector('.leaflet-tooltip')?.textContent ?? ''
    }

    expect(await hover('Afrin')).toBe('Afrin · éveillée : un joueur ennemi approche')
    marker_out(icons, 'Afrin')
    expect(await hover('Minakh')).toBe('Minakh · Zone endormie')
    wrapper.unmount()
  })
})

function marker_out(icons: ReturnType<ReturnType<typeof mount>['findAll']>, name: string) {
  icons.find((i) => i.text().includes(name))!.element.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
}

describe('CampaignMap zone label (FEAT-CAMPAIGN-SITAC-ZONE-WAYPOINT 01)', () => {
  const labels = async (zones: NonNullable<CampaignSitac['zones']>) => {
    const wrapper = mount(CampaignMap, { props: { sitac: { zones } }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    const texts = wrapper.findAll('.leaflet-marker-icon.campaign-icon .campaign-label').map((l) => l.text())
    wrapper.unmount()
    return texts
  }

  it('puts the waypoint number before the name when the zone has one', async () => {
    expect(await labels([{ name: 'Minakh', waypoint: 2, lat: 36.5, lon: 36.9 }])).toEqual(['WP2 - Minakh'])
  })

  it('keeps the name alone when the zone has no waypoint', async () => {
    expect(await labels([{ name: 'Afrin', lat: 36.6, lon: 36.8 }])).toEqual(['Afrin'])
  })
})

describe('CampaignMap pilot who talks on the radio (#270)', () => {
  const PLAYERS = {
    zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }],
    players: [
      { playerName: 'Zip', coalition: 'blue', unitType: 'A-10C_2', latitude: 36.5, longitude: 36.9 },
      { playerName: 'Rico', coalition: 'blue', unitType: 'F-16C', latitude: 36.6, longitude: 36.8 },
    ],
  }
  const pilotIcon = (wrapper: ReturnType<typeof mount>, name: string) =>
    wrapper.findAll('.leaflet-marker-icon.campaign-icon').find((i) => i.find('.campaign-label').text().startsWith(`${name} ·`))!

  it('highlights the pilot while he talks, in red on the guard, and back to normal when he stops', async () => {
    const wrapper = mount(CampaignMap, { props: { sitac: PLAYERS, speakers: [] }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    expect(pilotIcon(wrapper, 'Zip').classes()).not.toContain('campaign-speaking')

    // WHEN a radio hears Zip (the name's case and edge spaces differ)
    await wrapper.setProps({ speakers: [{ name: ' zip ', guard: false }] })

    // THEN only Zip is highlighted, in green
    expect(pilotIcon(wrapper, 'Zip').classes()).toContain('campaign-speaking')
    expect(pilotIcon(wrapper, 'Zip').classes()).not.toContain('campaign-speaking-guard')
    expect(pilotIcon(wrapper, 'Rico').classes()).not.toContain('campaign-speaking')

    // WHEN he is heard on the guard
    await wrapper.setProps({ speakers: [{ name: 'Zip', guard: true }] })
    expect(pilotIcon(wrapper, 'Zip').classes()).toContain('campaign-speaking-guard')

    // WHEN the radio stops showing a speaker (the live radio clears it after SPEAKING_MS)
    await wrapper.setProps({ speakers: [] })
    expect(pilotIcon(wrapper, 'Zip').classes()).not.toContain('campaign-speaking')
    expect(pilotIcon(wrapper, 'Zip').classes()).not.toContain('campaign-speaking-guard')
    wrapper.unmount()
  })

  it('lights the pilot in the colour of the radio that hears him, two rings for two radios, red on the guard', async () => {
    const wrapper = mount(CampaignMap, { props: { sitac: PLAYERS, speakers: [{ name: 'Zip', guard: false, colour: 'purple' }] }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    const halo = () => [0, 1].map((n) => (pilotIcon(wrapper, 'Zip').element as HTMLElement).style.getPropertyValue(n ? '--speaking-2' : '--speaking'))
    expect(halo()).toEqual(['168, 85, 247', '168, 85, 247'])

    // WHEN a second radio hears him too
    await wrapper.setProps({ speakers: [{ name: 'Zip', guard: false, colour: 'purple' }, { name: 'Zip', guard: false, colour: 'orange' }] })
    expect(halo()).toEqual(['168, 85, 247', '249, 115, 22'])

    // WHEN the second one is on the guard
    await wrapper.setProps({ speakers: [{ name: 'Zip', guard: false, colour: 'purple' }, { name: 'Zip', guard: true, colour: 'orange' }] })
    expect(halo()).toEqual(['220, 38, 38', '220, 38, 38'])
    wrapper.unmount()
  })

  it('keeps the highlight when the data refreshes, and ignores a speaker who is not on the map', async () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: PLAYERS, speakers: [{ name: 'Zip', guard: false }, { name: 'Controller', guard: false }] },
      attachTo: document.body,
    })
    await wrapper.vm.$nextTick()
    expect(pilotIcon(wrapper, 'Zip').classes()).toContain('campaign-speaking')

    await wrapper.setProps({ sitac: { ...PLAYERS } })

    expect(pilotIcon(wrapper, 'Zip').classes()).toContain('campaign-speaking')
    expect(wrapper.findAll('.campaign-speaking')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('CampaignMap airfield weather (FEAT-CAMPAIGN-SITAC-WEATHER)', () => {
  const WEATHER = {
    qnh_hpa: 1016,
    qnh_inhg: 30,
    qfe_hpa: 1003,
    qfe_inhg: 29.62,
    temperature_c: 15,
    wind_from_true: 90,
    wind_from_mag: 85,
    wind_kt: 15,
    wind_mps: 8,
    calm: false,
  }
  const popup = async (sitac: CampaignSitac, unit: 'nm' | 'km' = 'nm') => {
    const wrapper = mount(CampaignMap, { props: { sitac, unit }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    wrapper.find('.leaflet-marker-icon.campaign-icon').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    const text = wrapper.element.querySelector('.leaflet-popup-content')?.innerHTML ?? ''
    return { wrapper, text }
  }

  it("shows an airfield's wind, QNH, QFE and temperature in its popup", async () => {
    const { wrapper, text } = await popup({
      zones: [{ name: 'Minakh', kind: 'airfield', lat: 36.5, lon: 36.9, weather: WEATHER }],
    })
    expect(text).toContain('Vent 085°M / 15 kt (8 m/s)')
    expect(text).toContain('QNH 1016 hPa / 30.00 inHg')
    expect(text).toContain('QFE 1003 hPa / 29.62 inHg')
    expect(text).toContain('Température 15 °C')
    wrapper.unmount()
  })

  it('shows no weather for a zone that carries none', async () => {
    const { wrapper, text } = await popup({ zones: [{ name: 'Afrin', kind: 'outpost', lat: 36.6, lon: 36.8 }] })
    expect(text).toContain('Afrin')
    expect(text).not.toContain('QNH')
    wrapper.unmount()
  })

  it('follows the distance setting for the wind speed, also once the map is drawn', async () => {
    const { wrapper } = await popup({
      zones: [{ name: 'Minakh', kind: 'airfield', lat: 36.5, lon: 36.9, weather: WEATHER }],
    })
    await wrapper.setProps({ unit: 'km' })
    wrapper.find('.leaflet-marker-icon.campaign-icon').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.element.querySelector('.leaflet-popup-content')?.innerHTML ?? '').toContain(
      'Vent 085°M / 8 m/s (15 kt)',
    )
    wrapper.unmount()
  })
})

// Regression (2026-12-12): `draw()` recreated every marker on each data arrival, and an open popup went with its marker
describe('CampaignMap keeps an open popup across a redraw', () => {
  const zone = (name: string, extra: object = {}) => ({ name, kind: 'outpost', lat: 36.5, lon: 36.9, ...extra })
  const content = (wrapper: ReturnType<typeof mount>) =>
    wrapper.element.querySelector('.leaflet-popup-content')?.innerHTML ?? ''
  const open = async (sitac: CampaignSitac) => {
    const wrapper = mount(CampaignMap, { props: { sitac }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    wrapper.find('.leaflet-marker-icon.campaign-icon').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    return wrapper
  }

  it('reopens the popup of the same zone, with its new content', async () => {
    // GIVEN a zone whose popup is open
    const wrapper = await open({ zones: [zone('Minakh', { garrison: { alive: 3, total: 5 } })] })
    expect(content(wrapper)).toContain('3')

    // WHEN new data arrives
    await wrapper.setProps({ sitac: { zones: [zone('Minakh', { garrison: { alive: 1, total: 5 } })] } })

    // THEN the popup is still open and shows the new data
    expect(wrapper.element.querySelectorAll('.leaflet-popup').length).toBe(1)
    expect(content(wrapper)).toContain('Minakh')
    expect(content(wrapper)).toContain('1')
    expect(content(wrapper)).not.toContain('3 /')
    wrapper.unmount()
  })

  // Regression (2026-12-12, David): closing and reopening the popup replayed Leaflet's opening animation at every refresh
  it('keeps the very same popup, never closed and reopened, while its zone stays', async () => {
    const wrapper = await open({ zones: [zone('Minakh', { garrison: { alive: 3, total: 5 } })] })
    const before = wrapper.element.querySelector('.leaflet-popup')
    const closed = vi.fn()
    // a close would remove the popup's element from the map: watch it go
    const observer = new MutationObserver((records) => {
      if (records.some((r) => [...r.removedNodes].includes(before as Node))) closed()
    })
    observer.observe(before!.parentElement!, { childList: true })

    await wrapper.setProps({ sitac: { zones: [zone('Minakh', { garrison: { alive: 1, total: 5 } })] } })
    await wrapper.setProps({ sitac: { zones: [zone('Minakh', { garrison: { alive: 2, total: 5 } })] } })
    await Promise.resolve()

    expect(wrapper.element.querySelector('.leaflet-popup')).toBe(before)
    expect(closed).not.toHaveBeenCalled()
    expect(content(wrapper)).toContain('2')
    observer.disconnect()
    wrapper.unmount()
  })

  it('still closes the popup when the user then clicks its close button after a redraw', async () => {
    const wrapper = await open({ zones: [zone('Minakh')] })
    await wrapper.setProps({ sitac: { zones: [zone('Minakh', { owner: 'blue' })] } })
    wrapper.find('.leaflet-popup-close-button').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    await wrapper.setProps({ sitac: { zones: [zone('Minakh', { owner: 'red' })] } })
    expect(wrapper.element.querySelectorAll('.leaflet-popup').length).toBe(0)
    wrapper.unmount()
  })

  it('does not pan the map at a redraw', async () => {
    const wrapper = await open({ zones: [zone('Minakh')] })
    const pan = vi.spyOn(L.Map.prototype, 'panBy')
    await wrapper.setProps({ sitac: { zones: [zone('Minakh', { owner: 'blue' })] } })
    expect(pan).not.toHaveBeenCalled()
    pan.mockRestore()
    wrapper.unmount()
  })

  it('stays closed when the zone is gone', async () => {
    const wrapper = await open({ zones: [zone('Minakh')] })

    await wrapper.setProps({ sitac: { zones: [zone('Afrin')] } })

    expect(wrapper.element.querySelectorAll('.leaflet-popup').length).toBe(0)
    wrapper.unmount()
  })

  it('does not reopen a popup the user closed', async () => {
    const wrapper = await open({ zones: [zone('Minakh')] })
    wrapper.find('.leaflet-popup-close-button').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.element.querySelectorAll('.leaflet-popup').length).toBe(0)

    await wrapper.setProps({ sitac: { zones: [zone('Minakh', { owner: 'blue' })] } })

    expect(wrapper.element.querySelectorAll('.leaflet-popup').length).toBe(0)
    wrapper.unmount()
  })
})

describe('CampaignMap enemy aircraft', () => {
  const plane = (group: string, detected: boolean, heading = 270) => ({
    side: 'red', kind: 'aircraft', type: 'MiG-29A', role: 'fighter', group, lat: 36.4, lon: 37.1,
    mgrs: '37S BV 12345 67890', altitude: 7000, heading, speed: 250, detected,
  })

  it('draws each aircraft pointed along its heading, with its own layer in the control', async () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: { zones: SITAC.zones, units: [plane('CAP 1', true, 90), plane('CAP 2', false, 0)] } },
      attachTo: document.body,
    })
    const labels = wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())
    expect(labels).toContain('Avions ennemis')
    const icons = wrapper.findAll('i.fa-plane')
    expect(icons.map((i) => i.attributes('data-heading'))).toEqual(['90', '0'])
    expect(icons[0].attributes('style')).toContain('rotate(0deg)') // east: the plane's own direction
    expect(icons[1].attributes('style')).toContain('rotate(-90deg)')
    wrapper.unmount()
  })

  it('says « Non détecté » on hover for an aircraft no radar sees, and gives type, altitude, speed and heading', () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: { zones: SITAC.zones, units: [plane('CAP 2', false)] } },
      attachTo: document.body,
    })
    const marker = wrapper.find('i.fa-plane').element.closest('.leaflet-marker-icon') as HTMLElement
    marker.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    const tip = document.querySelector('.leaflet-tooltip')?.textContent ?? ''
    // its type alone: its group's name is in the game master's card
    expect(tip).toContain('MiG-29A')
    expect(tip).not.toContain('CAP 2')
    expect(tip).toContain('23 000 ft'.replace(' ', '')) // 7000 m, to 100 ft
    expect(tip).toContain('486 kt')
    expect(tip).toContain('cap 270°')
    expect(tip).toContain('Non détecté')
    wrapper.unmount()
  })
})

describe('CampaignMap losses', () => {
  const wreck = (group: string, extra: object = {}) => ({
    side: 'red', kind: 'garrison', type: 'T-72B', role: 'heavy_armor', group, lat: 36.4, lon: 37.1,
    mgrs: '37S BV 12345 67890', zone: 'Minakh', ...extra,
  })

  it('draws each loss grey and half transparent on its own « Pertes » layer, under the living units', () => {
    const wrapper = mount(CampaignMap, {
      props: {
        sitac: {
          zones: SITAC.zones,
          units: [{ side: 'red', kind: 'garrison', type: 'T-72B', role: 'heavy_armor', group: 'alive', lat: 36.4, lon: 37.1 }],
          losses: [wreck('G1', { at: 4800, by: 'Zip' })],
          updated: 5400,
        } as unknown as CampaignSitac,
      },
      attachTo: document.body,
    })
    const labels = wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())
    expect(labels).toContain('Pertes')
    const lost = wrapper.findAll('[data-loss="true"]')
    expect(lost).toHaveLength(1)
    expect(lost[0].attributes('style')).toContain('opacity: 0.5')
    expect(lost[0].attributes('style')).toContain('#6b7280')
    // the wrecks' pane sits under the markers' pane: a living unit is always drawn above a wreck
    const pane = lost[0].element.closest('.leaflet-pane') as HTMLElement
    expect(pane.classList).toContain('leaflet-campaignLosses-pane')
    expect(Number(pane.style.zIndex)).toBeLessThan(600)
    wrapper.unmount()
  })

  it('says on hover the type and « Détruit », and in the panel when and by whom', async () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: { zones: SITAC.zones, losses: [wreck('G1', { at: 4680, by: 'Zip' }), wreck('G2', { by: 'ai' })], updated: 5400 } as unknown as CampaignSitac },
      attachTo: document.body,
    })
    const markers = wrapper.findAll('[data-loss="true"]').map((m) => m.element.closest('.leaflet-marker-icon') as HTMLElement)
    markers[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    const tip = document.querySelector('.leaflet-tooltip')?.textContent ?? ''
    expect(tip).toContain('T-72B')
    expect(tip).toContain('Détruit')
    markers[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    const panel = wrapper.text()
    expect(panel).toContain('il y a 12 min')
    expect(panel).toContain('par Zip')
    expect(panel).toContain('37S BV 12345 67890')
    markers[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('par IA')
    wrapper.unmount()
  })

  describe('the losses timeline', () => {
    beforeEach(() => store.clear())
    const now = () => Math.floor(Date.now() / 1000)
    const timeline = () => ({
      zones: SITAC.zones,
      // ten minutes, three hours and two days old, and one of unknown age (an older save)
      losses: [wreck('recent', { time: now() - 600 }), wreck('evening', { time: now() - 3 * 3600 }), wreck('old', { time: now() - 2 * 86400 }), wreck('unknown')],
      updated: 5400,
    }) as unknown as CampaignSitac
    const drawn = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('[data-loss="true"]').length

    it('shows every loss by default, « toujours » meaning all the save still carries', async () => {
      const wrapper = mount(CampaignMap, { props: { sitac: timeline() }, attachTo: document.body })
      await wrapper.vm.$nextTick()
      expect(drawn(wrapper)).toBe(4)
      const box = wrapper.find('[data-testid="losses-timeline"]')
      expect(box.text()).toContain('Pertes et impacts depuis')
      expect(box.text()).toContain('toujours')
      expect(box.attributes('title')).toContain('que la sauvegarde garde encore')
      wrapper.unmount()
    })

    it('keeps only the losses younger than the chosen time, and remembers the choice', async () => {
      const wrapper = mount(CampaignMap, { props: { sitac: timeline() }, attachTo: document.body })
      await wrapper.vm.$nextTick()
      const slider = wrapper.find('[data-testid="losses-timeline"] input[type="range"]')
      await slider.setValue('1') // 15 min
      expect(drawn(wrapper)).toBe(1)
      expect(wrapper.find('[data-testid="losses-timeline-value"]').text()).toBe('15 min')
      expect(readPrefs().lossesSince).toBe(15)
      await slider.setValue('5') // 6 h
      expect(drawn(wrapper)).toBe(2)
      await slider.setValue('0')
      expect(drawn(wrapper)).toBe(0)
      expect(wrapper.find('[data-testid="losses-timeline-value"]').text()).toBe('aucune')
      wrapper.unmount()
      // a new page starts where the slider was left
      store.set(PREFS_KEY, JSON.stringify({ lossesSince: 1440 }))
      const again = mount(CampaignMap, { props: { sitac: timeline() }, attachTo: document.body })
      await again.vm.$nextTick()
      expect(drawn(again)).toBe(2)
      expect(again.find('[data-testid="losses-timeline-value"]').text()).toBe('24 h')
      again.unmount()
    })

    it('on a map frozen on a save copy, ages each loss from the copy and shows them all, with no slider', async () => {
      store.set(PREFS_KEY, JSON.stringify({ lossesSince: 15 })) // the live map's choice must not hide the copy's losses
      const copyAt = Date.now() - 2 * 86400 * 1000 // a copy of two days ago
      const wrapper = mount(CampaignMap, {
        props: {
          sitac: {
            zones: SITAC.zones,
            losses: [wreck('real time', { time: Math.floor(copyAt / 1000) - 600 }), wreck('mission time', { at: 4800 })],
            updated: 5400,
          } as unknown as CampaignSitac,
          frozenAt: copyAt,
        },
        attachTo: document.body,
      })
      await wrapper.vm.$nextTick()
      expect(drawn(wrapper)).toBe(2)
      expect(wrapper.find('[data-testid="losses-timeline"]').exists()).toBe(false)
      const markers = wrapper.findAll('[data-loss="true"]').map((m) => m.element.closest('.leaflet-marker-icon') as HTMLElement)
      for (const marker of markers) {
        marker.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        await wrapper.vm.$nextTick()
        expect(wrapper.text()).toContain('il y a 10 min') // both from the copy, not from now
      }
      wrapper.unmount()
    })

    // an impact follows the slider as a loss does: « aucune », a window, « toujours », an unknown age, a frozen copy
    const hit = (extra: object = {}) => ({ lat: 36.43, lon: 37.05, type: 'AGM_88', category: 'missile', side: 'blue', count: 1, ...extra })
    const strikes = (extra: object = {}) =>
      ({ zones: SITAC.zones, updated: 5400, impacts: [hit({ time: now() - 600 }), hit({ time: now() - 3 * 3600 }), hit()], ...extra }) as unknown as CampaignSitac
    const impacts = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('[data-impact]').length

    it('keeps the impacts of the chosen time too, with a slider though no loss is there', async () => {
      const wrapper = mount(CampaignMap, { props: { sitac: strikes() }, attachTo: document.body })
      await wrapper.vm.$nextTick()
      const box = wrapper.find('[data-testid="losses-timeline"]')
      expect(box.text()).toContain('Pertes et impacts depuis')
      expect(box.attributes('title')).toContain('tous les impacts')
      expect(impacts(wrapper)).toBe(3)
      const slider = box.find('input[type="range"]')
      await slider.setValue('1') // 15 min
      expect(impacts(wrapper)).toBe(1)
      await slider.setValue('5') // 6 h
      expect(impacts(wrapper)).toBe(2)
      await slider.setValue('0')
      expect(impacts(wrapper)).toBe(0)
      // the slider stays, to bring them back
      await wrapper.find('[data-testid="losses-timeline"] input').setValue(String(LOSS_WINDOWS.length - 1))
      expect(impacts(wrapper)).toBe(3)
      wrapper.unmount()
    })

    it('keeps the slider with the « Pertes » layer switched off and the impacts on', async () => {
      store.set(PREFS_KEY, JSON.stringify({ hidden: ['losses'] }))
      const wrapper = mount(CampaignMap, { props: { sitac: strikes({ losses: [wreck('a', { time: now() - 600 })] }) }, attachTo: document.body })
      await wrapper.vm.$nextTick()
      expect(drawn(wrapper)).toBe(0)
      await wrapper.find('[data-testid="losses-timeline"] input').setValue('1')
      expect(impacts(wrapper)).toBe(1)
      wrapper.unmount()
    })

    it('shows every impact of a save copy, with no slider', async () => {
      store.set(PREFS_KEY, JSON.stringify({ lossesSince: 15 }))
      const wrapper = mount(CampaignMap, { props: { sitac: strikes(), frozenAt: Date.now() }, attachTo: document.body })
      await wrapper.vm.$nextTick()
      expect(impacts(wrapper)).toBe(3)
      expect(wrapper.find('[data-testid="losses-timeline"]').exists()).toBe(false)
      wrapper.unmount()
    })

    it('takes a loss and an impact off as they grow too old, without a new save', async () => {
      vi.useFakeTimers()
      store.set(PREFS_KEY, JSON.stringify({ lossesSince: 15 }))
      // fourteen minutes old: by the real time, and by the mission's time at a save just written
      const sitac = strikes({
        losses: [wreck('a', { time: now() - 840 }), wreck('b', { at: 5400 - 840 })],
        impacts: [hit({ time: now() - 840 }), hit({ time: now() - 60 })],
      })
      const wrapper = mount(CampaignMap, { props: { sitac, savedAt: Date.now() }, attachTo: document.body })
      await vi.advanceTimersByTimeAsync(55_000)
      expect([drawn(wrapper), impacts(wrapper)]).toEqual([2, 2])
      await vi.advanceTimersByTimeAsync(10_000)
      expect([drawn(wrapper), impacts(wrapper)]).toEqual([0, 1])
      wrapper.unmount()
      vi.useRealTimers()
    })

    it('has no slider when the view carries no loss', async () => {
      const wrapper = mount(CampaignMap, { props: { sitac: SITAC }, attachTo: document.body })
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[data-testid="losses-timeline"]').exists()).toBe(false)
      wrapper.unmount()
    })
  })

  it('ages a loss from now when it knows when the save was written', async () => {
    const wrapper = mount(CampaignMap, {
      props: {
        sitac: { zones: SITAC.zones, losses: [wreck('G1', { at: 4680 })], updated: 5400 } as unknown as CampaignSitac,
        savedAt: Date.now() - 10 * 60 * 1000, // the save is 10 min old: the loss, 12 min before it, is 22 min old
      },
      attachTo: document.body,
    })
    const marker = wrapper.find('[data-loss="true"]').element.closest('.leaflet-marker-icon') as HTMLElement
    marker.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('il y a 22 min')
    wrapper.unmount()
  })

  it('has no « Pertes » layer when the view carries none', () => {
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC }, attachTo: document.body })
    const labels = wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())
    expect(labels).not.toContain('Pertes')
    wrapper.unmount()
  })
})

// FEAT-CAMPAIGN-REX-FEEDBACK-2026-12-12 08: the zone popup tells the time left on the campaign's timers
describe('CampaignMap counts the campaign timers down in the zone popup', () => {
  const SAVED_AT = 1_700_000_000_000
  const block = {
    updated: 4000,
    zones: [
      {
        name: 'Senaki', kind: 'depot', lat: 42.2, lon: 42.0, capture: { side: 'red', seconds: 20 }, capture_ends: 4100,
        rebuilt_at: 4000 + 23 * 60, rebuild_kind: 'depot', assaults: [{ side: 'blue', from: 'Kutaisi', at: 4360 }],
      },
    ],
  } as unknown as CampaignSitac
  const content = (wrapper: ReturnType<typeof mount>) =>
    wrapper.element.querySelector('.leaflet-popup-content')?.innerHTML ?? ''
  const open = async (clock: object) => {
    const wrapper = mount(CampaignMap, { props: { sitac: block, clock }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    wrapper.find('.leaflet-marker-icon.campaign-icon').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    return wrapper
  }

  it('tells every timer from the mission time of the save, aged while the mission runs, and counts down', async () => {
    vi.useFakeTimers({ now: SAVED_AT, toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      // GIVEN a save 30 s old when read, the mission running
      const wrapper = await open({ ageSeconds: 30, fetchedAt: SAVED_AT, running: true })

      // THEN the popup tells the time left at the mission time now (4030)
      expect(content(wrapper)).toContain('Prise dans 1 min 10 s')
      expect(content(wrapper)).toContain('Dépôt reconstruit dans 22 min 30 s')
      expect(content(wrapper)).toContain("Colonne d'assaut du camp bleu au départ de Kutaisi dans 5 min 30 s")

      // WHEN 10 s pass with the popup open THEN it counts down
      vi.advanceTimersByTime(10_000)
      expect(content(wrapper)).toContain('Prise dans 1 min')
      expect(content(wrapper)).not.toContain('Prise dans 1 min 10 s')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  // the countdown rewrites the open popup every second: Leaflet would pan the map back to it each time
  it('does not pan the map when the countdown rewrites the popup', async () => {
    vi.useFakeTimers({ now: SAVED_AT, toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      const wrapper = await open({ ageSeconds: 0, fetchedAt: SAVED_AT, running: true })
      const autoPanAtWrite: unknown[] = []
      const setContent = L.Popup.prototype.setContent
      const spy = vi.spyOn(L.Popup.prototype, 'setContent').mockImplementation(function (this: L.Popup, html) {
        autoPanAtWrite.push(this.options.autoPan)
        return setContent.call(this, html)
      })
      vi.advanceTimersByTime(3_000)
      expect(autoPanAtWrite.length).toBeGreaterThan(0)
      expect(autoPanAtWrite.every((v) => v === false)).toBe(true)
      spy.mockRestore()
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the time left of the save while the mission does not run', async () => {
    const wrapper = await open({ ageSeconds: 600, fetchedAt: Date.now(), running: false })
    expect(content(wrapper)).toContain('Prise dans 1 min 40 s')
    wrapper.unmount()
  })
})

describe('CampaignMap priority base (VMCT FEAT-CAMPAIGN-AIR-ECONOMY)', () => {
  const zones = [
    { name: 'Hama', lat: 35.1, lon: 36.7, owner: 'red', kind: 'airfield' },
    { name: 'Aleppo', lat: 36.2, lon: 37.1, owner: 'red', kind: 'airfield' },
  ]

  it('marks the base a side concentrates on, and says so in its popup', async () => {
    const sitac = { zones, sides: { red: { resources: 250, air: 40, priority_base: 'Hama' } } }
    const wrapper = mount(CampaignMap, { props: { sitac }, attachTo: document.body })
    await wrapper.vm.$nextTick()

    const badges = wrapper.findAll('[data-priority-base="true"]')
    expect(badges).toHaveLength(1)
    expect(badges[0].element.closest('.campaign-icon')!.textContent).toContain('Hama')
    wrapper.unmount()
  })

  it('marks nothing when no side concentrates (or the view does not say)', async () => {
    const wrapper = mount(CampaignMap, { props: { sitac: { zones, sides: { red: { air: 400 } } } }, attachTo: document.body })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-priority-base="true"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('CampaignMap terrain elevation (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION)', () => {
  const HEIGHT_SITAC = {
    zones: [{ name: 'Minakh', kind: 'airfield', lat: 36.5, lon: 36.9, elevation: 384 }],
    units: [{ side: 'red', kind: 'garrison', type: 'T-72B', role: 'heavy_armor', group: 'G1', lat: 36.4, lon: 37.1, elevation: 412 }],
  } as unknown as CampaignSitac

  function mountMap(sitac: CampaignSitac = HEIGHT_SITAC) {
    return mount(CampaignMap, { props: { sitac }, attachTo: document.body })
  }
  async function clickIconOf(wrapper: ReturnType<typeof mount>, find: (el: HTMLElement) => boolean) {
    const icon = wrapper.findAll('.leaflet-marker-icon').map((m) => m.element as HTMLElement).find(find)
    if (!icon) throw new Error('no such icon')
    icon.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
  }
  const height = (wrapper: ReturnType<typeof mount>) => wrapper.find('[data-testid="panel-height"]').text()

  it('shows the terrain elevation in the panel of an airfield and of a ground unit, in feet and metres', async () => {
    const wrapper = mountMap()
    await clickIconOf(wrapper, (el) => el.textContent?.includes('Minakh') ?? false)
    expect(height(wrapper)).toContain('Élévation du terrain')
    expect(height(wrapper)).toContain('1260 ft (384 m)')
    // the unit's icon is a bare glyph: found by the tooltip it opens
    await clickIconOf(wrapper, (el) => {
      el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      return [...document.querySelectorAll('.leaflet-tooltip')].some((tip) => tip.textContent?.includes('T-72B'))
    })
    expect(height(wrapper)).toContain('1352 ft (412 m)')
    expect(height(wrapper)).toContain('Élévation du terrain')
    wrapper.unmount()
  })

  it('shows no height for what carries none (a save written before the elevation)', async () => {
    const wrapper = mountMap({ zones: [{ name: 'Minakh', kind: 'airfield', lat: 36.5, lon: 36.9 }] } as unknown as CampaignSitac)
    await clickIconOf(wrapper, (el) => el.textContent?.includes('Minakh') ?? false)
    expect(wrapper.find('[data-testid="panel-height"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it("shows DCS's answer for an empty point: pending first, then its MGRS, elevation and lat/lon", async () => {
    const wrapper = mountMap()
    let answer: (value: unknown) => void = () => {}
    const pending = (wrapper.vm as unknown as { showPoint: (lat: number, lon: number, a: Promise<unknown>) => Promise<void> }).showPoint(
      36.2,
      37.1,
      new Promise((resolve) => (answer = resolve)),
    )
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Point de la carte')
    expect(height(wrapper)).toContain('demandée à DCS…')

    answer({ elevation: 384, mgrs: '37S BV 12345 67890', latitude: 36.2, longitude: 37.1, theatre: 'Syria' })
    await pending
    await wrapper.vm.$nextTick()
    expect(height(wrapper)).toContain('1260 ft (384 m)')
    expect(wrapper.text()).toContain('37S BV 12345 67890')
    expect(wrapper.find('[data-testid="panel-site-coords"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it("keeps the site's coordinates and says « altitude indisponible » when DCS does not answer", async () => {
    const wrapper = mountMap()
    await (wrapper.vm as unknown as { showPoint: (lat: number, lon: number, a: Promise<unknown>) => Promise<void> }).showPoint(
      36.2,
      37.1,
      Promise.reject(new Error('409')),
    )
    await wrapper.vm.$nextTick()
    expect(height(wrapper)).toContain('altitude indisponible')
    expect(wrapper.find('[data-testid="panel-site-coords"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('drops a stale answer when an object was clicked meanwhile', async () => {
    const wrapper = mountMap()
    let answer: (value: unknown) => void = () => {}
    const pending = (wrapper.vm as unknown as { showPoint: (lat: number, lon: number, a: Promise<unknown>) => Promise<void> }).showPoint(
      36.2,
      37.1,
      new Promise((resolve) => (answer = resolve)),
    )
    await clickIconOf(wrapper, (el) => el.textContent?.includes('Minakh') ?? false)
    answer({ elevation: 1, mgrs: '37S BV 1 1', latitude: 36.2, longitude: 37.1 })
    await pending
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Minakh')
    expect(height(wrapper)).toContain('1260 ft (384 m)')
    wrapper.unmount()
  })
})

// VMCT FEAT-SITAC-AIRFIELD-DIAGRAMS: the theatre's airfield file, drawn in a layer of its own, off by default
describe('CampaignMap airfield diagrams', () => {
  const FILE = { theatre: 'Caucasus', airfields: [BATUMI] }
  const BATUMI_ZONE = { theatre: 'Caucasus', zones: [{ name: 'Batumi', kind: 'airfield', lat: 41.61, lon: 41.6 }] }
  const row = (w: ReturnType<typeof mount>, label: string) =>
    w.findAll('.leaflet-control-layers-overlays label').find((l) => l.text() === label)?.find('input')
  const mountWith = async (sitac: object, file: object | null = FILE) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(file ? { ok: true, json: () => Promise.resolve(file) } : { ok: false }),
    )
    const wrapper = mount(CampaignMap, { props: { sitac }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }

  beforeEach(() => {
    store.clear()
    clearAirfieldCache()
  })

  it('offers an « Aérodromes » layer, switched off, for a theatre with a file', async () => {
    const wrapper = await mountWith(BATUMI_ZONE)
    const box = row(wrapper, 'Aérodromes')
    expect(box).toBeDefined()
    expect((box!.element as HTMLInputElement).checked).toBe(false)
    expect(fetch).toHaveBeenCalledWith('/airfields/airfields-Caucasus.json')
    wrapper.unmount()
  })

  it('offers no such layer when the site has no file for the theatre', async () => {
    const wrapper = await mountWith(BATUMI_ZONE, null)
    expect(row(wrapper, 'Aérodromes')).toBeUndefined()
    wrapper.unmount()
  })

  it('remembers the layer switched on, and opens with it on', async () => {
    const first = await mountWith(BATUMI_ZONE)
    await row(first, 'Aérodromes')!.trigger('click')
    expect(readPrefs().airfields).toBe(true)
    first.unmount()

    const second = await mountWith(BATUMI_ZONE)
    expect((row(second, 'Aérodromes')!.element as HTMLInputElement).checked).toBe(true)
    second.unmount()
  })

  it("adds the airfield's runways, frequencies, TACAN and ILS to the popup of the zone standing on it", async () => {
    const wrapper = await mountWith(BATUMI_ZONE)
    wrapper.find('.leaflet-marker-icon.campaign-icon').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    const text = wrapper.element.querySelector('.leaflet-popup-content')?.innerHTML ?? ''
    expect(text).toContain('Piste 13/31 : 7874 ft (2400 m) × 60 m')
    expect(text).toContain('TACAN : 16X')
    expect(text).toContain('ILS 13 : 110.30 MHz, ILU, axe 131° vrai')
    wrapper.unmount()
  })

  it("gives back the airfield's own label when the zones layer is hidden", async () => {
    // happy-dom lays nothing out: give the map a size, or its view is a single point
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    writePrefs({ airfields: true })
    const wrapper = await mountWith(BATUMI_ZONE)
    ;(wrapper.vm as unknown as { focus: (pos: [number, number], minZoom: number) => void }).focus([BATUMI.lat, BATUMI.lon], 12)
    const labels = () => wrapper.element.querySelectorAll('.campaign-airfield-label').length
    expect(labels()).toBe(0)
    await row(wrapper, 'Zones')!.trigger('click')
    expect(labels()).toBe(1)
    await row(wrapper, 'Zones')!.trigger('click')
    expect(labels()).toBe(0)
    wrapper.unmount()
    width.mockRestore()
    height.mockRestore()
  })
})

// VMCT FEAT-SITAC-AIRSPACES: the theatre's real airspaces, in a layer of their own, off by default, for everyone
describe('CampaignMap airspaces', () => {
  const SITAC = { theatre: 'Caucasus', zones: [] }
  const row = (w: ReturnType<typeof mount>, label: string) =>
    w.findAll('.leaflet-control-layers-overlays label').find((l) => l.text() === label)?.find('input')
  const credits = (w: ReturnType<typeof mount>) => w.element.querySelector('.leaflet-control-attribution')?.textContent ?? ''
  const mountWith = async (file: object | null = AIRSPACES, sitac: object = SITAC) => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(
          file && url.startsWith('/airspaces/') ? { ok: true, json: () => Promise.resolve(file) } : { ok: false },
        ),
      ),
    )
    const wrapper = mount(CampaignMap, { props: { sitac }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }

  beforeEach(() => {
    store.clear()
    clearAirfieldCache()
    clearAirspaceCache()
  })

  it('offers an « Espaces aériens » layer, switched off, with nothing drawn and no credit', async () => {
    const wrapper = await mountWith()
    const box = row(wrapper, 'Espaces aériens')
    expect(box).toBeDefined()
    expect((box!.element as HTMLInputElement).checked).toBe(false)
    expect(fetch).toHaveBeenCalledWith('/airspaces/airspaces-Caucasus.json')
    expect(wrapper.element.querySelectorAll('.campaign-airspace')).toHaveLength(0)
    expect(credits(wrapper)).not.toContain('openAIP')
    wrapper.unmount()
  })

  it('offers it to a visitor too, the public view having no level', async () => {
    const wrapper = await mountWith(AIRSPACES, { ...SITAC, view: 'public' })
    expect(row(wrapper, 'Espaces aériens')).toBeDefined()
    wrapper.unmount()
  })

  it('offers no such layer when the site has no file for the theatre', async () => {
    const wrapper = await mountWith(null)
    expect(row(wrapper, 'Espaces aériens')).toBeUndefined()
    wrapper.unmount()
  })

  it('switched on, draws every zone with its style, credits openAIP, and takes both away when off', async () => {
    const wrapper = await mountWith()
    await row(wrapper, 'Espaces aériens')!.trigger('click')
    expect(readPrefs().airspaces).toBe(true)
    expect(wrapper.element.querySelectorAll('.campaign-airspace')).toHaveLength(3)
    expect(wrapper.element.querySelectorAll('.campaign-airspace-ctr')).toHaveLength(1)
    expect(credits(wrapper)).toContain('Espaces aériens : openAIP (CC BY-NC 4.0)')
    expect(credits(wrapper)).not.toContain('Not shown')
    await row(wrapper, 'Espaces aériens')!.trigger('click')
    expect(readPrefs().airspaces).toBe(false)
    expect(wrapper.element.querySelectorAll('.campaign-airspace')).toHaveLength(0)
    expect(credits(wrapper)).not.toContain('openAIP')
    wrapper.unmount()
  })

  it('remembers the layer switched on, and opens with it on', async () => {
    writePrefs({ airspaces: true })
    const wrapper = await mountWith()
    expect((row(wrapper, 'Espaces aériens')!.element as HTMLInputElement).checked).toBe(true)
    expect(wrapper.element.querySelectorAll('.campaign-airspace')).toHaveLength(3)
    wrapper.unmount()
  })

  it('a click in a zone gives every zone stacked there, the CTR before its TMA', async () => {
    // happy-dom lays nothing out: give the map a size, centre it in the CTR, and click the centre
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    writePrefs({ airspaces: true })
    const wrapper = await mountWith()
    ;(wrapper.vm as unknown as { focus: (pos: [number, number], minZoom: number) => void }).focus([42.22, 42.5], 12)
    const ctr = wrapper.element.querySelector('.campaign-airspace-ctr')!
    ctr.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 400, clientY: 300 }))
    await wrapper.vm.$nextTick()
    width.mockRestore()
    height.mockRestore()
    const text = wrapper.element.querySelector('.leaflet-popup-content')?.innerHTML ?? ''
    expect(text).toContain('KUTAISI CTR · CTR classe D')
    expect(text).toContain('Plancher SOL, plafond 5000 ft MSL')
    expect(text).toContain('Fréquences : KUTAISI TOWER 118.100')
    expect(text).toContain('Source : openAIP, 2026-12-14')
    wrapper.unmount()
  })
})

describe('CampaignMap layer opacity (FEAT-CAMPAIGN-LAYER-OPACITY)', () => {
  const SITAC_FRONT = {
    zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }],
    front: [[[36.4, 36.7], [36.4, 37.1]]],
    units: [{ side: 'blue', kind: 'convoy', type: 'M-939', group: 'G', lat: 36.1, lon: 36.2 }],
  }
  const mountMap = () =>
    mount(CampaignMap, { props: { sitac: SITAC_FRONT as unknown as CampaignSitac }, attachTo: document.body })
  const slider = (w: ReturnType<typeof mount>, key: string) => w.find(`input[data-testid="opacity-${key}"]`)
  // the front line is drawn at 0.85 in its own pane
  const frontOpacity = (w: ReturnType<typeof mount>) =>
    Number(w.find('.leaflet-front-pane path').attributes('stroke-opacity'))
  // the opacity of every marker on the map: the zone's, and the unit's
  const markerOpacities = (w: ReturnType<typeof mount>) =>
    w.findAll('.leaflet-marker-pane .leaflet-marker-icon').map((m) => Number((m.element as HTMLElement).style.opacity || '1'))

  beforeEach(() => store.clear())

  it('offers a labelled slider on each data layer, none on the base maps', () => {
    const wrapper = mountMap()
    const front = slider(wrapper, 'front')
    expect(front.exists()).toBe(true)
    expect(front.attributes('aria-label')).toBe('Opacité de la couche Ligne de front')
    expect((front.element as HTMLInputElement).value).toBe('100')
    expect(front.attributes('min')).toBe('10')
    expect(front.attributes('max')).toBe('200')
    expect(wrapper.findAll('.leaflet-control-layers-base input[type="range"]')).toHaveLength(0)
    wrapper.unmount()
  })

  it('changes the rendered opacity as the slider moves, in proportion to the shape\'s own, and keeps it across a redraw', async () => {
    // GIVEN a map with its front line at its own opacity
    const wrapper = mountMap()
    expect(frontOpacity(wrapper)).toBeCloseTo(0.85)

    // WHEN the front's slider goes to 40 %
    const front = slider(wrapper, 'front')
    ;(front.element as HTMLInputElement).value = '40'
    await front.trigger('input')

    // THEN the line shows 0.85 × 0.4, and the units are untouched
    expect(frontOpacity(wrapper)).toBeCloseTo(0.34)
    expect(markerOpacities(wrapper).every((o) => o === 1)).toBe(true)

    // WHEN the data refreshes (every shape drawn again)
    await wrapper.setProps({ sitac: { ...SITAC_FRONT } as unknown as CampaignSitac })

    // THEN the new line keeps the chosen opacity
    expect(frontOpacity(wrapper)).toBeCloseTo(0.34)
    wrapper.unmount()
  })

  it('fades the markers of a layer, and the box of the layer stays ticked', async () => {
    const wrapper = mountMap()
    const units = slider(wrapper, 'units')
    ;(units.element as HTMLInputElement).value = '50'
    await units.trigger('input')
    await units.trigger('click')

    // one marker (the unit) at half, the zone's untouched
    expect(markerOpacities(wrapper).sort()).toEqual([0.5, 1])
    const box = units.element.closest('.campaign-layer-row')!.querySelector('input[type="checkbox"]') as HTMLInputElement
    expect(box.checked).toBe(true)
    wrapper.unmount()
  })

  it('keeps the control open while a slider is held, and folds it when the slider is let go outside', async () => {
    // GIVEN the control opened by the mouse
    const wrapper = mountMap()
    const box = wrapper.find('.leaflet-control-layers')
    const expanded = () => box.classes().includes('leaflet-control-layers-expanded')
    await wrapper.find('.leaflet-control-layers-toggle').trigger('click')
    expect(expanded()).toBe(true)
    // the mouse leaving the control, as Leaflet hears it whichever event the browser sends
    const leave = () => {
      box.element.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: document.body }))
      box.element.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: document.body, bubbles: true }))
    }

    // WHEN a slider is held and the mouse leaves the control
    await slider(wrapper, 'front').trigger('pointerdown')
    leave()

    // THEN the control stays open; let go outside it, it folds
    expect(expanded()).toBe(true)
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: -100, clientY: -100 }))
    expect(expanded()).toBe(false)

    // and with no slider held, the mouse leaving folds it as before
    await wrapper.find('.leaflet-control-layers-toggle').trigger('click')
    leave()
    expect(expanded()).toBe(false)
    wrapper.unmount()
  })

  it('remembers the opacity when the slider is let go, and the next map opens with it', async () => {
    // GIVEN the front's slider moved and let go
    const first = mountMap()
    const front = slider(first, 'front')
    ;(front.element as HTMLInputElement).value = '60'
    await front.trigger('input')
    await front.trigger('change')
    first.unmount()
    expect(readPrefs().opacity).toEqual({ front: 0.6 })

    // WHEN the page opens again
    const second = mountMap()

    // THEN the slider and the line come back at 60 %
    expect((slider(second, 'front').element as HTMLInputElement).value).toBe('60')
    expect(frontOpacity(second)).toBeCloseTo(0.51)
    second.unmount()
  })

  it('opens with preferences saved before the opacity existed', () => {
    store.set(PREFS_KEY, JSON.stringify({ base: 'topo', hidden: [] }))
    const wrapper = mountMap()
    expect((slider(wrapper, 'front').element as HTMLInputElement).value).toBe('100')
    expect(frontOpacity(wrapper)).toBeCloseTo(0.85)
    wrapper.unmount()
  })

  it('gives a layer offered late (the airspaces) the remembered opacity', async () => {
    // GIVEN the airspaces remembered on and at 30 %
    writePrefs({ airspaces: true, opacity: { airspaces: 0.3 } })
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => AIRSPACES } as Response)
    clearAirspaceCache()

    // WHEN the map opens on a theatre whose file arrives after the first draw
    const sitac = { ...SITAC_FRONT, theatre: 'Caucasus' } as unknown as CampaignSitac
    const wrapper = mount(CampaignMap, { props: { sitac }, attachTo: document.body })
    await flushPromises()

    // THEN its slider and its shapes are at 30 % of their own opacity
    expect((slider(wrapper, 'airspaces').element as HTMLInputElement).value).toBe('30')
    const paths = wrapper.findAll('.campaign-airspace')
    expect(paths.length).toBeGreaterThan(0)
    expect(Number(paths[0].attributes('stroke-opacity'))).toBeLessThan(0.4)
    wrapper.unmount()
  })
})


// VMCT FEAT-CAMPAIGN-SITAC-WEAPONS: the game master sees the weapons fly and where they ended
describe('CampaignMap weapons and impacts', () => {
  const impact = (extra: object = {}) => ({
    lat: 36.43, lon: 37.05, mgrs: '37S BV 12345 67890', altitude: 312, elevation: 310, at: 5280, type: 'AGM_88',
    name: 'AGM-88C HARM', category: 'missile', shooter: 'Zip', shooterType: 'F-16C_50', side: 'blue', count: 1,
    target: { type: 'Kub 1S91 str', side: 'red' }, ...extra,
  })
  const weapon = (latitude: number, extra: object = {}) => ({
    id: 7, type: 'AGM_88', name: 'AGM-88C HARM', category: 'missile', shooter: 'Zip', shooterType: 'F-16C_50',
    side: 'blue', count: 1, latitude, longitude: 37, altitude: 6000, heading: 90, speed: 600, ...extra,
  })
  const sitac = (extra: object) => ({ zones: SITAC.zones, updated: 5400, ...extra }) as unknown as CampaignSitac

  it('draws each impact on its own « Impacts » layer, and says in the panel what, who and what it hit', async () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: sitac({ impacts: [impact(), impact({ category: 'rocket', type: 'S_8KOM', name: undefined, count: 19, target: undefined, shooter: 'Hind 1', side: 'red' })] }) },
      attachTo: document.body,
    })
    const labels = wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())
    expect(labels).toContain('Impacts')
    // it gets the layer's opacity slider like every data layer
    expect(wrapper.find('[data-testid="opacity-impacts"]').exists()).toBe(true)
    const marks = wrapper.findAll('[data-impact]')
    expect(marks.map((m) => m.attributes('data-impact'))).toEqual(['missile', 'rocket'])
    const markers = marks.map((m) => m.element.closest('.leaflet-marker-icon') as HTMLElement)
    markers[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    let panel = wrapper.text()
    expect(panel).toContain('AGM-88C HARM')
    expect(panel).toContain('Zip (F-16C_50)')
    expect(panel).toContain('a touché Kub 1S91 str')
    expect(panel).toContain('il y a 2 min')
    markers[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    panel = wrapper.text()
    expect(panel).toContain('Salve de 19 roquettes')
    expect(panel).not.toContain('a touché')
    wrapper.unmount()
  })

  it.each<['fr' | 'en', string, string, string]>([
    ['fr', 'Arme inconnue', 'Bleu · tiré par Zip (F-16C_50)', 'a touché RPC_5N62V'],
    ['en', 'Unknown weapon', 'Blue · fired by Zip (F-16C_50)', 'hit RPC_5N62V'],
  ])('names a weapon DCS could not (%s), with who fired and what it hit', async (locale, name, by, hit) => {
    const unknown = impact({ category: 'unknown', type: undefined, name: undefined, target: { type: 'RPC_5N62V', side: 'red' } })
    setCampaignLocale(locale)
    const wrapper = mount(CampaignMap, { props: { sitac: sitac({ impacts: [unknown] }) }, attachTo: document.body })
    const marker = wrapper.find('[data-impact="unknown"]').element.closest('.leaflet-marker-icon') as HTMLElement
    marker.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    const panel = wrapper.text()
    wrapper.unmount()
    setCampaignLocale('fr')
    expect(panel).toContain(name)
    expect(panel).toContain(by) // the name is the title's, not said again here
    expect(panel).toContain(hit)
  })

  it('draws a weapon in flight by its category and side, with a trail that follows it', async () => {
    const polyline = vi.spyOn(L, 'polyline')
    const wrapper = mount(CampaignMap, { props: { sitac: sitac({ weapons: [weapon(36.5)] }) }, attachTo: document.body })
    const labels = wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())
    expect(labels).toContain('Armes en vol')
    const mark = wrapper.find('[data-weapon="missile"]')
    expect(mark.attributes('style')).toContain('rotate(')
    await wrapper.setProps({ sitac: sitac({ weapons: [weapon(36.6)] }) })
    await wrapper.setProps({ sitac: sitac({ weapons: [weapon(36.7)] }) })
    const trails = polyline.mock.results.map((r) => r.value as L.Polyline).filter((l) => l.options.className === 'campaign-weapon-trail')
    expect(trails).toHaveLength(1)
    expect((trails[0].getLatLngs() as L.LatLng[]).map((p) => [p.lat, p.lng])).toEqual([[36.5, 37], [36.6, 37], [36.7, 37]])
    // gone from the feed: gone from the map, its trail forgotten
    await wrapper.setProps({ sitac: sitac({ weapons: [] }) })
    expect(wrapper.find('[data-weapon]').exists()).toBe(false)
    polyline.mockRestore()
    wrapper.unmount()
  })

  it('shows neither without them in the block', () => {
    const wrapper = mount(CampaignMap, { props: { sitac: sitac({}) }, attachTo: document.body })
    const labels = wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())
    expect(labels).not.toContain('Impacts')
    expect(labels).not.toContain('Armes en vol')
    wrapper.unmount()
  })
})

describe('CampaignMap NATO names of the air defences (VMCT FEAT-SITAC-NATO-NAMES)', () => {
  const NAMES = {
    units: { 'SA-11 Buk LN 9A310M1': { name: 'SA-11 Gadfly', nato: true, role: 'launcher', radar: 'Fire Dome' } },
  }
  const buk = { side: 'red', kind: 'garrison', type: 'SA-11 Buk LN 9A310M1', role: 'sam', group: 'Buk-1', lat: 36.4, lon: 37.1 }
  const mountWith = async (sitac: object, file: object | null = NAMES) => {
    clearUnitNameCache()
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve(url === '/units/nato-names.json' && file ? { ok: true, json: () => Promise.resolve(file) } : { ok: false }),
      ),
    )
    const wrapper = mount(CampaignMap, { props: { sitac: sitac as CampaignSitac }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }
  const hover = (wrapper: ReturnType<typeof mount>, selector: string) => {
    const icon = wrapper.find(selector).element.closest('.leaflet-marker-icon') as HTMLElement
    icon.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    return { icon, tip: document.querySelector('.leaflet-tooltip')?.innerHTML ?? '' }
  }

  it('names a Buk launcher « SA-11 Gadfly » on hover and in the panel, its DCS type after it, smaller', async () => {
    const wrapper = await mountWith({ zones: [], units: [buk] })
    expect(fetch).toHaveBeenCalledWith('/units/nato-names.json')
    const { icon, tip } = hover(wrapper, '.leaflet-marker-icon')
    expect(tip).toContain('SA-11 Gadfly <span class="campaign-type-note">lanceur · Fire Dome · SA-11 Buk LN 9A310M1</span>')
    expect(tip).not.toContain('Buk-1')
    icon.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    const panel = wrapper.find('[data-testid="coordinate-panel"]')
    expect(panel.find('.font-semibold').text()).toBe('SA-11 Gadfly · Buk-1')
    expect(panel.find('[data-testid="panel-note"]').text()).toBe('lanceur · Fire Dome · SA-11 Buk LN 9A310M1')
    wrapper.unmount()
  })

  it("tells an enemy's group in the card of the game master's profile only, and the players' own everywhere", async () => {
    for (const [ownSideOnly, side, title] of [
      [false, 'red', 'SA-11 Gadfly · Buk-1'],
      [true, 'red', 'SA-11 Gadfly'],
      [true, 'blue', 'SA-11 Gadfly · Buk-1'],
    ] as const) {
      const wrapper = await mountWith({ zones: [], units: [{ ...buk, side }] })
      await wrapper.setProps({ ownSideOnly })
      const { icon } = hover(wrapper, '.leaflet-marker-icon')
      icon.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await wrapper.vm.$nextTick()
      expect(wrapper.find('[data-testid="coordinate-panel"] .font-semibold').text()).toBe(title)
      wrapper.unmount()
    }
  })

  it('keeps the DCS type of a type the file does not know, with no note', async () => {
    const wrapper = await mountWith({ zones: [], units: [{ ...buk, type: 'T-72B', role: 'heavy_armor' }] })
    const { icon, tip } = hover(wrapper, '.leaflet-marker-icon')
    expect(tip).toContain('T-72B')
    expect(tip).not.toContain('campaign-type-note')
    icon.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="panel-note"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps the DCS type when the site has no name file', async () => {
    const wrapper = await mountWith({ zones: [], units: [buk] }, null)
    expect(hover(wrapper, '.leaflet-marker-icon').tip).toContain('SA-11 Buk LN 9A310M1')
    wrapper.unmount()
  })

  it('names an air defence unit that fires or is hit by its NATO name, its DCS type in brackets', async () => {
    const names = { units: { ...NAMES.units, 'Kub 1S91 str': { name: 'SA-6 Gainful', nato: true, role: 'search-track-radar' } } }
    const impact = {
      lat: 36.43, lon: 37.05, at: 5280, type: 'AGM_88', name: 'AGM-88C HARM', category: 'missile', shooter: 'Zip',
      shooterType: 'F-16C_50', side: 'blue', count: 1, target: { type: 'Kub 1S91 str', side: 'red' },
    }
    const missile = { ...impact, lat: 36.3, type: 'SA9M38M1', name: '9M38M1', shooter: 'Buk-1', shooterType: 'SA-11 Buk LN 9A310M1', side: 'red', target: undefined }
    const wrapper = await mountWith({ zones: [], updated: 5400, impacts: [impact, missile] }, names)
    const marks = wrapper.findAll('[data-impact]').map((m) => m.element.closest('.leaflet-marker-icon') as HTMLElement)
    marks[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('a touché SA-6 Gainful (Kub 1S91 str)')
    expect(wrapper.text()).toContain('Zip (F-16C_50)')
    marks[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Buk-1, SA-11 Gadfly (SA-11 Buk LN 9A310M1)')
    wrapper.unmount()
  })

  it('names a destroyed Buk launcher the same way', async () => {
    const wrapper = await mountWith({ zones: [], losses: [buk], updated: 5400 })
    const { tip } = hover(wrapper, '[data-loss="true"]')
    expect(tip).toContain('SA-11 Gadfly <span class="campaign-type-note">lanceur · Fire Dome · SA-11 Buk LN 9A310M1</span>')
    expect(tip).not.toContain('Buk-1')
    expect(tip).toContain('Détruit')
    wrapper.unmount()
  })
})

// VMCT FEAT-SITAC-ATC-OWN-SIDE: below the game master's view, the players' side's airfields and their airspaces only
describe('CampaignMap own side airfields and airspaces', () => {
  const KUTAISI = { ...BATUMI, id: 25, name: 'Kutaisi', lat: 42.18, lon: 42.48 }
  const AIRFIELDS = { theatre: 'Caucasus', airfields: [BATUMI, KUTAISI] }
  const sitac = (kutaisiOwner: string) => ({
    theatre: 'Caucasus',
    player_side: 'blue',
    zones: [
      { name: 'Kutaisi', kind: 'airfield', owner: kutaisiOwner, lat: 42.18, lon: 42.48 },
      { name: 'Batumi', kind: 'airfield', owner: 'red', lat: 41.61, lon: 41.6 },
    ],
  })
  const zones = (w: ReturnType<typeof mount>) =>
    [...w.element.querySelectorAll('.campaign-airspace')].map((e) => e.getAttribute('class')?.match(/campaign-airspace-(\w+)/)?.[1])
  const mountWith = async (props: { sitac: object; ownSideOnly?: boolean }, airfields: object = AIRFIELDS) => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve(url.startsWith('/airspaces/') ? AIRSPACES : airfields),
        }),
      ),
    )
    writePrefs({ airspaces: true })
    const wrapper = mount(CampaignMap, {
      props: { ...props, sitac: props.sitac as unknown as CampaignSitac },
      attachTo: document.body,
    })
    await flushPromises()
    return wrapper
  }

  beforeEach(() => {
    store.clear()
    clearAirfieldCache()
    clearAirspaceCache()
  })

  it("keeps the side's field's CTR and TMA and the R area, then drops the two at the field's capture", async () => {
    // GIVEN a controller's view, Kutaisi held by blue, the players' side
    const wrapper = await mountWith({ sitac: sitac('blue'), ownSideOnly: true })
    expect(zones(wrapper).sort()).toEqual(['ctr', 'r', 'tma'])
    // WHEN red captures Kutaisi (the next refresh)
    await wrapper.setProps({ sitac: sitac('red') as unknown as CampaignSitac })
    // THEN only the restricted area stays
    expect(zones(wrapper)).toEqual(['r'])
    // AND the field taken back brings its zones back
    await wrapper.setProps({ sitac: sitac('blue') as unknown as CampaignSitac })
    expect(zones(wrapper).sort()).toEqual(['ctr', 'r', 'tma'])
    wrapper.unmount()
  })

  describe("on a server's live map", () => {
    const server = (airfields?: object[]) => ({ theatre: 'Caucasus', player_side: 'blue', live_only: true, zones: [], airfields })
    const fields = (w: ReturnType<typeof mount>) =>
      w.findAll('.campaign-airfield-label').map((f) => [f.text().trim(), f.find('i').attributes('style') ?? ''])
    // a map with a size, which happy-dom gives none: the layer draws the fields of the view
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800)
    })
    afterEach(() => vi.restoreAllMocks())

    it("shows the side's fields in its colour by default, then the one it captures", async () => {
      const wrapper = await mountWith({
        sitac: server([{ id: KUTAISI.id, side: 'blue' }, { id: BATUMI.id, side: 'red' }]),
        ownSideOnly: true,
      })
      expect(fields(wrapper)).toEqual([['Kutaisi', expect.stringContaining(SIDE_COLORS.blue)]])
      // a default is not the user's choice: the campaigns' maps do not follow it
      expect(readPrefs().airfields).toBeUndefined()
      await wrapper.setProps({
        sitac: server([{ id: KUTAISI.id, side: 'blue' }, { id: BATUMI.id, side: 'blue' }]) as unknown as CampaignSitac,
      })
      expect(fields(wrapper).map(([name]) => name).sort()).toEqual([BATUMI.name, 'Kutaisi'].sort())
      wrapper.unmount()
    })

    it('shows every field in grey while the mission did not say who holds them', async () => {
      const wrapper = await mountWith({ sitac: server(), ownSideOnly: true })
      expect(fields(wrapper)).toHaveLength(2)
      for (const [, style] of fields(wrapper)) {
        expect(style).not.toContain(SIDE_COLORS.blue)
        expect(style).not.toContain(SIDE_COLORS.red)
      }
      wrapper.unmount()
    })

    it('keeps a neutral helipad for a closer zoom, and explains the colours', async () => {
      const { runways: _runways, ...bare } = KUTAISI
      const pads = [{ ...bare, id: 90, name: 'HC01' }, { ...bare, id: 91, name: 'HC02', lat: 43.5, lon: 45.5 }]
      const wrapper = await mountWith(
        { sitac: server([{ id: BATUMI.id, side: 'neutral' }, { id: 90, side: 'neutral' }, { id: 91, side: 'red' }]) },
        { theatre: 'Caucasus', airfields: [BATUMI, ...pads] },
      )
      expect(fields(wrapper).map(([name]) => name).sort()).toEqual([BATUMI.name, 'HC02'])
      const legend = () => wrapper.findAll('[data-airfield-side]').map((l) => l.text())
      expect(legend()).toEqual(['Bleu', 'Rouge', 'Neutre, ou camp pas encore connu'])
      // below the game master's profile, the user's side is all there is
      await wrapper.setProps({ ownSideOnly: true })
      expect(legend()).toEqual(['Bleu'])
      // the layer off takes its legend away
      const line = wrapper.findAll('.leaflet-control-layers-overlays label').find((l) => l.text().includes('Aérodromes'))
      await line!.find('input').trigger('click')
      expect(legend()).toEqual([])
      wrapper.unmount()
    })

    it("shows no such legend on a campaign's map", async () => {
      writePrefs({ airfields: true })
      const wrapper = await mountWith({ sitac: sitac('blue') })
      expect(wrapper.find('[data-testid="airfield-legend"]').exists()).toBe(false)
      wrapper.unmount()
    })

    describe("an airfield's card (VMCT FEAT-SITAC-LIVE-WEATHER)", () => {
      const BATUMI_WEATHER = {
        qnh_hpa: 1016,
        qnh_inhg: 30,
        qfe_hpa: 1015,
        qfe_inhg: 29.97,
        temperature_c: 12,
        wind_from_true: 90,
        wind_from_mag: 85,
        wind_kt: 15,
        wind_mps: 8,
        calm: false,
        runway: '13',
        clouds: { coverage: 'BKN', base_ft: 3000 },
      }
      const card = async (sitac: object) => {
        const wrapper = await mountWith({ sitac })
        const label = [...wrapper.element.querySelectorAll('.campaign-airfield-label')].find((l) => l.textContent?.includes(BATUMI.name))
        label!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        await wrapper.vm.$nextTick()
        return { wrapper, text: wrapper.element.querySelector('.leaflet-popup-content')?.innerHTML ?? '' }
      }

      it('gives its weather, whatever its side, before its runways', async () => {
        const { wrapper, text } = await card({
          ...server([{ id: BATUMI.id, side: 'red' }]),
          airfields_weather: [{ id: BATUMI.id, weather: BATUMI_WEATHER }],
        })
        expect(text).toContain('Vent 085°M / 15 kt (8 m/s)')
        expect(text).toContain('QFE 1015 hPa / 29.97 inHg')
        expect(text).toContain('Piste en service : 13')
        expect(text).toContain('Nuages : BKN 3000 ft AGL')
        expect(text.indexOf('QNH')).toBeLessThan(text.indexOf('Piste 13/31'))
        wrapper.unmount()
      })

      it('gives no weather while the mission sent none', async () => {
        const { wrapper, text } = await card(server([{ id: BATUMI.id, side: 'red' }]))
        expect(text).toContain('Piste 13/31')
        expect(text).not.toContain('QNH')
        wrapper.unmount()
      })
    })

    it('keeps the layer off for the user who unticked it', async () => {
      writePrefs({ airfields: false })
      const wrapper = await mountWith({ sitac: server() })
      expect(fields(wrapper)).toEqual([])
      wrapper.unmount()
    })
  })

  it('shows the legend of the airspaces while their layer is on', async () => {
    const wrapper = await mountWith({ sitac: sitac('blue') })
    expect(wrapper.findAll('[data-legend]').map((l) => l.attributes('data-legend'))).toEqual(['CTR', 'ATZ', 'TMA', 'P', 'R', 'D', 'TRA'])
    wrapper.unmount()
    writePrefs({ airspaces: false })
    const off = mount(CampaignMap, { props: { sitac: sitac('blue') as unknown as CampaignSitac }, attachTo: document.body })
    await flushPromises()
    expect(off.find('[data-testid="airspace-legend"]').exists()).toBe(false)
    off.unmount()
  })

  it("leaves the game master's full view whole", async () => {
    const wrapper = await mountWith({ sitac: sitac('red') })
    expect(zones(wrapper).sort()).toEqual(['ctr', 'r', 'tma'])
    wrapper.unmount()
  })
})

describe('CampaignMap tasks', () => {
  const BOARD = {
    ...SITAC,
    missions: [
      { id: 1, kind: 'attack', title: 'Attaquer Minakh', zone: 'Minakh', reward: 300 },
      { id: 2, kind: 'free', title: 'Escorter', target: [36.4, 37], reward: 80, by: 'gm' },
    ],
  } as unknown as CampaignSitac

  it('tells a click on a task the game master may end, and fades one being removed', async () => {
    // GIVEN
    const wrapper = mount(CampaignMap, { props: { sitac: BOARD, closableMissions: [2] }, attachTo: document.body })

    // WHEN both tasks are clicked THEN only his is told
    await wrapper.find('[data-mission="1"]').trigger('click')
    await wrapper.find('[data-mission="2"]').trigger('click')
    expect(wrapper.emitted('missionClick')).toEqual([[2]])
    expect(wrapper.find('.campaign-mission-closing').exists()).toBe(false)

    // AND WHEN it is being removed
    await wrapper.setProps({ closingMissions: [2] })
    expect(wrapper.find('.campaign-mission-closing [data-mission="2"]').exists()).toBe(true)
    expect(wrapper.findAll('.campaign-mission-closing')).toHaveLength(1)
    wrapper.unmount()
  })
})

// VMCT PERF-SITAC-MAP-RENDERING: a live update reaches the page for what it changes, and for nothing else
describe('CampaignMap ground target lost from sight (VEAF/website-2026#362)', () => {
  const sitac = (contact?: object) =>
    ({ units: [{ side: 'red', kind: 'ground', role: 'sam', type: 'Kub', group_id: 'g1', lat: 36.1, lon: 37.1, threat: 24000, detected: true, contact }] }) as unknown as CampaignSitac
  const show = (contact?: object) => mount(CampaignMap, { props: { sitac: sitac(contact) }, attachTo: document.body })
  const marker = (w: ReturnType<typeof show>) => w.find('.leaflet-marker-pane .leaflet-marker-icon')
  const opacity = (w: ReturnType<typeof show>) => Number((marker(w).element as HTMLElement).style.opacity || '1')
  const circle = (w: ReturnType<typeof show>) => Number(w.find('.leaflet-overlay-pane path').attributes('stroke-opacity'))

  beforeEach(() => store.clear())

  it('fades with its threat circle, by steps, and is full again once seen again', async () => {
    const wrapper = show({ age: 0, left: 600 })
    expect([opacity(wrapper), circle(wrapper)]).toEqual([1, 0.6])
    const element = marker(wrapper).element
    await wrapper.setProps({ sitac: sitac({ age: 60, left: 540 }) })
    expect(opacity(wrapper)).toBe(0.7)
    expect(circle(wrapper)).toBeCloseTo(0.42)
    await wrapper.setProps({ sitac: sitac({ age: 540, left: 60 }) })
    expect(opacity(wrapper)).toBe(0.4)
    await wrapper.setProps({ sitac: sitac({ age: 0, left: 600 }) })
    expect([opacity(wrapper), circle(wrapper)]).toEqual([1, 0.6])
    // the same symbol all along
    expect(marker(wrapper).element).toBe(element)
    wrapper.unmount()
  })

  it('combines with the opacity of its layer', async () => {
    const wrapper = show({ age: 60, left: 540 })
    await wrapper.find('input[data-testid="opacity-units"]').setValue('50')
    expect(opacity(wrapper)).toBeCloseTo(0.35)
    await wrapper.setProps({ sitac: sitac({ age: 540, left: 60 }) })
    expect(opacity(wrapper)).toBeCloseTo(0.2)
    wrapper.unmount()
  })

  it('says when it was last seen, in its tooltip and its card; nothing for one seen now', async () => {
    const wrapper = show({ age: 130, left: 470 })
    const hover = () => marker(wrapper).element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    hover()
    expect(wrapper.find('.leaflet-tooltip').text()).toContain('Perdu de vue, dernier contact il y a 2 min')
    await marker(wrapper).trigger('click')
    expect(wrapper.find('[data-testid="panel-line"]').text()).toBe('Perdu de vue, dernier contact il y a 2 min')
    await wrapper.setProps({ sitac: sitac({ age: 0, left: 600 }) })
    expect(wrapper.find('.leaflet-tooltip').text()).not.toContain('Perdu de vue')
    wrapper.unmount()
  })

  it('shows a unit of a mission that says nothing of its contacts as before', () => {
    const wrapper = show()
    expect([opacity(wrapper), circle(wrapper)]).toEqual([1, 0.6])
    wrapper.unmount()
  })
})

describe('CampaignMap updates in place', () => {
  const unit = (i: number, more: object = {}) => ({
    side: i % 2 ? 'red' : 'blue', kind: 'ground', role: i % 3 ? 'sam' : 'infantry', type: 'Kub', group: `G${i}`, name: `U${i}`,
    lat: 36 + i / 50, lon: 37, threat: i % 3 ? 20000 : undefined, ...more,
  })
  const UNITS = Array.from({ length: 12 }, (_, i) => unit(i))
  const ZONES = [
    { name: 'Minakh', kind: 'airfield', lat: 36.5, lon: 36.9, owner: 'blue', awake: false },
    { name: 'Alep', kind: 'depot', lat: 36.2, lon: 37.2, owner: 'red', capture: { side: 'blue', seconds: 60 } },
  ]
  const FULL = {
    updated: 100,
    zones: ZONES,
    connections: [['Minakh', 'Alep']],
    front: [[[36, 36], [36, 38]]],
    territory: [{ owner: 'blue', polygon: [[36, 36], [37, 36], [37, 37]] }],
    convoys: [{ side: 'red', from: 'Alep', to: 'Minakh', units: 3, informed: true, route: [[36.2, 37.2], [36.5, 36.9]] }],
    supply: { blue: { deliveries: [{ zone: 'Minakh', source: 'Alep', how: 'timer', route: [[36.2, 37.2], [36.5, 36.9]] }, { zone: 'Alep', how: 'staged', route: [[36.3, 37]] }] } },
    units: [...UNITS, { side: 'red', kind: 'aircraft', type: 'MiG-29S', group: 'CAP', lat: 36.4, lon: 37.4, heading: 90 }],
    losses: [unit(1, { lat: 36.01, at: 50 })],
    impacts: [{ category: 'bomb', side: 'blue', type: 'Mk-82', lat: 36.02, lon: 37, at: 60 }],
    weapons: [{ id: 4, category: 'missile', side: 'blue', type: 'AGM_88', latitude: 36.1, longitude: 37.1, heading: 10 }],
    support: [{ name: 'Texaco', kind: 'tanker', latitude: 36.6, longitude: 36.6, route: [], orbit: { points: [{ latitude: 36.6, longitude: 36.5 }, { latitude: 36.6, longitude: 36.7 }] } }],
    players: [{ playerName: 'Zip', unitType: 'F-16C_50', coalition: 'blue', latitude: 36.7, longitude: 37 }],
    ejectedPilots: [{ playerName: 'Mitch', latitude: 36.8, longitude: 37 }],
    missions: [{ id: 2, kind: 'free', title: 'Escorter', target: [36.4, 37], reward: 80, by: 'gm' }],
    bullseye: { blue: { latitude: 36, longitude: 37 } },
  }
  // a fresh read each time: no object is the one of the read before
  const read = (patch: object = {}) => structuredClone({ ...FULL, ...patch }) as unknown as CampaignSitac
  const show = () =>
    mount(CampaignMap, { props: { sitac: read(), markpoints: [{ lat: 36.9, lon: 37, label: 'Repère 1' }] }, attachTo: document.body })

  /** The elements of the page touched by `change`. */
  async function touchedBy(wrapper: ReturnType<typeof show>, change: () => Promise<unknown>) {
    const records: MutationRecord[] = []
    const observer = new MutationObserver((list) => void records.push(...list))
    observer.observe(wrapper.find('.campaign-map').element, { childList: true, subtree: true, attributeOldValue: true, characterData: true })
    await change()
    await new Promise((done) => setTimeout(done, 5))
    records.push(...observer.takeRecords())
    observer.disconnect()
    // happy-dom also tells a class written with the value it has, where a browser's `classList.toggle` says nothing
    const real = records.filter((m) => m.attributeName !== 'class' || (m.target as Element).getAttribute(m.attributeName!) !== m.oldValue)
    return new Set(real.map((m) => m.target as Element))
  }

  it('touches nothing for an update that changes nothing', async () => {
    const wrapper = show()
    await wrapper.setProps({ sitac: read() }) // the first draw set the view, the level of the labels follows
    expect(wrapper.findAll('.leaflet-marker-icon').length).toBeGreaterThan(20)
    const touched = await touchedBy(wrapper, () => wrapper.setProps({ sitac: read() }))
    expect([...touched].map((e) => e.className)).toEqual([])
    wrapper.unmount()
  })

  it('touches one marker for an update that moves one unit', async () => {
    const wrapper = show()
    await wrapper.setProps({ sitac: read() })
    const units = UNITS.map((u, i) => (i === 3 ? { ...u, lon: 37.01 } : u))
    const aircraft = FULL.units.at(-1)
    const touched = await touchedBy(wrapper, () => wrapper.setProps({ sitac: read({ units: [...units, aircraft] }) }))
    expect(touched.size).toBe(1)
    expect([...touched][0].classList.contains('campaign-icon')).toBe(true)
    wrapper.unmount()
  })

  it('shows, after updates, what a map drawn from scratch shows, in the same order', async () => {
    // GIVEN a map that has lived: units gone, come back, changed, moved, a zone taken
    const last = read({
      units: [unit(20), ...UNITS.slice(2), unit(0, { role: 'aaa' })],
      zones: [{ ...ZONES[1], owner: 'blue', capture: undefined }, { ...ZONES[0], awake: true }, { name: 'Afrin', lat: 36.5, lon: 36.8 }],
      losses: [unit(0, { at: 70 }), ...FULL.losses],
      weapons: [],
    })
    const lived = show()
    await lived.setProps({ sitac: read({ units: UNITS.slice(5), zones: ZONES.slice(1) }) })
    await lived.setProps({ sitac: last })
    const panes = (w: typeof lived) =>
      ['overlay', 'marker', 'front', 'territory', 'campaignLosses', 'campaignImpacts'].map((name) =>
        [...w.element.querySelectorAll(`.leaflet-${name}-pane .leaflet-marker-icon, .leaflet-${name}-pane g > path`)].map((e) => {
          const read = (name: string) => e.getAttribute(name)
          return [e.innerHTML, read('class'), read('stroke'), read('fill-opacity'), read('stroke-dasharray')]
        }),
      )
    // WHEN the same data is drawn by a new map THEN nothing tells them apart
    const fresh = mount(CampaignMap, { props: { sitac: structuredClone(last), markpoints: [{ lat: 36.9, lon: 37, label: 'Repère 1' }] }, attachTo: document.body })
    expect(panes(lived)[1].length).toBeGreaterThan(20)
    expect(panes(lived)).toEqual(panes(fresh))
    lived.unmount()
    fresh.unmount()
  })
})

// A replay opened from a file, or an imported recording, hands the map objects nobody vouches for (VMCT
// FEAT-SITAC-FLIGHT-RECORDING 04): what goes into a marker's HTML is escaped or checked
describe('CampaignMap with a recorded note nobody vouches for', () => {
  it('writes its id and kind into the marker as text, never as HTML', async () => {
    // GIVEN a note as a crafted file could carry it
    const control = useCampaignControl()
    control.showRecorded(
      { key: 'replay', started: null, controller: false, advanced: true, side: null, theatre: null },
      {
        zones: [],
        cards: [],
        notes: [
          {
            id: '"><img id="pwned" src="x">' as unknown as number,
            kind: 'constructor' as unknown as 'info',
            text: 'Hello',
            lat: 36.5,
            lon: 36.9,
          } as unknown as MapNote,
        ],
      },
    )

    // WHEN the map draws it
    const wrapper = mount(CampaignMap, { props: { sitac: SITAC }, attachTo: document.body })
    await wrapper.vm.$nextTick()

    // THEN the marker is there, and nothing was injected
    const marker = document.querySelector('.campaign-note i') as HTMLElement
    expect(marker).not.toBeNull()
    expect(marker.dataset.note).toBe('"><img id="pwned" src="x">')
    expect(marker.className).toBe('fa-solid fa-scroll')
    expect(document.getElementById('pwned')).toBeNull()
    wrapper.unmount()
    control.bind(null)
  })
})

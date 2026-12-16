// @vitest-environment happy-dom
// The controller's scope on the map (FEAT-CAMPAIGN-SITAC-CONTROLLER part B): the ground unit popup, the threat
// circles, the radar's layer, sheet and switch.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import L from 'leaflet'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import RadarToggle from '@/components/campaign/RadarToggle.vue'
import ScopePanel from '@/components/campaign/ScopePanel.vue'
import { resetCampaignScope, useCampaignScope } from '@/composables/useCampaignScope'
import type { CampaignSitac } from '@/types/campaign'
import { SCOPE_BLOCKS_KEY, SCOPE_PREFS_KEY } from '@/utils/campaignScopePrefs'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

beforeEach(() => {
  store.clear()
  resetCampaignScope()
})

const ZONES = [{ name: 'Kutaisi', kind: 'airfield', lat: 42.17, lon: 42.48 }]
const tank = (extra: object = {}) => ({ side: 'red', kind: 'garrison', type: 'T-72B', group: 'Armour', lat: 42.3, lon: 42.6, ...extra })

function clickUnit(wrapper: ReturnType<typeof mount>) {
  const marker = wrapper.findAll('.leaflet-marker-icon').at(-1)!.element as HTMLElement
  marker.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

describe('the ground unit popup', () => {
  it('gives a moving unit its name, ground speed and heading, in the settings unit', async () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: { zones: ZONES, units: [tank({ name: 'Armour-1', speed: 10, heading: 90.2 })] } as CampaignSitac },
      attachTo: document.body,
    })
    clickUnit(wrapper)
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('[data-testid="panel-line"]').map((l) => l.text())).toEqual([
      'Armour-1',
      'Vitesse sol 19 kt',
      'Cap 090°',
    ])
    await wrapper.setProps({ unit: 'km' })
    clickUnit(wrapper)
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Vitesse sol 36 km/h')
    wrapper.unmount()
  })

  it('shows a still unit at speed 0, and leaves out what the view does not carry', async () => {
    const wrapper = mount(CampaignMap, {
      props: { sitac: { zones: ZONES, units: [tank({ speed: 0 })] } as CampaignSitac },
      attachTo: document.body,
    })
    clickUnit(wrapper)
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('[data-testid="panel-line"]').map((l) => l.text())).toEqual(['Vitesse sol 0 kt'])
    wrapper.unmount()
  })
})

describe('the threat circles', () => {
  const overlays = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())

  it('draws a « Menaces » layer, one circle per site at its widest reach', () => {
    const sam = (threat: number, lat: number) => tank({ type: 'Kub', role: 'sam', group: 'SA-6', threat, lat })
    const wrapper = mount(CampaignMap, {
      props: { sitac: { zones: ZONES, units: [sam(24000, 42.3), sam(3000, 42.31), tank()] } as CampaignSitac },
      attachTo: document.body,
    })
    expect(overlays(wrapper)).toContain('Menaces')
    // the zone's own circle aside, one threat circle (its fill is the threat's)
    expect(wrapper.findAll('.leaflet-overlay-pane path[fill-opacity="0.12"]')).toHaveLength(1)
    wrapper.unmount()
  })

  it('has no « Menaces » layer when no unit the view carries has a reach', () => {
    const wrapper = mount(CampaignMap, { props: { sitac: { zones: ZONES, units: [tank()] } as CampaignSitac }, attachTo: document.body })
    expect(overlays(wrapper)).not.toContain('Menaces')
    wrapper.unmount()
  })
})

const LIVE = {
  zones: ZONES,
  player_side: 'blue',
  bullseye: { blue: { latitude: 42, longitude: 42 } },
  players: [
    {
      name: 'Viper-1-1',
      playerName: 'Zip',
      unitType: 'F-16C_50',
      coalition: 'blue',
      latitude: 42.2,
      longitude: 42.5,
      altitude: 6096,
      heading: 90,
      speed: 250,
      fuel: 0.15,
      weapons: [{ name: 'AIM-120C', count: 2, kind: 'missile' }],
    },
  ],
  units: [{ kind: 'aircraft', name: 'MiG-1', group: 'Flanker CAP', type: 'Su-27', side: 'red', lat: 42.5, lon: 42.9, altitude: 8000, heading: 270, speed: 250 }],
} as unknown as CampaignSitac

function radarOn() {
  const scope = useCampaignScope()
  scope.available.value = true
  scope.change({ radar: true })
  return scope
}

describe('the radar layer', () => {
  it('draws nothing of its own while the radar is off, the players as before', () => {
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    expect(wrapper.findAll('.scope-contact')).toHaveLength(0)
    expect(wrapper.text()).not.toContain('Flanker CAP')
    wrapper.unmount()
  })

  it('draws each aircraft with its vector, its trail and its block in place of the usual markers', async () => {
    radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.scope-contact')).toHaveLength(2)
    const blocks = wrapper.findAll('.scope-block')
    expect(blocks.map((b) => b.find('.scope-block-short').text())).toEqual(['ZipFL200', 'Su-27FL262'])
    // the full block: altitude, speed and heading on one line; the fuel under the threshold in the alert colour
    const full = blocks[0].find('.scope-block-full')
    expect(full.text()).toContain('FL200 486 kt 090')
    expect(full.find('.scope-alert').text()).toBe('15 %')
    // the plane turned along its heading: 90° is east, Font Awesome's own direction
    expect((wrapper.find('.scope-contact i').element as HTMLElement).style.transform).toBe('rotate(0deg)')
    // the speed vector of each contact
    expect(wrapper.findAll('.leaflet-overlay-pane path').length).toBeGreaterThanOrEqual(2)
    wrapper.unmount()
  })

  it('changes every block that follows the global choice, none with its own, and hides a « masqué » one', async () => {
    const scope = radarOn()
    scope.setBlock('MiG-1', { mode: 'own', short: ['type'], full: ['type'] })
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    scope.change({ block: { short: ['name'], full: ['name'] } })
    await wrapper.vm.$nextTick()
    const shorts = () => wrapper.findAll('.scope-block-short').map((b) => b.text())
    expect(shorts()).toEqual(['Zip', 'Su-27'])
    scope.setBlock('Viper-1-1', { mode: 'hidden' })
    await wrapper.vm.$nextTick()
    const viper = wrapper.findAll('.scope-block')[0].element as HTMLElement
    expect(viper.style.opacity).toBe('0')
    expect(wrapper.findAll('.scope-contact')).toHaveLength(2) // the icon stays
    expect(JSON.parse(store.get(SCOPE_BLOCKS_KEY)!)).toEqual({ 'MiG-1': { mode: 'own', short: ['type'], full: ['type'] }, 'Viper-1-1': { mode: 'hidden' } })
    wrapper.unmount()
  })

  it('opens the contact sheet on a click, with its pin, follow and rings', async () => {
    const scope = radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    wrapper.find('.scope-contact').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await wrapper.vm.$nextTick()
    const sheet = wrapper.find('[data-testid="scope-sheet-Viper-1-1"]')
    expect(sheet.text()).toContain('Zip')
    expect(sheet.text()).toContain('Carburant 15 %')
    expect(sheet.text()).toContain('FL200 · 486 kt · 090°')
    expect(sheet.text()).toMatch(/B \d{3}\/\d+ NM/)
    await sheet.find('[data-testid="scope-follow"]').trigger('click')
    expect(scope.following.value).toBe('Viper-1-1')
    await sheet.find('[data-testid="scope-pin"]').trigger('click')
    expect(scope.pinned.value).toEqual(['Viper-1-1'])
    // the contact leaves the feed: no more sheet, no more follow
    await wrapper.setProps({ sitac: { ...LIVE, players: [] } })
    expect(scope.following.value).toBeNull()
    expect(wrapper.find('[data-testid="scope-sheet-Viper-1-1"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('fades the ground units an unticked filter leaves out, and hides them when asked', async () => {
    const scope = radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: { zones: ZONES, units: [tank()] } as CampaignSitac }, attachTo: document.body })
    const filters = scope.settings.value.filters
    scope.change({ filters: { ...filters, kinds: { ...filters.kinds, ground: false } } })
    await wrapper.vm.$nextTick()
    const marker = () => wrapper.findAll('.leaflet-marker-icon').at(-1)!.element as HTMLElement
    expect(marker().style.opacity).toBe('0.3')
    scope.change({ filters: { ...scope.settings.value.filters, mode: 'hidden' } })
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.leaflet-marker-icon')).toHaveLength(1) // the zone alone
    wrapper.unmount()
  })
})

describe('the radar switch', () => {
  it('shows only with real time, and keeps its state in the browser', async () => {
    const wrapper = mount(RadarToggle, { props: { available: false } })
    expect(wrapper.find('[data-testid="radar-toggle"]').exists()).toBe(false)
    await wrapper.setProps({ available: true })
    await wrapper.find('[data-testid="radar-toggle"]').trigger('click')
    expect(useCampaignScope().on.value).toBe(true)
    expect(JSON.parse(store.get(SCOPE_PREFS_KEY)!).radar).toBe(true)
    await wrapper.setProps({ available: false })
    expect(useCampaignScope().on.value).toBe(false)
    wrapper.unmount()
  })
})

describe('the radar panel', () => {
  it('lists the contacts, sorts them by a column and selects one on a click', async () => {
    const scope = radarOn()
    scope.feed([
      { id: 'a', name: 'Zip', type: 'F-16C', side: 'blue', kind: 'aircraft', player: true, pos: [42, 42], mgrs: null, altitude: 3000 },
      { id: 'b', name: 'Alpha', type: 'Su-27', side: 'red', kind: 'aircraft', player: false, pos: [43, 43], mgrs: null, altitude: 9000 },
    ])
    const wrapper = mount(ScopePanel, { props: { sitac: LIVE, unit: 'nm' } })
    const order = () => wrapper.findAll('tbody tr').map((r) => r.attributes('data-contact'))
    expect(order()).toEqual(['b', 'a'])
    await wrapper.find('th[data-column="altitude"]').trigger('click')
    await wrapper.find('th[data-column="altitude"]').trigger('click')
    expect(order()).toEqual(['b', 'a'])
    await wrapper.find('[data-testid="scope-search"]').setValue('f-16')
    expect(order()).toEqual(['a'])
    await wrapper.find('tbody tr').trigger('click')
    expect(scope.selected.value).toBe('a')
    expect(scope.focusRequest.value).toBe('a')
  })

  it('keeps the altitude band in metres, typed in feet', async () => {
    const scope = radarOn()
    const wrapper = mount(ScopePanel, { props: { sitac: LIVE, unit: 'nm' } })
    await wrapper.find('[data-testid="scope-tab-filters"]').trigger('click')
    await wrapper.find('[data-testid="filter-altitude-min"]').setValue('10000')
    expect(scope.settings.value.filters.altitudeMin).toBeCloseTo(3048, 0)
  })
})

describe('the contact sheet, from its controls', () => {
  it('gives a contact its own fields from the select, copied from the global choice', async () => {
    const scope = radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    scope.select('Viper-1-1')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="scope-block-mode"]').setValue('own')
    expect(scope.blocks.value['Viper-1-1']).toEqual({ mode: 'own', ...scope.settings.value.block })
    wrapper.unmount()
  })

  it('offers the radio to a pilot while the radio listens, and lights the pilot who talks', async () => {
    radarOn()
    const wrapper = mount(CampaignMap, {
      props: { sitac: LIVE, radioReady: true, speakers: [{ name: 'Zip', guard: false }] },
      attachTo: document.body,
    })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.scope-contact').classes()).toContain('campaign-speaking')
    useCampaignScope().select('Viper-1-1')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="scope-radio"]').trigger('click')
    expect(wrapper.emitted('radioTarget')![0][0]).toEqual({ kind: 'aircraft', player: 'Zip', unitName: 'Viper-1-1', side: 'blue' })
    wrapper.unmount()
  })
})

describe('the BRAA gesture and the map menu', () => {
  it('keeps the action menu shut on a Ctrl + right click, and opens it on a plain one', async () => {
    radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    const pane = wrapper.find('.leaflet-map-pane').element
    pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ctrlKey: true, clientX: 10, clientY: 10 }))
    expect(wrapper.emitted('mapMenu')).toBeUndefined()
    pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
    expect(wrapper.emitted('mapMenu')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe("the contacts' list", () => {
  it('gives the altitudes as the sheets do: flight levels, or metres with kilometres', async () => {
    radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    const panel = mount(ScopePanel, { props: { sitac: LIVE, unit: 'nm' } })
    await wrapper.vm.$nextTick()
    const list = () => panel.find('[data-testid="scope-contacts"]').text()
    expect(list()).toContain('FL200')
    expect(list()).toContain('FL262')
    expect(list()).not.toContain(' ft')
    await panel.setProps({ unit: 'km' })
    expect(list()).toContain('6100 m')
    panel.unmount()
    wrapper.unmount()
  })
})

// VMCT FEAT-SITAC-BRAA-ON-SHEET: a contact's sheet lists its BRAA lines, each deleted from there as from the BRAA tab
describe('the BRAA lines on a contact sheet', () => {
  it('shows a line on both contacts\' sheets, and a delete on one removes it from the map, the other sheet and the tab', async () => {
    // GIVEN both contacts' sheets open (pinned), a BRAA line between them, and the BRAA tab of the Radar panel
    const scope = radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    const panel = mount(ScopePanel, { props: { sitac: LIVE, unit: 'nm' } })
    await panel.find('[data-testid="scope-tab-braa"]').trigger('click')
    await wrapper.vm.$nextTick()
    scope.togglePin('Viper-1-1')
    scope.togglePin('MiG-1')
    scope.addBraa({ kind: 'contact', id: 'Viper-1-1' }, { kind: 'contact', id: 'MiG-1' })
    await wrapper.vm.$nextTick()
    const sheetBraa = (id: string) => wrapper.find(`[data-testid="scope-sheet-${id}"] [data-testid="scope-sheet-braa"]`)
    // THEN each sheet names the other end, with the line's bearing and range
    expect(sheetBraa('Viper-1-1').text()).toContain('→ Su-27')
    // a BRAA keeps its altitude in feet, as it is read on the radio, beside the sheet's flight level
    expect(sheetBraa('Viper-1-1').text()).toMatch(/\d{3}° \w+ \/ \d+ NM \/ 26200 ft/)
    expect(sheetBraa('MiG-1').text()).toContain('← Zip')
    expect(wrapper.findAll('.scope-braa-label')).toHaveLength(1)
    expect(panel.findAll('[data-testid="scope-braa"] li')).toHaveLength(1)
    // WHEN the line is deleted from the MiG's sheet
    await sheetBraa('MiG-1').find('[data-braa]').trigger('click')
    await wrapper.vm.$nextTick()
    // THEN it is gone everywhere, and neither sheet shows an empty list
    expect(scope.braaLines.value).toEqual([])
    expect(wrapper.findAll('.scope-braa-label')).toHaveLength(0)
    expect(sheetBraa('Viper-1-1').exists()).toBe(false)
    expect(sheetBraa('MiG-1').exists()).toBe(false)
    expect(panel.findAll('[data-testid="scope-braa"] li')).toHaveLength(0)
    panel.unmount()
    wrapper.unmount()
  })
})

describe("a change of side on a server's map", () => {
  const plane = { side: 'red', kind: 'aircraft', type: 'MiG-29S', name: 'Bandit', lon: 42.6, heading: 90, speed: 200, detected: true }
  const picture = (side: string, lat: number) =>
    ({ live_only: true, player_side: side, zones: [], units: [tank({ detected: true }), { ...plane, lat }] }) as unknown as CampaignSitac

  it('closes the panel of what the side left saw', async () => {
    // GIVEN a pilot's blue picture, with a unit's panel open
    const wrapper = mount(CampaignMap, { props: { sitac: picture('blue', 42) }, attachTo: document.body })
    clickUnit(wrapper)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="coordinate-panel"]').exists()).toBe(true)
    await wrapper.setProps({ sitac: picture('blue', 42.1) })
    expect(wrapper.find('[data-testid="coordinate-panel"]').exists()).toBe(true)

    // WHEN he takes a red slot
    await wrapper.setProps({ sitac: picture('red', 42.1) })

    // THEN
    expect(wrapper.find('[data-testid="coordinate-panel"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('forgets the trail of an aircraft both sides see', async () => {
    // GIVEN the radar on, and an aircraft followed on blue's picture
    const drawn = vi.spyOn(L.Polyline.prototype, 'setLatLngs')
    const trail = () => {
      const i = drawn.mock.instances.map((l) => (l as unknown as L.Polyline).options.dashArray).lastIndexOf('2, 4')
      return (drawn.mock.calls[i][0] as [number, number][]).map(([lat]) => lat)
    }
    const scope = useCampaignScope()
    scope.available.value = true
    scope.change({ radar: true, trailSeconds: 300, trailInterval: 0 })
    const wrapper = mount(CampaignMap, { props: { sitac: picture('blue', 42) }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    await wrapper.setProps({ sitac: picture('blue', 42.1) })
    expect(trail()).toEqual([42, 42.1, 42.1])

    // WHEN
    await wrapper.setProps({ sitac: picture('red', 42.2) })

    // THEN
    expect(trail()).toEqual([42.2, 42.2])
    drawn.mockRestore()
    wrapper.unmount()
  })
})

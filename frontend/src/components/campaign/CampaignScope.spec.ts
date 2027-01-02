// @vitest-environment happy-dom
// The controller's scope on the map (FEAT-CAMPAIGN-SITAC-CONTROLLER part B): the ground unit popup, the threat
// circles, the radar's layer, sheet and switch.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import L from 'leaflet'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import CampaignScopeLayer from '@/components/campaign/CampaignScopeLayer.vue'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { sameRef } from '@/utils/campaignScope'
import RadarToggle from '@/components/campaign/RadarToggle.vue'
import ScopePanel from '@/components/campaign/ScopePanel.vue'
import { resetCampaignScope, useCampaignScope } from '@/composables/useCampaignScope'
import type { CampaignSitac } from '@/types/campaign'
import { PREFS_KEY } from '@/utils/campaignPrefs'
import { SCOPE_BLOCKS_KEY, SCOPE_PREFS_KEY } from '@/utils/campaignScopePrefs'

const store = new Map<string, string>()
const storage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
}
vi.stubGlobal('localStorage', storage)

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
      pressure_altitude: 6187, // the flight level everywhere; the BRAA and the metres keep `altitude`
      heading: 90,
      speed: 250,
      fuel: 0.15,
      weapons: [{ name: 'AIM-120C', count: 2, kind: 'missile' }],
    },
  ],
  units: [{ kind: 'aircraft', name: 'MiG-1', group: 'Flanker CAP', type: 'Su-27', side: 'red', lat: 42.5, lon: 42.9, altitude: 8000, pressure_altitude: 8100, heading: 270, speed: 250 }],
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
    expect(blocks.map((b) => b.find('.scope-block-short').text())).toEqual(['ZipFL203', 'Su-27FL266'])
    // the full block: altitude, speed and heading on one line; the fuel under the threshold in the alert colour
    const full = blocks[0].find('.scope-block-full')
    expect(full.text()).toContain('FL203 486 kt 090')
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
    expect(sheet.text()).toContain('FL203 · 486 kt · 090°')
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

  // VMCT PERF-SITAC-MAP-RENDERING
  describe('at a live read', () => {
    const read = (patch: object = {}) =>
      structuredClone({ ...LIVE, players: [{ ...(LIVE as unknown as { players: object[] }).players[0], playerName: "L'As", ...patch }] }) as CampaignSitac

    async function show() {
      const scope = radarOn()
      scope.change({ trailSeconds: 0, minuteMarks: true })
      scope.toggleRings('Viper-1-1')
      scope.places.value = []
      const wrapper = mount(CampaignMap, { props: { sitac: read() }, attachTo: document.body })
      await wrapper.vm.$nextTick()
      scope.addBraa({ kind: 'contact', id: 'Viper-1-1' }, { kind: 'contact', id: 'MiG-1' })
      await wrapper.setProps({ sitac: read() })
      return wrapper
    }

    it('touches nothing when nothing changed', async () => {
      const wrapper = await show()
      expect(wrapper.findAll('.scope-braa-label')).toHaveLength(1)
      const records: MutationRecord[] = []
      const observer = new MutationObserver((list) => void records.push(...list))
      observer.observe(wrapper.find('.campaign-map').element, { childList: true, subtree: true, attributeOldValue: true, characterData: true })
      await wrapper.setProps({ sitac: read() })
      await new Promise((done) => setTimeout(done, 5))
      observer.disconnect()
      // happy-dom also tells an attribute written with the value it has
      const real = records.filter((m) => m.type !== 'attributes' || (m.target as Element).getAttribute(m.attributeName!) !== m.oldValue)
      expect(real.map((m) => [m.type, m.attributeName, (m.target as Element).className])).toEqual([])
      wrapper.unmount()
    })

    it('measures every block before it moves one, and not again while it says the same', async () => {
      const wrapper = await show()
      const log: string[] = []
      const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => (log.push('measure'), 60))
      const move = vi.spyOn(L.Marker.prototype, 'setLatLng').mockImplementation(function (this: L.Marker) {
        if (this.options.draggable) log.push('move') // a block, not a line's label
        return this
      })

      // WHEN both aircraft move and climb
      const mig = { ...LIVE.units![0], lat: 42.6, pressure_altitude: 9000 }
      await wrapper.setProps({ sitac: { ...read({ latitude: 42.25, pressure_altitude: 7000 }), units: [mig] } as CampaignSitac })
      expect(log).toEqual(['measure', 'measure', 'move', 'move'])

      // WHEN they move on and their blocks say the same
      log.length = 0
      await wrapper.setProps({ sitac: { ...read({ latitude: 42.3, pressure_altitude: 7000 }), units: [{ ...mig, lat: 42.7 }] } as CampaignSitac })
      expect(log).toEqual(['move', 'move'])
      width.mockRestore()
      move.mockRestore()
      wrapper.unmount()
    })

    it('keeps the rings and the BRAA lines over the map, the vectors under it', async () => {
      const wrapper = await show()
      const zones = [...ZONES, { name: 'Senaki', kind: 'airfield', lat: 42.24, lon: 42.05 }]
      await wrapper.setProps({ sitac: { ...read({ latitude: 42.3 }), zones } as CampaignSitac })
      const paths = wrapper.findAll('.leaflet-overlay-pane g > path').map((p) => p.attributes())
      const isZone = paths.map((p) => p['fill-opacity'] === '0.3')
      expect(paths.at(-1)!.stroke).toBe('#facc15') // the BRAA line, the last
      expect(paths.findIndex((p) => p['stroke-dasharray'] === '4, 6')).toBeGreaterThan(isZone.lastIndexOf(true)) // the range rings
      expect(paths.map((p) => p['stroke-dasharray']).lastIndexOf('2, 4')).toBeLessThan(isZone.indexOf(true)) // the trails
      // the first contact's lines first: a blue one, then a red one
      const trails = paths.filter((p) => p['stroke-dasharray'] === '2, 4').map((p) => p.stroke)
      expect(trails).toEqual(['#3b82f6', '#ef4444'])
      wrapper.unmount()
    })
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
  it("keeps the controller's radar apart, on until he switches it off", async () => {
    const scope = useCampaignScope()
    const wrapper = mount(RadarToggle, { props: { available: true } })
    expect(scope.on.value).toBe(false)
    scope.controller.value = true
    expect(scope.on.value).toBe(true)
    await wrapper.find('[data-testid="radar-toggle"]').trigger('click')
    expect(scope.on.value).toBe(false)
    expect(JSON.parse(store.get(PREFS_KEY)!).controller.radar).toBe(false)
    await wrapper.find('[data-testid="radar-toggle"]').trigger('click')
    expect(scope.on.value).toBe(true)
    scope.controller.value = false
    expect(scope.on.value).toBe(false)
    expect(store.get(SCOPE_PREFS_KEY)).toBeUndefined()
    wrapper.unmount()
  })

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
    await wrapper.find('[data-sort="altitude"]').trigger('click')
    expect(order()).toEqual(['b', 'a'])
    await wrapper.find('[data-sort="altitude"]').trigger('click')
    expect(order()).toEqual(['a', 'b'])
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

  it('builds the trail again when a window read lands, the moment shown unchanged (FEAT-SITAC-REPLAY-LIVE-TOOLS 01)', async () => {
    // GIVEN a replay paused, whose windows do not hold the trail's past yet
    const scope = radarOn()
    const NOW = 1_000_000
    let reads = 0
    let past: CampaignSitac | null = null
    scope.replay.value = { now: () => NOW, past: (times) => times.map(() => past), reads: () => reads, playing: () => false, places: () => null }
    // the trail is the dashed line; happy-dom lays nothing out, so its points are read from Leaflet
    const trails = new Map<L.Polyline, number>()
    const setLatLngs = L.Polyline.prototype.setLatLngs
    const spy = vi.spyOn(L.Polyline.prototype, 'setLatLngs').mockImplementation(function (this: L.Polyline, points) {
      if (this.options.dashArray === '2, 4') trails.set(this, (points as unknown[]).length)
      return setLatLngs.call(this, points)
    })
    // the moment shown alone gives two points (its own and the symbol's): a past adds more
    const drawn = () => [...trails.values()].filter((n) => n > 2).length
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    expect(drawn()).toBe(0)
    // WHEN the window read with the trail's past lands, the clock still on the same moment
    const earlier = (lon: number) => ({ ...LIVE.players![0], longitude: lon })
    past = { ...LIVE, players: [earlier(42.4)] } as unknown as CampaignSitac
    reads = 1
    await wrapper.setProps({ sitac: { ...LIVE } })
    await wrapper.vm.$nextTick()
    // THEN both trails are drawn from the recorded past
    expect(drawn()).toBe(2)
    spy.mockRestore()
    scope.replay.value = null
    wrapper.unmount()
  })

  it("offers the « Fiches » tab in a replay under a controller's profile, never a tool (FEAT-SITAC-REPLAY-LIVE-TOOLS 04)", async () => {
    // GIVEN a recording's objects shown under a controller's profile
    radarOn()
    const control = useCampaignControl()
    control.showRecorded({ key: 'replay', started: 1, controller: true, advanced: true }, { zones: [], notes: [], cards: [] })
    // THEN the binding writes nothing, and the panel has its « Fiches » tab
    expect(control.binding.value?.controller).toBe(false)
    const wrapper = mount(ScopePanel, { props: { sitac: LIVE, unit: 'nm' } })
    expect(wrapper.find('[data-testid="scope-tab-cards"]').exists()).toBe(true)
    // under a pilot's profile, it does not
    control.showRecorded({ key: 'replay', started: 1, controller: false, advanced: true }, { zones: [], notes: [], cards: [] })
    await flushPromises()
    expect(wrapper.find('[data-testid="scope-tab-cards"]').exists()).toBe(false)
    control.bind(null)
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
    // in radio 1's green, the colour given to a speaker without one (FEAT-SITAC-CARD-CONTENT 03)
    expect((wrapper.find('.scope-contact').element as HTMLElement).style.getPropertyValue('--speaking')).toBe('34, 197, 94')
    useCampaignScope().select('Viper-1-1')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="scope-radio"]').trigger('click')
    expect(wrapper.emitted('radioTarget')![0][0]).toEqual({ kind: 'aircraft', player: 'Zip', unitName: 'Viper-1-1', side: 'blue' })
    wrapper.unmount()
  })
})

describe('the radar symbol of the pilot who talks (FEAT-SITAC-CARD-CONTENT 03)', () => {
  it('takes the colour of the radio, then of the other radio he talks on', async () => {
    radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE, radioReady: true, speakers: [{ name: 'Zip', guard: false, colour: 'cyan' }] }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    const halo = () => (wrapper.find('.scope-contact').element as HTMLElement).style.getPropertyValue('--speaking')
    expect(halo()).toBe('6, 182, 212')
    await wrapper.setProps({ speakers: [{ name: 'Zip', guard: false, colour: 'pink' }] })
    expect(halo()).toBe('236, 72, 153')
    await wrapper.setProps({ speakers: [] })
    expect(wrapper.find('.scope-contact').classes()).not.toContain('campaign-speaking')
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
    expect(list()).toContain('FL203')
    expect(list()).toContain('FL266')
    expect(list()).not.toContain(' ft')
    await panel.setProps({ unit: 'km' })
    expect(list()).toContain('6100 m')
    panel.unmount()
    wrapper.unmount()
  })
})

describe('a BRAA line on the symbols of the ground', () => {
  type W = ReturnType<typeof mount>
  const hornet = { name: 'Viper-1-1', playerName: 'Zip', unitType: 'F-16C_50', coalition: 'blue', latitude: 42, longitude: 41, altitude: 6000, heading: 90, speed: 250 }
  const enemy = (extra: object = {}) => ({ side: 'red', kind: 'ground', type: 'T-72B', name: 'enemy-aa', group_id: 'enemy-bb', detected: true, lat: 42, lon: 42, speed: 10, heading: 0, ...extra })
  const server = (units: object[], extra: object = {}) =>
    ({ live_only: true, player_side: 'blue', zones: [], players: [hornet], units, ...extra }) as unknown as CampaignSitac
  const leaflet = (w: W) => w.findComponent(CampaignScopeLayer).props('map') as L.Map
  const mouse = (w: W, type: string, pos: [number, number], target: EventTarget = leaflet(w).getContainer()) => {
    const p = leaflet(w).latLngToContainerPoint(pos)
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 2, ctrlKey: true, clientX: p.x, clientY: p.y }))
  }
  const drag = (w: W, from: [number, number], to: [number, number]) => {
    mouse(w, 'mousedown', from)
    mouse(w, 'mousemove', to, document)
    mouse(w, 'mouseup', to, document)
  }
  async function show(sitac: CampaignSitac, props: object = {}) {
    radarOn()
    const w = mount(CampaignMap, { props: { sitac, ownSideOnly: true, ...props }, attachTo: document.body })
    await w.vm.$nextTick()
    leaflet(w).setView([42, 42], 8, { animate: false })
    return w
  }
  const label = (w: W) => w.findAll('.scope-braa-label').map((l) => l.text())
  const lines = () => useCampaignScope().braaLines.value
  const target = (w: W) => w.findAll('.scope-braa-target').map((l) => l.text())
  const JET: [number, number] = [42, 41]

  it('follows an enemy unit, with no altitude, and loses it when it is no longer seen', async () => {
    // GIVEN a line from a pilot to an enemy tank
    const w = await show(server([enemy()]))
    drag(w, JET, [42, 42])
    expect(lines()).toHaveLength(1)
    const before = label(w)[0]
    expect(before).toMatch(/^090° V \/ 45 NM \/ arrivée dans \d:\d\d$/)

    // WHEN it moves, then leaves the picture
    await w.setProps({ sitac: server([enemy({ lat: 42.5 })]) })
    expect(label(w)[0]).not.toBe(before)
    const panel = mount(ScopePanel, { props: { sitac: server([]), unit: 'nm' } })
    await panel.find('[data-testid="scope-tab-braa"]').trigger('click')
    expect(panel.find('[data-testid="scope-braa"]').text()).toContain('Zip → T-72B')
    await w.setProps({ sitac: server([]) })

    // THEN the line says so, and neither it nor the panel gives the unit's name
    expect(label(w)).toEqual(['contact perdu'])
    expect(panel.find('[data-testid="scope-braa"]').text()).toContain('Zip → T-72B')
    expect(panel.text() + w.text()).not.toContain('enemy-')
    panel.unmount()
    w.unmount()
  })

  it("never takes a symbol the map does not draw: a unit filtered out, a layer switched off", async () => {
    const w = await show(server([enemy()]))
    const scope = useCampaignScope()
    scope.change({ filters: { ...scope.settings.value.filters, kinds: { aircraft: true, helicopter: true, ground: false }, mode: 'hidden' } })
    await w.vm.$nextTick()
    drag(w, JET, [42, 42])
    expect(lines()).toEqual([])
    w.unmount()
  })

  it("names our own unit with its group, an enemy's never, even for the game master", async () => {
    const w = await show(server([enemy({ name: 'SA-6 nord-1', group: 'SA-6 nord' }), enemy({ side: 'blue', name: 'Abrams-1', group: 'Abrams', type: 'M-1', lon: 43 })]), {
      ownSideOnly: false,
    })
    drag(w, [42, 42], [42, 43])
    const scope = useCampaignScope()
    expect(scope.places.value.filter((p) => p.ref.kind === 'unit').map((p) => p.label)).toEqual(['T-72B', 'M-1 · Abrams'])
    // from a unit on the ground, no time to intercept
    expect(label(w)[0]).toMatch(/^090° V \/ 45 NM$/)
    w.unmount()
  })

  it('takes a campaign zone, its bullseye and a markpoint, and drops the line of a markpoint deleted', async () => {
    const sitac = server([], { live_only: undefined, zones: [{ name: 'Depot', kind: 'depot', lat: 42, lon: 42 }], bullseye: { blue: { latitude: 42, longitude: 43 } } })
    const w = await show(sitac, { markpoints: [{ lat: 43, lon: 42, label: 'Repère 1' }] })
    drag(w, JET, [42, 42])
    drag(w, JET, [42, 43])
    drag(w, JET, [43, 42])
    expect(lines().map((l) => l.to)).toMatchObject([{ kind: 'zone', id: 'Depot' }, { kind: 'bullseye' }, { kind: 'markpoint' }])
    expect(label(w)).toHaveLength(3)
    await w.setProps({ markpoints: [] })
    await w.vm.$nextTick()
    expect(lines().map((l) => l.to.kind)).toEqual(['zone', 'bullseye'])
    expect(label(w)).toHaveLength(2)
    w.unmount()
  })

  // VMCT FEAT-SITAC-LIVE-GAPS
  it("draws the bullseye and the weapons in flight of a server's map, each on its layer, and a line to the bullseye", async () => {
    const weapons = [{ id: 1, type: 'AGM_88', category: 'missile', side: 'blue', latitude: 42.5, longitude: 42, heading: 90 }]
    const layers = (w: Awaited<ReturnType<typeof show>>) => w.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())
    const w = await show(server([], { bullseye: { blue: { latitude: 42, longitude: 43 } }, weapons } as Partial<CampaignSitac>))
    expect(layers(w)).toEqual(expect.arrayContaining(['Armes en vol', 'Bullseye']))
    drag(w, JET, [42, 43])
    expect(lines().map((l) => l.to.kind)).toEqual(['bullseye'])
    // WHEN the mission sends neither, THEN neither is offered
    await w.setProps({ sitac: server([]) })
    expect(layers(w)).not.toContain('Armes en vol')
    expect(layers(w)).not.toContain('Bullseye')
    w.unmount()
  })

  it("takes a tactical note and an airfield of a server's map", async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
      ok: String(url).includes('/airfields/'),
      json: async () => ({ theatre: 'Syria', airfields: [{ id: 5, name: 'Hama', lat: 42, lon: 42, parking: [], runways: [] }] }),
    })))
    useCampaignControl().notes.value = [{ id: 7, kind: 'attack', text: 'le pont', lat: 42, lon: 43 }] as never
    const w = await show(server([], { theatre: 'Syria' }))
    await flushPromises()
    leaflet(w).setView([42, 42], 8, { animate: false })
    drag(w, JET, [42, 42])
    drag(w, JET, [42, 43])
    expect(lines().map((l) => l.to)).toEqual([{ kind: 'airfield', id: '5' }, { kind: 'note', id: '7' }])
    const scope = useCampaignScope()
    expect(lines().map((l) => scope.places.value.find((p) => sameRef(p.ref, l.to))?.label)).toEqual(['Hama', 'Attaquer : le pont'])
    w.unmount()
    vi.unstubAllGlobals()
    vi.stubGlobal('localStorage', storage)
    useCampaignControl().notes.value = []
  })

  it('rings the symbol it will take, before and during the drag', async () => {
    const w = await show(server([enemy()]))
    expect(target(w)).toEqual([])
    mouse(w, 'mousemove', [42, 42])
    expect(target(w)).toEqual(['T-72B'])
    mouse(w, 'mousedown', JET)
    mouse(w, 'mousemove', [41, 41.5], document)
    expect(target(w)).toEqual(['Zip'])
    mouse(w, 'mousemove', [42, 42], document)
    expect(target(w)).toEqual(['Zip', 'T-72B'])
    mouse(w, 'mouseup', [42, 42], document)
    expect(target(w)).toEqual([])
    w.unmount()
  })

  it('keeps a line drawn by touch from a unit the live tick tells again, and a second finger drops it', async () => {
    vi.useFakeTimers()
    const w = await show(server([enemy()]))
    const at = (pos: [number, number]) => leaflet(w).latLngToContainerPoint(pos)
    const marker = () => w.findAll('.leaflet-marker-icon').find((m) => m.html().includes('campaign-glyph') || m.html().includes('fa-crosshairs'))?.element ?? w.find('.campaign-icon:not(.scope-contact)').element
    const touch = (target: EventTarget, type: string, pos: [number, number], fingers = 1) => {
      const one = { clientX: at(pos).x, clientY: at(pos).y }
      const e = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === 'touchend' ? [] : Array(fingers).fill(one), changedTouches: [one] })
      target.dispatchEvent(e)
    }
    // GIVEN a finger held on an enemy unit
    const pressed = marker()
    touch(pressed, 'touchstart', [42, 42])
    vi.advanceTimersByTime(700)
    // WHEN the live read tells the units again before the drag
    await w.setProps({ sitac: server([enemy()]) })
    expect(pressed.isConnected).toBe(true)
    touch(pressed, 'touchmove', JET)
    touch(pressed, 'touchend', JET)
    // THEN the line is drawn, and the map moves again
    expect(lines()).toHaveLength(1)
    expect(target(w)).toEqual([])
    expect(leaflet(w).dragging.enabled()).toBe(true)
    // a press whose menu was held opens it, though its unit was told again
    const held = marker()
    touch(held, 'touchstart', [42, 42])
    held.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at([42, 42]).x, clientY: at([42, 42]).y }))
    await w.setProps({ sitac: server([enemy()]) })
    touch(held, 'touchend', [42, 42])
    expect(w.emitted('mapMenu')).toHaveLength(1)
    // a pinch is no line
    touch(marker(), 'touchstart', [42, 42])
    vi.advanceTimersByTime(700)
    touch(leaflet(w).getContainer(), 'touchstart', JET, 2)
    expect(target(w)).toEqual([])
    expect(leaflet(w).dragging.enabled()).toBe(true)
    expect(lines()).toHaveLength(1)
    w.unmount()
    vi.useRealTimers()
  })

  it('opens the map menu on a long press let go without a drag, beside a symbol too', async () => {
    vi.useFakeTimers()
    const w = await show(server([enemy()]))
    const el = leaflet(w).getContainer()
    const p = leaflet(w).latLngToContainerPoint([42, 42])
    const touch = (type: string, dx = 0) => {
      const e = new Event(type, { bubbles: true, cancelable: true })
      const one = [{ clientX: p.x + dx, clientY: p.y }]
      Object.assign(e, { touches: type === 'touchend' ? [] : one, changedTouches: one })
      el.dispatchEvent(e)
    }
    const menu = () => el.querySelector('.leaflet-map-pane')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }))
    // the browser asks for the menu before our own long press is over
    touch('touchstart')
    menu()
    expect(w.emitted('mapMenu')).toBeUndefined()
    touch('touchend')
    expect(w.emitted('mapMenu')).toHaveLength(1)
    expect(lines()).toEqual([])
    // with a drag, the line and no menu
    touch('touchstart')
    vi.advanceTimersByTime(700)
    menu()
    touch('touchmove', -100)
    const jet = leaflet(w).latLngToContainerPoint(JET)
    touch('touchmove', jet.x - p.x)
    touch('touchend', jet.x - p.x)
    expect(w.emitted('mapMenu')).toHaveLength(1)
    expect(lines()).toHaveLength(1)
    w.unmount()
    vi.useRealTimers()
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

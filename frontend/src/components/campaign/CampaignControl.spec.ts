// @vitest-environment happy-dom
// The controller's part C on the map (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 18 to 21): the IDENT highlight, the contact
// card (its fields, its circle, the respawn question), the callsign on the map, and the zones layer and tool.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import L from 'leaflet'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import CampaignZonesTool from '@/components/campaign/CampaignZonesTool.vue'
import ContactCardForm from '@/components/campaign/ContactCardForm.vue'
import { resetCampaignControl, useCampaignControl } from '@/composables/useCampaignControl'
import { resetCampaignScope, useCampaignScope } from '@/composables/useCampaignScope'
import type { CampaignSitac } from '@/types/campaign'
import type { ContactCard } from '@/types/campaignControl'
import type { ScopeContact } from '@/utils/campaignScope'

vi.mock('@/api/campaignControl', () => ({
  getContactCards: vi.fn(),
  getCampaignZones: vi.fn(),
  getVeafFlights: vi.fn(),
  saveContactCard: vi.fn(),
  saveContactNote: vi.fn(),
  answerRespawn: vi.fn(),
  createCampaignZone: vi.fn(),
  updateCampaignZone: vi.fn(),
  deleteCampaignZone: vi.fn(),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm: async () => true }) }))
import {
  answerRespawn,
  createCampaignZone,
  deleteCampaignZone,
  getCampaignZones,
  getContactCards,
  getVeafFlights,
  saveContactCard,
  updateCampaignZone,
} from '@/api/campaignControl'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

const KEY = 'foothold'
const STARTED = 1765648800
const ARCHER = { id: 1, name: 'Archer', position: 1, aircraft_types: [] }
const card = (more: Partial<ContactCard> = {}): ContactCard => ({
  player_name: 'Zip',
  spawned_at: 120,
  callsign: null,
  superseded: false,
  ...more,
})

async function bindAs(controller: boolean, advanced = true) {
  await useCampaignControl().bind({ key: KEY, started: STARTED, controller, advanced })
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  resetCampaignScope()
  resetCampaignControl()
  vi.mocked(getContactCards).mockResolvedValue([])
  vi.mocked(getCampaignZones).mockResolvedValue([])
  vi.mocked(getVeafFlights).mockResolvedValue([ARCHER])
})

// --- the contact card

const VIPER: ScopeContact = {
  id: 'Viper-1-1',
  name: 'Zip',
  type: 'F-16C_50',
  side: 'blue',
  kind: 'aircraft',
  player: true,
  pos: [41.9, 41.85],
  mgrs: null,
  slotCallsign: 'Enfield11',
  spawnedAt: 120,
  iff: { mode3: '4201', ident: true },
}

describe('the contact card', () => {
  it('starts from the slot callsign and the type defaults, and shows the position and the mode 3 code', async () => {
    // GIVEN no card yet
    await bindAs(true)

    // WHEN
    const wrapper = mount(ContactCardForm, { props: { contact: VIPER, identing: true } })
    await flushPromises()

    // THEN an F-16 reads in degrees and decimal minutes, 20 NM
    expect((wrapper.find('[data-testid="card-free-callsign"]').element as HTMLInputElement).value).toBe('Enfield11')
    expect((wrapper.find('[data-testid="card-format"]').element as HTMLSelectElement).value).toBe('ddm')
    expect((wrapper.find('[data-testid="card-distance"]').element as HTMLInputElement).value).toBe('20')
    expect(wrapper.find('[data-testid="card-position"]').text()).toBe("N 41°54.0000' E 041°51.0000'")
    expect(wrapper.find('[data-testid="card-transponder"]').text()).toContain('4201')
    expect(wrapper.find('[data-testid="card-transponder"]').text()).toContain('IDENT')
  })

  it('saves a callsign made of a VEAF flight and its number', async () => {
    // GIVEN
    await bindAs(true)
    const wrapper = mount(ContactCardForm, { props: { contact: VIPER } })
    await flushPromises()

    // WHEN
    await wrapper.find('[data-testid="card-flight"]').setValue('Archer')
    await wrapper.find('[data-testid="card-number"]').setValue('1-1')
    await wrapper.find('[data-testid="card-mission"]').setValue('CAP')
    await wrapper.find('[data-testid="card-save"]').trigger('click')
    await flushPromises()

    // THEN
    expect(saveContactCard).toHaveBeenCalledWith({
      key: KEY,
      started: STARTED,
      player_name: 'Zip',
      spawned_at: 120,
      callsign: 'Archer 1-1',
      mission: 'CAP',
      zone: null,
      report_distance: 20,
      coord_format: 'ddm',
      show_circle: false,
    })
  })

  it('reads a saved callsign back as its flight and number', async () => {
    // GIVEN
    vi.mocked(getContactCards).mockResolvedValue([card({ callsign: 'Archer 2-1', coord_format: 'mgrs' })])
    await bindAs(true)

    // WHEN
    const wrapper = mount(ContactCardForm, { props: { contact: VIPER } })
    await flushPromises()

    // THEN
    expect((wrapper.find('[data-testid="card-flight"]').element as HTMLSelectElement).value).toBe('Archer')
    expect((wrapper.find('[data-testid="card-number"]').element as HTMLInputElement).value).toBe('2-1')
    expect(wrapper.find('[data-testid="card-position"]').text()).toBe('37T GG 36410 42601')
  })

  it('shows the report circle at once', async () => {
    // GIVEN
    await bindAs(true)
    const wrapper = mount(ContactCardForm, { props: { contact: VIPER } })
    await flushPromises()

    // WHEN
    await wrapper.find('[data-testid="card-circle"]').trigger('change')
    await flushPromises()

    // THEN
    expect(vi.mocked(saveContactCard).mock.calls[0][0].show_circle).toBe(true)
  })

  it('asks, when the pilot spawned again, whether to take his card back', async () => {
    // GIVEN a card of his first spawn, the pilot now on his second
    vi.mocked(getContactCards).mockResolvedValue([card({ callsign: 'Archer 1-1' })])
    await bindAs(true)
    const wrapper = mount(ContactCardForm, { props: { contact: { ...VIPER, spawnedAt: 900 } } })
    await flushPromises()

    // THEN
    expect(wrapper.find('[data-testid="card-respawn"]').text()).toContain(
      'Archer 1-1 a respawn : reprendre sa fiche ou repartir de zéro ?',
    )

    // WHEN
    await wrapper.find('[data-testid="card-keep"]').trigger('click')
    await flushPromises()

    // THEN
    expect(answerRespawn).toHaveBeenCalledWith({
      key: KEY,
      started: STARTED,
      player_name: 'Zip',
      from_spawned_at: 120,
      to_spawned_at: 900,
      keep: true,
    })
  })

  it('has no card for a mission that does not say when it started', async () => {
    // GIVEN
    await useCampaignControl().bind({ key: KEY, started: null, controller: true, advanced: true })

    // WHEN
    const wrapper = mount(ContactCardForm, { props: { contact: VIPER } })

    // THEN
    expect(wrapper.find('[data-testid="card-no-run"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="card-save"]').exists()).toBe(false)
  })
})

// --- on the map

const LIVE = {
  zones: [{ name: 'Kutaisi', kind: 'airfield', lat: 42.17, lon: 42.48 }],
  player_side: 'blue',
  started: STARTED,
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
      spawnedAt: 120,
      iff: { mode3: '4201', ident: true },
    },
  ],
} as unknown as CampaignSitac

describe('the callsign and IDENT on the map', () => {
  it('names a pilot by his card callsign, his name smaller', async () => {
    // GIVEN
    vi.mocked(getContactCards).mockResolvedValue([card({ callsign: 'Archer 1-1' })])
    await bindAs(false, false)

    // WHEN
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await flushPromises()

    // THEN
    const label = wrapper.findAll('.campaign-label').find((l) => l.text().includes('Archer 1-1'))
    expect(label?.text()).toContain('Zip')
    wrapper.unmount()
  })

  it('pulses the icon of a pilot squawking IDENT, and shows his mode 3 code in the block', async () => {
    // GIVEN the radar on
    const scope = useCampaignScope()
    scope.available.value = true
    scope.change({ radar: true })
    await bindAs(true)

    // WHEN
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await flushPromises()

    // THEN
    expect(wrapper.findAll('.scope-contact.scope-ident')).toHaveLength(1)
    expect(wrapper.find('.scope-block-full').text()).toContain('M3 4201')
    wrapper.unmount()
  })

  it('draws the report circle of a card that shows it, and none otherwise', async () => {
    // GIVEN the radar on, a card with its circle shown
    const scope = useCampaignScope()
    scope.available.value = true
    scope.change({ radar: true })
    vi.mocked(getContactCards).mockResolvedValue([card({ report_distance: 10, show_circle: true })])
    await bindAs(true)

    // WHEN
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await flushPromises()
    const circles = () => wrapper.findAll('.leaflet-overlay-pane path[stroke-dasharray="2, 6"]')

    // THEN
    expect(circles()).toHaveLength(1)

    // WHEN the circle is hidden
    vi.mocked(getContactCards).mockResolvedValue([card({ report_distance: 10, show_circle: false })])
    await useCampaignControl().loadCards()
    await flushPromises()

    // THEN
    expect(circles()).toHaveLength(0)
    wrapper.unmount()
  })
})

// --- the zones

const ZONE = {
  id: 7,
  name: 'CAP Nord',
  shape: 'circle' as const,
  geometry: { center: [42.3, 42.4] as [number, number], radius_m: 20000 },
  created_by_nickname: 'Zip',
}
const overlays = (wrapper: ReturnType<typeof mount>) =>
  wrapper.findAll('.leaflet-control-layers-overlays label').map((l) => l.text())

describe('the zones layer', () => {
  it('shows the zones to an advanced pilot, on a layer that can be hidden', async () => {
    // GIVEN
    vi.mocked(getCampaignZones).mockResolvedValue([ZONE])
    await bindAs(false, true)

    // WHEN
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await flushPromises()

    // THEN the layer is listed, and no tool for a pilot
    expect(overlays(wrapper)).toContain('Zones de contrôle')
    expect(wrapper.text()).toContain('CAP Nord')
    expect(wrapper.find('[data-testid="zones-tool"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('does not even ask for the zones for a visitor', async () => {
    // WHEN
    await bindAs(false, false)
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await flushPromises()

    // THEN
    expect(getCampaignZones).not.toHaveBeenCalled()
    expect(overlays(wrapper)).not.toContain('Zones de contrôle')
    wrapper.unmount()
  })

  it("stacks the page's status line on top of the controller's tool, in one column at the bottom of the map", async () => {
    // GIVEN
    await bindAs(true)

    // WHEN the workspace hands its status line (the cursor coordinates) to the map
    const wrapper = mount(CampaignMap, {
      props: { sitac: LIVE },
      slots: { status: '<div data-testid="cursor-coordinates">N 36°21</div>' },
      attachTo: document.body,
    })
    await flushPromises()

    // THEN both sit in the map's bottom stack, the status line first (above), the tool below: neither positions
    // itself, so the tool's height while drawing pushes the line up instead of running under it
    const stack = wrapper.find('[data-testid="map-bottom-stack"]')
    expect(stack.classes()).toEqual(expect.arrayContaining(['absolute', 'bottom-3', 'flex', 'flex-col']))
    const children = [...stack.element.children].map((c) => (c as HTMLElement).dataset.testid)
    expect(children).toEqual(['cursor-coordinates', 'zones-tool'])
    expect(wrapper.find('[data-testid="zones-tool"]').classes()).not.toContain('absolute')
    wrapper.unmount()
  })

  it("leaves the page's status line alone at the bottom of the map for a pilot", async () => {
    // GIVEN
    await bindAs(false, true)

    // WHEN
    const wrapper = mount(CampaignMap, {
      props: { sitac: LIVE },
      slots: { status: '<div data-testid="cursor-coordinates">N 36°21</div>' },
      attachTo: document.body,
    })
    await flushPromises()

    // THEN
    const stack = wrapper.find('[data-testid="map-bottom-stack"]')
    const children = [...stack.element.children].map((c) => (c as HTMLElement).dataset.testid)
    expect(children).toEqual(['cursor-coordinates'])
    wrapper.unmount()
  })

  it('gives the tool to a controller', async () => {
    // WHEN
    await bindAs(true)
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await flushPromises()

    // THEN
    expect(wrapper.find('[data-testid="zones-tool"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('the zones tool', () => {
  function mountTool() {
    const div = document.createElement('div')
    document.body.appendChild(div)
    const map = L.map(div, { center: [42, 42], zoom: 7 })
    const wrapper = mount(CampaignZonesTool, { props: { map } })
    const click = async (lat: number, lon: number) => {
      map.fire('click', { latlng: L.latLng(lat, lon) })
      await flushPromises()
    }
    return { wrapper, click }
  }

  it('draws a circle from its centre and a point of its edge', async () => {
    // GIVEN
    await bindAs(true)
    const { wrapper, click } = mountTool()

    // WHEN
    await wrapper.find('[data-testid="zones-circle"]').trigger('click')
    await click(42, 42)
    await click(42.1, 42)
    await wrapper.find('[data-testid="zones-name"]').setValue('CAP Nord')
    await wrapper.find('[data-testid="zones-finish"]').trigger('click')
    await flushPromises()

    // THEN about 11 km (0.1° of latitude)
    const sent = vi.mocked(createCampaignZone).mock.calls[0][0]
    expect(sent).toMatchObject({ key: KEY, name: 'CAP Nord', shape: 'circle', geometry: { center: [42, 42] } })
    expect(sent.geometry.radius_m).toBeGreaterThan(11000)
    expect(sent.geometry.radius_m).toBeLessThan(11200)
  })

  it('draws a polygon once it has three corners', async () => {
    // GIVEN
    await bindAs(true)
    const { wrapper, click } = mountTool()
    await wrapper.find('[data-testid="zones-polygon"]').trigger('click')
    await click(42, 42)
    await click(42, 42.2)

    // THEN two corners are not enough
    expect(wrapper.find('[data-testid="zones-finish"]').attributes('disabled')).toBeDefined()

    // WHEN
    await click(42.2, 42.1)
    await wrapper.find('[data-testid="zones-finish"]').trigger('click')
    await flushPromises()

    // THEN
    expect(vi.mocked(createCampaignZone).mock.calls[0][0]).toMatchObject({
      shape: 'polygon',
      geometry: { points: [[42, 42], [42, 42.2], [42.2, 42.1]] },
    })
  })

  it('renames, moves and deletes the zone clicked', async () => {
    // GIVEN a selected zone
    vi.mocked(getCampaignZones).mockResolvedValue([ZONE])
    await bindAs(true)
    const control = useCampaignControl()
    control.selectedZone.value = 7
    const { wrapper, click } = mountTool()
    await flushPromises()

    // WHEN renamed
    await wrapper.find('[data-testid="zones-rename-input"]').setValue('CAP Sud')
    await wrapper.find('[data-testid="zones-rename"]').trigger('click')
    await flushPromises()

    // THEN
    expect(updateCampaignZone).toHaveBeenLastCalledWith(7, {
      key: KEY,
      name: 'CAP Sud',
      shape: 'circle',
      geometry: { center: [42.3, 42.4], radius_m: 20000 },
    })

    // WHEN moved
    await wrapper.find('[data-testid="zones-move"]').trigger('click')
    await click(43, 41)

    // THEN
    expect(updateCampaignZone).toHaveBeenLastCalledWith(7, {
      key: KEY,
      name: 'CAP Nord',
      shape: 'circle',
      geometry: { center: [43, 41], radius_m: 20000 },
    })

    // WHEN deleted
    await wrapper.find('[data-testid="zones-delete"]').trigger('click')
    await flushPromises()

    // THEN
    expect(deleteCampaignZone).toHaveBeenCalledWith(7, KEY)
  })
})

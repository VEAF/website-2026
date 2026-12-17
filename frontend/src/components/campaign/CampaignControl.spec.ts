// @vitest-environment happy-dom
// The controller's part C on the map (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 18 to 21): the IDENT highlight, the contact
// card (its fields, its circle, the respawn question), the callsign on the map, and the zones layer and tool.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import L from 'leaflet'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import CampaignZonesTool from '@/components/campaign/CampaignZonesTool.vue'
import ContactCardForm from '@/components/campaign/ContactCardForm.vue'
import ScopePanel from '@/components/campaign/ScopePanel.vue'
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
  saveContactNote,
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
      // no setting: the type's values shown in the form are not the card's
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

// --- the setting common to all the cards (VMCT FEAT-SITAC-CARD-COMMON-SETTINGS)

const NO_COMMON = { reportDistance: null, coordFormat: null, showCircle: false }
const COMMON = { reportDistance: 40, coordFormat: 'mgrs' as const, showCircle: true }

/** The settings the last save wrote: those it does not name, the backend leaves as they are. */
function settingsSent() {
  const sent = vi.mocked(saveContactCard).mock.calls.at(-1)![0]
  return Object.fromEntries(Object.entries(sent).filter(([k]) => ['report_distance', 'coord_format', 'show_circle'].includes(k)))
}

describe('the common setting in the card', () => {
  const mountForm = async (contact = VIPER) => {
    const wrapper = mount(ContactCardForm, { props: { contact } })
    await flushPromises()
    const value = (id: string) => (wrapper.find(`[data-testid="${id}"]`).element as HTMLInputElement).value
    const checked = () => (wrapper.find('[data-testid="card-circle"]').element as HTMLInputElement).checked
    const from = (id: string) => wrapper.find(`[data-testid="card-from-${id}"]`).text()
    const save = async () => {
      await wrapper.find('[data-testid="card-save"]').trigger('click')
      await flushPromises()
      return settingsSent()
    }
    return { wrapper, value, checked, from, save }
  }

  it('reaches a form already open, and a callsign saved alone leaves the card open to the next one', async () => {
    // GIVEN a form on the type's values
    await bindAs(true)
    const { wrapper, value, checked, from, save } = await mountForm()
    expect(from('distance')).toContain('selon l’avion')

    // WHEN
    useCampaignScope().change({ cards: COMMON })
    await flushPromises()

    // THEN
    expect([value('card-distance'), value('card-format'), checked()]).toEqual(['40', 'mgrs', true])
    expect(wrapper.find('[data-testid="card-position"]').text()).toBe('37T GG 36410 42601')
    expect(['distance', 'format', 'circle'].map(from)).toEqual(Array(3).fill('réglage commun'))
    await wrapper.find('[data-testid="card-free-callsign"]').setValue('Archer 1-1')
    expect(await save()).toEqual({})
  })

  it('writes the one setting changed, and names no other', async () => {
    // GIVEN a distance set by hand
    useCampaignScope().change({ cards: COMMON })
    vi.mocked(getContactCards).mockResolvedValue([card({ report_distance: 15 })])
    await bindAs(true)
    const { wrapper, value, from, save } = await mountForm()
    expect(value('card-distance')).toBe('15')
    expect(from('distance')).toContain('à la main')

    // WHEN
    await wrapper.find('[data-testid="card-format"]').setValue('dms')

    // THEN
    expect(await save()).toEqual({ coord_format: 'dms' })
  })

  it('switches the circle off on one card only', async () => {
    // GIVEN a circle the common setting shows
    useCampaignScope().change({ cards: COMMON })
    await bindAs(true)
    const { wrapper } = await mountForm()

    // WHEN
    await wrapper.find('[data-testid="card-circle"]').trigger('change')
    await flushPromises()

    // THEN « off » by hand, not « not set »
    expect(vi.mocked(saveContactCard).mock.calls[0][0].show_circle).toBe(false)
  })

  it('gives a setting back to the common one in one click, saved at once', async () => {
    // GIVEN
    useCampaignScope().change({ cards: COMMON })
    vi.mocked(getContactCards).mockResolvedValue([card({ report_distance: 15, coord_format: 'dms', show_circle: false })])
    await bindAs(true)
    const { wrapper, value } = await mountForm()
    vi.mocked(getContactCards).mockResolvedValue([card({ coord_format: 'dms', show_circle: false })])

    // WHEN
    await wrapper.find('[data-testid="card-unset-distance"]').trigger('click')
    await flushPromises()

    // THEN the two others stay set by hand
    expect(settingsSent()).toEqual({ report_distance: null })
    expect([value('card-distance'), value('card-format')]).toEqual(['40', 'dms'])
  })

  it('shows the card again when giving back, or the circle, could not be saved', async () => {
    // GIVEN a backend that refuses
    vi.mocked(getContactCards).mockResolvedValue([card({ report_distance: 15 })])
    vi.mocked(saveContactCard).mockRejectedValue(new Error('down'))
    await bindAs(true)
    const { wrapper, value, checked } = await mountForm()

    // WHEN
    await wrapper.find('[data-testid="card-unset-distance"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-testid="card-circle"]').setValue(true)
    await flushPromises()

    // THEN, and both can be tried again
    expect([value('card-distance'), checked()]).toEqual(['15', false])
    expect(wrapper.find('[data-testid="card-unset-distance"]').exists()).toBe(true)
    expect(toast.error).toHaveBeenCalledTimes(2)
    vi.mocked(saveContactCard).mockReset()
  })

  it('saves the notes being typed along with the card', async () => {
    // GIVEN a backend whose card changes with the save
    vi.mocked(getContactCards).mockResolvedValue([card({ report_distance: 15 })])
    await bindAs(true)
    const { wrapper } = await mountForm()
    await wrapper.find('[data-testid="card-notes"]').setValue('Bingo tôt')
    vi.mocked(getContactCards).mockResolvedValue([card()])

    // WHEN
    await wrapper.find('[data-testid="card-unset-distance"]').trigger('click')
    await flushPromises()

    // THEN
    expect(vi.mocked(saveContactNote).mock.calls.map((c) => c[1])).toEqual(['Bingo tôt'])
  })

  it('writes nothing to give back a value typed and not saved', async () => {
    // GIVEN
    await bindAs(true)
    const { wrapper, value } = await mountForm()
    await wrapper.find('[data-testid="card-distance"]').setValue('15')

    // WHEN
    await wrapper.find('[data-testid="card-unset-distance"]').trigger('click')
    await flushPromises()

    // THEN
    expect(saveContactCard).not.toHaveBeenCalled()
    expect(value('card-distance')).toBe('20')
  })

  it('lets the distance be cleared while another is typed; left empty, it is not set', async () => {
    // GIVEN
    vi.mocked(getContactCards).mockResolvedValue([card({ report_distance: 15 })])
    await bindAs(true)
    const { wrapper, value, save } = await mountForm()
    const input = wrapper.find('[data-testid="card-distance"]')

    // WHEN cleared, the key strokes alone
    ;(input.element as HTMLInputElement).value = ''
    await input.trigger('input')
    expect(value('card-distance')).toBe('')
    await input.trigger('change')

    // THEN
    expect(value('card-distance')).toBe('20')
    expect(await save()).toEqual({ report_distance: null })
  })

  it('reaches an aircraft that arrives later, and a pilot who spawned again', async () => {
    // GIVEN a card of the first spawn with its distance alone set by hand, taken back
    useCampaignScope().change({ cards: COMMON })
    vi.mocked(getContactCards).mockResolvedValue([
      card({ report_distance: 15, superseded: true }),
      card({ spawned_at: 900, report_distance: 15 }),
    ])
    await bindAs(true)

    // WHEN
    const back = await mountForm({ ...VIPER, spawnedAt: 900 })
    const later = await mountForm({ ...VIPER, id: 'Hawg-1-1', name: 'Maverick', type: 'F-16C_50', spawnedAt: 950 })

    // THEN
    expect([back.value('card-distance'), back.value('card-format')]).toEqual(['15', 'mgrs'])
    expect([later.value('card-distance'), later.value('card-format'), later.checked()]).toEqual(['40', 'mgrs', true])
  })
})

describe('the common setting in the radar panel', () => {
  async function mountPanel(controller = true) {
    const scope = useCampaignScope()
    scope.available.value = true
    scope.change({ radar: true })
    await bindAs(controller)
    const wrapper = mount(ScopePanel, { props: { sitac: LIVE, unit: 'nm' } })
    await flushPromises()
    return { scope, wrapper }
  }
  const tab = '[data-testid="scope-tab-cards"]'

  it('is set in one place, kept in the browser and sent to nobody', async () => {
    // GIVEN
    const { scope, wrapper } = await mountPanel()
    await wrapper.find(tab).trigger('click')

    // WHEN
    await wrapper.find('[data-testid="common-distance"]').setValue('40')
    await wrapper.find('[data-testid="common-distance"]').trigger('change')
    await wrapper.find('[data-testid="common-format"]').setValue('mgrs')
    await wrapper.find('[data-testid="common-circle"]').setValue(true)
    await flushPromises()

    // THEN a page opened again finds it, and the other controllers never hear of it
    expect(scope.settings.value.cards).toEqual(COMMON)
    resetCampaignScope()
    expect(useCampaignScope().settings.value.cards).toEqual(COMMON)
    expect(saveContactCard).not.toHaveBeenCalled()
  })

  it('goes back to the aircraft types in one click', async () => {
    // GIVEN
    const { scope, wrapper } = await mountPanel()
    await wrapper.find(tab).trigger('click')
    expect(wrapper.find('[data-testid="common-reset"]').attributes('disabled')).toBeDefined()
    scope.change({ cards: COMMON })
    await flushPromises()

    // WHEN
    await wrapper.find('[data-testid="common-reset"]').trigger('click')

    // THEN
    expect(scope.settings.value.cards).toEqual(NO_COMMON)
  })

  it('takes a whole distance from 1 to 500, and shows what it took', async () => {
    const { scope, wrapper } = await mountPanel()
    await wrapper.find(tab).trigger('click')
    const input = wrapper.find('[data-testid="common-distance"]')
    for (const [typed, kept] of [['900', 500], ['950', 500], ['12.4', 12], ['0', 1], ['', null]] as const) {
      await input.setValue(typed)
      await input.trigger('change')
      expect(scope.settings.value.cards.reportDistance).toBe(kept)
      expect((input.element as HTMLInputElement).value).toBe(kept == null ? '' : String(kept))
    }
  })

  it('is offered under the profiles that have the cards only', async () => {
    // GIVEN the tab open
    const { wrapper } = await mountPanel()
    await wrapper.find(tab).trigger('click')

    // WHEN the controller reads the map as a pilot
    await bindAs(false)

    // THEN
    expect(wrapper.find(tab).exists()).toBe(false)
    expect(wrapper.find('[data-testid="scope-cards"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="scope-contacts"], [data-testid="scope-search"]').exists()).toBe(true)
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

  describe('with the common circle', () => {
    const pilot = (name: string, coalition: string) => ({
      ...(LIVE as unknown as { players: object[] }).players[0],
      name: `${name}-unit`,
      playerName: name,
      coalition,
    })
    const live = (...players: object[]) => ({ ...LIVE, players }) as unknown as CampaignSitac
    // of the circles on the map now
    const radii = (layers: L.Circle[]) => layers.filter((c) => (c.getElement() as Element)?.isConnected).map((c) => Math.round(c.getRadius() / 1852))

    async function mountMap(sitac: CampaignSitac) {
      const drawn: L.Circle[] = []
      const circle = vi.spyOn(L, 'circle').mockImplementation((at, options) => {
        const made = new L.Circle(at, options as L.CircleOptions)
        if ((options as L.CircleOptions).dashArray === '2, 6') drawn.push(made)
        return made
      })
      const wrapper = mount(CampaignMap, { props: { sitac }, attachTo: document.body })
      await flushPromises()
      const last = async (act: () => unknown) => {
        await act()
        await flushPromises()
        return radii(drawn)
      }
      return { wrapper, last, first: radii(drawn), done: () => (wrapper.unmount(), circle.mockRestore()) }
    }
    beforeEach(() => {
      useCampaignScope().available.value = true
      useCampaignScope().change({ radar: true })
    })

    it('shows it at once on every friendly pilot, card or not, and on those that arrive', async () => {
      // GIVEN a pilot with no card, and an enemy one
      await bindAs(true)
      const { wrapper, last, first, done } = await mountMap(live(pilot('Zip', 'blue'), pilot('Ivan', 'red')))
      expect(first).toEqual([])

      // WHEN, THEN the type's distance, then the common one
      const cards = { ...NO_COMMON, showCircle: true }
      expect(await last(() => useCampaignScope().change({ cards }))).toEqual([20])
      expect(await last(() => useCampaignScope().change({ cards: { ...cards, reportDistance: 40 } }))).toEqual([40])

      // WHEN another pilot arrives
      const more = live(pilot('Zip', 'blue'), pilot('Ivan', 'red'), pilot('Maverick', 'blue'))
      expect(await last(() => wrapper.setProps({ sitac: more }))).toEqual([40, 40])
      done()
    })

    it('leaves a card its own distance, and no circle where it was switched off', async () => {
      // GIVEN
      useCampaignScope().change({ cards: COMMON })
      vi.mocked(getContactCards).mockResolvedValue([
        card({ report_distance: 15 }),
        card({ player_name: 'Maverick', show_circle: false }),
      ])
      await bindAs(true)

      // WHEN
      const { first, done } = await mountMap(live(pilot('Zip', 'blue'), pilot('Maverick', 'blue')))

      // THEN
      expect(first).toEqual([15])
      done()
    })

    it('draws a circle shown by hand at the common distance', async () => {
      useCampaignScope().change({ cards: { ...NO_COMMON, reportDistance: 40 } })
      vi.mocked(getContactCards).mockResolvedValue([card({ show_circle: true })])
      await bindAs(true)
      const { first, done } = await mountMap(live(pilot('Zip', 'blue')))
      expect(first).toEqual([40])
      done()
    })

    it('shows none where the mission is too old for a card', async () => {
      useCampaignScope().change({ cards: COMMON })
      await useCampaignControl().bind({ key: KEY, started: null, controller: true, advanced: true })
      const { first, done } = await mountMap(live(pilot('Zip', 'blue')))
      expect(first).toEqual([])
      done()
    })

    it('shows none under a profile with no card to open', async () => {
      useCampaignScope().change({ cards: COMMON })
      vi.mocked(getContactCards).mockResolvedValue([card({ show_circle: true })])
      await bindAs(false)
      const { first, done } = await mountMap(live(pilot('Zip', 'blue')))
      expect(first).toEqual([])
      done()
    })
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

// @vitest-environment happy-dom
// What the label and the sheet of an aircraft show, chosen with checkboxes (VMCT FEAT-SITAC-CARD-CONTENT): where the
// checkboxes are under each profile, each field of the sheet hidden and shown, the default, an older stored setting,
// and a save that leaves a hidden field as the card holds it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CampaignMap from '@/components/campaign/CampaignMap.vue'
import ContactCardForm from '@/components/campaign/ContactCardForm.vue'
import ScopePanel from '@/components/campaign/ScopePanel.vue'
import ScopeSettings from '@/components/campaign/ScopeSettings.vue'
import { resetCampaignControl, useCampaignControl } from '@/composables/useCampaignControl'
import { resetCampaignScope, useCampaignScope } from '@/composables/useCampaignScope'
import type { CampaignSitac } from '@/types/campaign'
import type { ContactCard } from '@/types/campaignControl'
import { PLAIN_SHEET_FIELDS, SHEET_FIELDS, type ScopeContact, type SheetField } from '@/utils/campaignScope'
import { DEFAULT_SCOPE, readScopeSettings, SCOPE_PREFS_KEY } from '@/utils/campaignScopePrefs'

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
import { getCampaignZones, getContactCards, getVeafFlights, saveContactCard, saveContactNote } from '@/api/campaignControl'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

const KEY = 'foothold'
const STARTED = 1765648800
const card = (more: Partial<ContactCard> = {}): ContactCard => ({
  player_name: 'Zip',
  spawned_at: 120,
  callsign: null,
  superseded: false,
  ...more,
})

async function bindAs(controller: boolean) {
  await useCampaignControl().bind({ key: KEY, started: STARTED, controller, advanced: true })
  await flushPromises()
}

function radarOn() {
  const scope = useCampaignScope()
  scope.available.value = true
  scope.change({ radar: true })
  return scope
}

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  resetCampaignScope()
  resetCampaignControl()
  vi.mocked(getContactCards).mockResolvedValue([])
  vi.mocked(getCampaignZones).mockResolvedValue([])
  vi.mocked(getVeafFlights).mockResolvedValue([])
})

describe('the fields of the sheet in the browser', () => {
  it('shows every field by default, also to a browser whose setting predates them', () => {
    // GIVEN a setting stored before the sheet's fields existed
    const block = { short: ['name'], full: ['name', 'fuel'] }
    store.set(SCOPE_PREFS_KEY, JSON.stringify({ vectorSeconds: 120, block }))

    // WHEN
    const read = readScopeSettings()

    // THEN nothing is hidden, and the label keeps its choice
    expect(DEFAULT_SCOPE.sheetHidden).toEqual([])
    expect(read.sheetHidden).toEqual([])
    expect(read.block).toEqual(block)
  })

  it('keeps the hidden fields after a reload, and drops what it does not know', () => {
    store.set(SCOPE_PREFS_KEY, JSON.stringify({ sheetHidden: ['weapons', 'zone', 'altitude', 3] }))
    expect(readScopeSettings().sheetHidden).toEqual(['weapons', 'zone'])
    store.set(SCOPE_PREFS_KEY, JSON.stringify({ sheetHidden: 'weapons' }))
    expect(readScopeSettings().sheetHidden).toEqual([])
  })
})

describe('where the checkboxes are', () => {
  it('in « Réglages » for a pilot: the label, and the fields of the sheet he can see', async () => {
    // GIVEN
    radarOn()
    await bindAs(false)

    // WHEN
    const wrapper = mount(ScopeSettings)

    // THEN
    expect(wrapper.find('[data-testid="scope-block-fields"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-sheet-field]').map((i) => i.attributes('data-sheet-field'))).toEqual([...PLAIN_SHEET_FIELDS])
    expect(wrapper.find('[data-testid="scope-fields-in-cards"]').exists()).toBe(false)
  })

  it('in the « Fiches » tab for a controller, and « Réglages » says where they went', async () => {
    // GIVEN
    const scope = radarOn()
    await bindAs(true)

    // WHEN
    const settings = mount(ScopeSettings)
    const panel = mount(ScopePanel, { props: { sitac: {} as CampaignSitac, unit: 'nm' } })
    await panel.find('[data-testid="scope-tab-cards"]').trigger('click')

    // THEN never in both
    expect(settings.find('[data-testid="scope-block-fields"]').exists()).toBe(false)
    expect(settings.find('[data-sheet-field]').exists()).toBe(false)
    expect(panel.find('[data-testid="scope-block-fields"]').exists()).toBe(true)
    expect(panel.findAll('[data-sheet-field]').map((i) => i.attributes('data-sheet-field'))).toEqual([...SHEET_FIELDS])
    // and the link of « Réglages » brings the open panel back to the tab
    await panel.find('[data-testid="scope-tab-contacts"]').trigger('click')
    await settings.find('[data-testid="scope-open-cards"]').trigger('click')
    await flushPromises()
    expect(panel.find('[data-testid="scope-cards"]').exists()).toBe(true)
    expect(scope.sheetSettingsRequest.value).toBe(false)
  })

  it('opens the « Fiches » tab when the panel is asked for the fields of the sheet', async () => {
    // GIVEN the request of a sheet, before the panel opens
    const scope = radarOn()
    await bindAs(true)
    scope.sheetSettingsRequest.value = true

    // WHEN
    const panel = mount(ScopePanel, { props: { sitac: {} as CampaignSitac, unit: 'nm' } })

    // THEN
    expect(panel.find('[data-testid="scope-cards"]').exists()).toBe(true)
    expect(scope.sheetSettingsRequest.value).toBe(false)
  })

  it('unticked, a field is hidden and kept so after a reload', async () => {
    radarOn()
    await bindAs(true)
    const panel = mount(ScopePanel, { props: { sitac: {} as CampaignSitac, unit: 'nm' } })
    await panel.find('[data-testid="scope-tab-cards"]').trigger('click')
    await panel.find('[data-sheet-field="weapons"]').setValue(false)
    await panel.find('[data-sheet-field="zone"]').setValue(false)
    resetCampaignScope()
    expect(useCampaignScope().settings.value.sheetHidden).toEqual(['weapons', 'zone'])
  })
})

const LIVE = {
  zones: [],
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

describe('the sheet of an aircraft', () => {
  // what each field of a sheet without a card puts there, read on the Viper's or the MiG's sheet
  const SHOWS: Record<string, [string, RegExp]> = {
    group: ['MiG-1', /Flanker CAP/],
    fuel: ['Viper-1-1', /Carburant/],
    weapons: ['Viper-1-1', /AIM-120C/],
    bullseye: ['Viper-1-1', /Bullseye|B \d{3}/],
    braa: ['Viper-1-1', /→ Su-27/],
  }

  it.each(Object.keys(SHOWS))('hides and shows the %s', async (field) => {
    // GIVEN both sheets open, a BRAA line between them
    const scope = radarOn()
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    scope.togglePin('Viper-1-1')
    scope.togglePin('MiG-1')
    scope.addBraa({ kind: 'contact', id: 'Viper-1-1' }, { kind: 'contact', id: 'MiG-1' })
    await wrapper.vm.$nextTick()
    const [id, text] = SHOWS[field]
    const sheet = () => wrapper.find(`[data-testid="scope-sheet-${id}"]`)
    expect(sheet().text()).toMatch(text)
    expect(sheet().find('[data-testid="scope-sheet-hidden"]').exists()).toBe(false)

    // WHEN hidden
    scope.change({ sheetHidden: [field as SheetField] })
    await wrapper.vm.$nextTick()

    // THEN gone, the line says some fields are hidden, and the speed and heading stay
    expect(sheet().text()).not.toMatch(text)
    expect(sheet().find('[data-testid="scope-sheet-hidden"]').exists()).toBe(true)
    expect(sheet().text()).toMatch(/090°|270°/)

    // WHEN shown again
    scope.change({ sheetHidden: [] })
    await wrapper.vm.$nextTick()
    expect(sheet().text()).toMatch(text)
    wrapper.unmount()
  })

  it('opens the setting from the line that says some fields are hidden', async () => {
    const scope = radarOn()
    scope.change({ sheetHidden: ['fuel'] })
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    scope.select('Viper-1-1')
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-testid="scope-sheet-hidden"]').trigger('click')
    expect(scope.sheetSettingsRequest.value).toBe(true)
    wrapper.unmount()
  })

  it('says nothing of a hidden card field on a sheet that has no card', async () => {
    const scope = radarOn()
    scope.change({ sheetHidden: ['mission', 'notes'] })
    const wrapper = mount(CampaignMap, { props: { sitac: LIVE }, attachTo: document.body })
    await wrapper.vm.$nextTick()
    scope.select('MiG-1')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-testid="scope-sheet-MiG-1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="scope-sheet-hidden"]').exists()).toBe(false)
    wrapper.unmount()
  })
})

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
  iff: { mode3: '4201', ident: false },
}

describe('the contact card on the sheet', () => {
  const CARD_FIELDS: Record<string, string> = {
    transponder: 'card-transponder',
    position: 'card-position',
    mission: 'card-mission',
    zone: 'card-zone',
    report: 'card-distance',
    notes: 'card-notes',
  }

  it.each(Object.keys(CARD_FIELDS))('hides and shows the %s', async (field) => {
    await bindAs(true)
    const testid = `[data-testid="${CARD_FIELDS[field]}"]`
    const shown = mount(ContactCardForm, { props: { contact: VIPER, hidden: new Set<SheetField>() } })
    const hidden = mount(ContactCardForm, { props: { contact: VIPER, hidden: new Set([field as SheetField]) } })
    await flushPromises()
    expect(shown.find(testid).exists()).toBe(true)
    expect(hidden.find(testid).exists()).toBe(false)
    // the callsign always stays
    expect(hidden.find('[data-testid="card-free-callsign"]').exists()).toBe(true)
  })

  it('hides the three report settings together', async () => {
    await bindAs(true)
    const wrapper = mount(ContactCardForm, { props: { contact: VIPER, hidden: new Set<SheetField>(['report']) } })
    await flushPromises()
    for (const id of ['card-distance', 'card-format', 'card-circle']) expect(wrapper.find(`[data-testid="${id}"]`).exists()).toBe(false)
  })

  it('saves with a hidden mission, zone and note, and leaves the three as the card holds them', async () => {
    // GIVEN a card another controller filled
    vi.mocked(getContactCards).mockResolvedValue([card({ mission: 'CAP', zone: 'Nord', note: 'Bingo tôt', report_distance: 15 })])
    await bindAs(true)
    const wrapper = mount(ContactCardForm, { props: { contact: VIPER, hidden: new Set<SheetField>(['mission', 'zone', 'notes']) } })
    await flushPromises()

    // WHEN this one saves a callsign
    await wrapper.find('[data-testid="card-free-callsign"]').setValue('Enfield 1-1')
    await wrapper.find('[data-testid="card-save"]').trigger('click')
    await flushPromises()

    // THEN the hidden fields are left out, which the site keeps as they are, and no note is written
    const sent = vi.mocked(saveContactCard).mock.calls[0][0]
    expect(sent.callsign).toBe('Enfield 1-1')
    expect('mission' in sent).toBe(false)
    expect('zone' in sent).toBe(false)
    expect(saveContactNote).not.toHaveBeenCalled()
  })

  it('leaves the report settings out when they are hidden', async () => {
    vi.mocked(getContactCards).mockResolvedValue([card({ report_distance: 15 })])
    await bindAs(true)
    const wrapper = mount(ContactCardForm, { props: { contact: VIPER, hidden: new Set<SheetField>(['report']) } })
    await flushPromises()
    await wrapper.find('[data-testid="card-save"]').trigger('click')
    await flushPromises()
    const sent = vi.mocked(saveContactCard).mock.calls[0][0]
    expect(['report_distance', 'coord_format', 'show_circle'].filter((k) => k in sent)).toEqual([])
    expect(sent.mission).toBeNull()
  })
})

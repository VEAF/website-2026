// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { setCampaignLocale } from '@/composables/useCampaignMessages'
import { buildMapModel } from '@/utils/campaign'
import { MARKPOINTS_KEY, PREFS_KEY } from '@/utils/campaignPrefs'
import type { CampaignData, CampaignSitac, LatLon } from '@/types/campaign'
import realFull from '@/utils/fixtures/northern-syria-full.json'
import { getDcsBotServer } from '@/api/servers'
import { resetCampaignScope, useCampaignScope } from '@/composables/useCampaignScope'
import { resetCampaignControl, useCampaignControl } from '@/composables/useCampaignControl'
import { SHEET_FIELDS } from '@/utils/campaignScope'

// the radio tool shows for the users the radio is open to: none here
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ canSendRadio: false }) }))
// the weather panel reads the server's weather from the bot
vi.mock('@/api/servers', () => ({
  getDcsBotServer: vi.fn(async () => ({ server: { weather: { wind_speed: 12, wind_direction: 270, pressure: 760 } } })),
}))

// a controller's profile reads the cards, zones, notes and flights of the campaign: none here
vi.mock('@/api/campaignControl', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/campaignControl')>()),
  getContactCards: vi.fn(async () => []),
  getCampaignZones: vi.fn(async () => []),
  getMapNotes: vi.fn(async () => ({ notes: [] })),
  getVeafFlights: vi.fn(async () => []),
}))

// Node's own (empty) `localStorage` global shadows the DOM one here: a plain in-memory one instead
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

const DATA = realFull as unknown as CampaignData
const SITAC = DATA.sitac as CampaignSitac

// the map draws nothing here: it only hands the clicks back, as the real one does, and shows the workspace's status
// line in its bottom stack
const MapStub = {
  name: 'CampaignMap',
  props: ['sitac', 'fullscreen', 'tool', 'rulerPoints', 'markpoints', 'coordFormat', 'unit'],
  emits: ['cursor', 'mapClick', 'markpointClick'],
  methods: { focus: vi.fn() },
  template: '<div class="map-stub"><div data-testid="map-bottom-stack"><slot name="status" /></div></div>',
}

async function mountWorkspace(data: CampaignData = DATA, wide = true) {
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(`/campaign/${encodeURIComponent(data.key)}/fullscreen`)
  const now = Date.now()
  const wrapper = mount(CampaignWorkspace, {
    props: {
      data,
      sitac: data.sitac as CampaignSitac,
      model: buildMapModel(data.sitac),
      fetchedAt: now,
      nextRefreshAt: now + 30_000,
      wide,
    },
    global: { plugins: [router], stubs: { CampaignMap: MapStub } },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
type Wrapper = Awaited<ReturnType<typeof mountWorkspace>>
const map = (w: Wrapper) => w.findComponent({ name: 'CampaignMap' })
const click = async (w: Wrapper, pos: LatLon) => {
  map(w).vm.$emit('mapClick', pos)
  await flushPromises()
}

describe('CampaignWorkspace', () => {
  let wrapper: Wrapper | null = null
  beforeEach(() => store.clear())
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    setCampaignLocale('fr')
  })

  it('goes back to the list of the campaigns', async () => {
    wrapper = await mountWorkspace()

    expect(wrapper.find('[data-testid="back-to-list"]').attributes('href')).toBe('/campaign')
  })

  it('lets its top bar wrap rather than cut its controls off, and keeps room for the campaign name', async () => {
    // GIVEN the workspace at the width of a page, where the bar is 1 248 px at most whatever the window: a game
    // master's bar was cut after « Mai » of its profile at 1 560 px (measured 2026-12-14, 1 659 px of controls)
    wrapper = await mountWorkspace(DATA, false)
    const bar = wrapper.find('[data-testid="campaign-bar"]')

    // THEN it wraps at every width, with no fixed height and no breakpoint that forbids it, and the workspace's
    // `overflow-hidden` has nothing left to cut
    expect(bar.classes()).toContain('flex-wrap')
    expect(bar.classes().filter((c) => /nowrap|^(\w+:)?h-\d/.test(c))).toEqual([])
    bar.findAll('div').forEach((div) => expect(div.classes().filter((c) => c.includes('nowrap') && c.includes('flex'))).toEqual([]))
    // the campaign's name gives way before it reaches nothing
    expect(wrapper.find('[data-testid="campaign-name"]').classes()).toContain('min-w-32')
  })

  it("shows a control's word by the bar's room, not by the window's width", async () => {
    // GIVEN
    wrapper = await mountWorkspace(DATA, false)

    // THEN the view's word is a `.bar-label` (shown only on the whole page of a very wide screen), and no word of
    // the bar is shown by a window breakpoint, which says nothing of the bar at the width of a page
    expect(wrapper.find('[data-testid="view-level"] .bar-label').exists()).toBe(true)
    const header = wrapper.find('[data-testid="campaign-bar"]').html()
    expect(header).not.toMatch(/\b(sm|md|lg|xl|2xl):(inline|not-sr-only)\b/)
  })

  it.each([
    [false, 'page', '/fullscreen', 'Agrandir', 'fa-expand', 'h-[75vh]'],
    [true, 'wide', '', 'Réduire', 'fa-compress', 'h-full'],
  ] as const)('switches size in the same tab (wide: %s)', async (wide, size, suffix, title, icon, height) => {
    // GIVEN the workspace at one of its two sizes
    wrapper = await mountWorkspace(DATA, wide)

    // THEN the toggle is a link of this app to the other size, never a new tab
    const root = wrapper.find('[data-testid="campaign-workspace"]')
    expect(root.attributes('data-size')).toBe(size)
    expect(root.classes()).toContain(height)
    const toggle = wrapper.find('[data-testid="toggle-wide"]')
    expect(decodeURIComponent(toggle.attributes('href')!)).toBe(`/campaign/${DATA.key}${suffix}`)
    expect(toggle.attributes('target')).toBeUndefined()
    expect(toggle.attributes('title')).toContain(title)
    expect(toggle.find('i').classes()).toContain(icon)
  })

  it.each([
    ['register', 'Inscrivez-vous sur le site'],
    ['join', 'Rejoignez la VEAF'],
  ] as const)('tells a visitor the way in (%s)', async (join, words) => {
    wrapper = await mountWorkspace({ ...DATA, view: 'public', join } as CampaignData)

    expect(wrapper.find('[data-testid="join-hint"]').text()).toContain(words)
  })

  it('shows no invitation to whoever acts on the campaign', async () => {
    wrapper = await mountWorkspace({ ...DATA, join: null } as CampaignData)

    expect(wrapper.find('[data-testid="join-hint"]').exists()).toBe(false)
  })

  it.each([
    ['public', 'Vue publique', 'vue publique, la carte et les objectifs'],
    ['advanced', 'Vue pilote', 'vue pilote, les unités'],
    ['full', 'Vue maître de jeu', 'vue maître de jeu, toutes les informations de la campagne'],
  ] as const)('labels the %s level as a label with its explanation, not a button', async (view, label, hint) => {
    wrapper = await mountWorkspace({ ...DATA, view } as CampaignData)

    const badge = wrapper.find('[data-testid="view-level"]')
    expect(badge.element.tagName).toBe('SPAN')
    expect(badge.classes()).not.toContain('hidden') // shown at every width (the words go screen-reader-only on a phone)
    expect(badge.find('i').classes()).toContain('fa-eye')
    expect(badge.find('.fa-lock').exists()).toBe(false)
    expect(badge.text()).toContain(label)
    const tip = wrapper.find('[data-testid="view-level-hint"]')
    expect(tip.attributes('role')).toBe('tooltip')
    expect(badge.attributes('aria-describedby')).toBe(tip.attributes('id'))
    expect(tip.text()).toContain('Ce que vous voyez : ' + hint)
  })

  it('shows each side\'s ground and air stocks, « Sol » and « Air » on hover', async () => {
    const sitac = { ...SITAC, sides: { blue: { credits: 1915, resources: 600, air: 300 }, red: { resources: 250 } } }
    wrapper = await mountWorkspace({ ...DATA, sitac } as CampaignData)

    const ground = wrapper.findAll('[data-testid="side-stock-ground"]')
    const air = wrapper.findAll('[data-testid="side-stock-air"]')
    expect(ground.map((s) => s.text())).toEqual(['600', '250'])
    expect(ground[0].attributes('title')).toBe('Sol')
    // a side the block gives no air stock (an older mission) shows none
    expect(air.map((s) => s.text())).toEqual(['300'])
    expect(air[0].attributes('title')).toBe('Air')
    expect(air[0].find('.fa-plane').exists()).toBe(true)
  })

  it('explains the level in English too', async () => {
    setCampaignLocale('en')
    wrapper = await mountWorkspace({ ...DATA, view: 'full' } as CampaignData)

    expect(wrapper.find('[data-testid="view-level-hint"]').text()).toContain('What you see: game master view')
  })

  it('opens one panel at a time from the rail, and closes it on a second click', async () => {
    wrapper = await mountWorkspace()
    expect(wrapper.find('aside').exists()).toBe(false)

    await wrapper.find('[data-testid="rail-pilots"]').trigger('click')
    expect(wrapper.find('[data-testid="drawer-pilots"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="success-board"]').exists()).toBe(true)

    await wrapper.find('[data-testid="rail-objectives"]').trigger('click')
    expect(wrapper.find('[data-testid="drawer-pilots"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="drawer-objectives"]').exists()).toBe(true)

    await wrapper.find('[data-testid="rail-objectives"]').trigger('click')
    expect(wrapper.find('aside').exists()).toBe(false)
  })

  it("offers every view the weather panel, which reads the sitac's mission weather alone", async () => {
    const weather = { wind_from_mag: 270, wind_kt: 12, wind_mps: 6, clouds: { coverage: 'FEW', base_ft: 3000 } }
    wrapper = await mountWorkspace({ ...DATA, view: 'public', sitac: { ...SITAC, weather } } as CampaignData)
    await wrapper.find('[data-testid="rail-weather"]').trigger('click')
    await flushPromises()
    const text = wrapper.find('[data-testid="drawer-weather"]').text()
    expect(text).toContain('270°M / 12 kt (6 m/s)')
    expect(text).toContain('FEW 3000 ft MSL')
    expect(vi.mocked(getDcsBotServer)).not.toHaveBeenCalled()
  })

  it('gives a public view no supply panel, and a game master one', async () => {
    const supply = { blue: { stock: 10, routes: [], deliveries: [] } }
    wrapper = await mountWorkspace({ ...DATA, view: 'public', sitac: { ...SITAC, supply } } as CampaignData)
    expect(wrapper.find('[data-testid="rail-supply"]').exists()).toBe(false)
    wrapper.unmount()

    wrapper = await mountWorkspace({ ...DATA, sitac: { ...SITAC, supply } } as CampaignData)
    expect(wrapper.find('[data-testid="rail-supply"]').exists()).toBe(true)
  })

  it('measures with the ruler: each click adds a point, Escape leaves the tool and keeps the measure', async () => {
    wrapper = await mountWorkspace()
    await wrapper.find('[data-testid="tool-ruler"]').trigger('click')
    expect(map(wrapper).props('tool')).toBe('ruler')

    await click(wrapper, [36.0, 37.0])
    await click(wrapper, [36.5, 37.5])
    expect(map(wrapper).props('rulerPoints')).toEqual([
      [36.0, 37.0],
      [36.5, 37.5],
    ])
    expect(wrapper.findAll('[data-testid="ruler-leg"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="ruler-total"]').text()).toContain('NM')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(map(wrapper).props('tool')).toBeNull()
    expect(wrapper.find('[data-testid="ruler-readout"]').exists()).toBe(true)

    // the ruler taken again starts a new measure
    await wrapper.find('[data-testid="tool-ruler"]').trigger('click')
    expect(map(wrapper).props('rulerPoints')).toEqual([])
    await click(wrapper, [35.0, 36.0])
    expect(map(wrapper).props('rulerPoints')).toEqual([[35.0, 36.0]])

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    await wrapper.find('[data-testid="ruler-clear"]').trigger('click')
    expect(wrapper.find('[data-testid="ruler-readout"]').exists()).toBe(false)
  })

  it('leaves a map click alone when no tool is on', async () => {
    wrapper = await mountWorkspace()

    await click(wrapper, [36.0, 37.0])
    expect(map(wrapper).props('rulerPoints')).toEqual([])
    expect(map(wrapper).props('markpoints')).toEqual([])
  })

  it('drops a markpoint, keeps it in the browser for this campaign, and opens its panel', async () => {
    wrapper = await mountWorkspace()
    await wrapper.find('[data-testid="tool-markpoint"]').trigger('click')

    await click(wrapper, [36.2, 37.1])
    // a visitor's markpoint does not ask DCS: the site's own coordinates (FEAT-CAMPAIGN-SITAC-ELEVATION)
    const placed = { lat: 36.2, lon: 37.1, label: 'Repère 1', source: 'site' }
    expect(map(wrapper).props('markpoints')).toEqual([placed])
    expect(map(wrapper).props('tool')).toBeNull() // one click, one markpoint
    expect(wrapper.find('[data-testid="drawer-markpoints"]').exists()).toBe(true)
    expect(JSON.parse(store.get(MARKPOINTS_KEY)!)[DATA.key]).toEqual([placed])

    // a new tab reads them back
    wrapper.unmount()
    wrapper = await mountWorkspace()
    expect(map(wrapper).props('markpoints')).toHaveLength(1)
  })

  it('drops the highlight when a markpoint is removed, so it never lands on another one', async () => {
    wrapper = await mountWorkspace()
    for (const pos of [[36.0, 37.0], [36.1, 37.1]] as LatLon[]) {
      await wrapper.find('[data-testid="tool-markpoint"]').trigger('click')
      await click(wrapper, pos)
    }
    expect(wrapper.findAll('[data-testid="markpoint-item"]')).toHaveLength(2)
    expect(wrapper.findAll('[data-testid="markpoint-item"]')[1].classes()).toContain('border-purple-400')

    await wrapper.findAll('[data-testid="markpoint-remove"]')[0].trigger('click')
    expect(wrapper.findAll('[data-testid="markpoint-item"]')).toHaveLength(1)
    expect(wrapper.findAll('[data-testid="markpoint-item"]')[0].classes()).not.toContain('border-purple-400')
  })

  it('opens « Réglages » for a sheet that asks for its hidden fields, to whom has no « Fiches » tab', async () => {
    // GIVEN no controller's profile
    wrapper = await mountWorkspace()
    expect(wrapper.find('[data-testid="map-settings"]').exists()).toBe(false)

    // WHEN a sheet's « some fields are hidden » line is clicked
    useCampaignScope().sheetSettingsRequest.value = true
    await flushPromises()

    // THEN
    expect(wrapper.find('[data-testid="map-settings"]').exists()).toBe(true)
    expect(useCampaignScope().sheetSettingsRequest.value).toBe(false)
  })

  it('sends a controller whose radar is off to the fields in « Réglages », never to the absent « Fiches » tab', async () => {
    // GIVEN a controller's profile, real time on, the radar off: the map offers no Radar panel, so no « Fiches » tab
    resetCampaignScope()
    resetCampaignControl()
    const scope = useCampaignScope()
    scope.available.value = true
    scope.change({ radar: false })
    await useCampaignControl().bind({ key: DATA.key, started: 1765648800, controller: true, advanced: true })
    try {
      wrapper = await mountWorkspace()
      expect(wrapper.find('[data-testid="rail-scope"]').exists()).toBe(false)

      // WHEN « Réglages » opens
      await wrapper.find('[data-testid="tool-settings"]').trigger('click')

      // THEN no link to the tab (it did nothing, 2026-12-18), and every field of the controller's sheet is here
      expect(wrapper.find('[data-testid="scope-open-cards"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="scope-block-fields"]').exists()).toBe(true)
      const fields = wrapper.findAll('[data-testid="map-settings"] [data-sheet-field]').map((i) => i.attributes('data-sheet-field'))
      expect(fields).toEqual([...SHEET_FIELDS])

      // WHEN the radar comes on: the tab exists, « Réglages » links to it, and the link opens it
      scope.change({ radar: true })
      await flushPromises()
      expect(wrapper.find('[data-testid="map-settings"] [data-sheet-field]').exists()).toBe(false)
      await wrapper.find('[data-testid="scope-open-cards"]').trigger('click')
      await flushPromises()

      // THEN
      expect(wrapper.find('[data-testid="drawer-scope"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="scope-cards"]').exists()).toBe(true)
      expect(scope.sheetSettingsRequest.value).toBe(false)
    } finally {
      await useCampaignControl().bind(null)
      resetCampaignScope()
      resetCampaignControl()
    }
  })

  it('keeps the settings in the browser and hands the format and unit to the map', async () => {
    wrapper = await mountWorkspace()
    await wrapper.find('[data-testid="tool-settings"]').trigger('click')

    await wrapper.find('[data-format="ddm"]').trigger('change')
    await wrapper.find('[data-unit="km"]').trigger('click')
    expect(map(wrapper).props('coordFormat')).toBe('ddm')
    expect(map(wrapper).props('unit')).toBe('km')
    expect(JSON.parse(store.get(PREFS_KEY)!)).toMatchObject({ coordFormat: 'ddm', unit: 'km' })
  })

  it('shows the point under the cursor in the chosen format', async () => {
    wrapper = await mountWorkspace()
    map(wrapper).vm.$emit('cursor', [36.1898, 37.1628])
    await flushPromises()

    expect(wrapper.find('[data-testid="cursor-coordinates"]').text()).toContain('N 36°11')
  })

  it("hands the point under the cursor to the map's bottom stack, not to a place of its own", async () => {
    // GIVEN the map stacks its bottom centre: the status line on top of the controllers' zones tool
    wrapper = await mountWorkspace()

    // WHEN
    const bar = wrapper.find('[data-testid="cursor-coordinates"]')

    // THEN the bar is in the map's stack and positions nothing itself: placed on its own at the bottom centre, it sat
    // on the zones tool's title and buttons
    expect(bar.element.closest('[data-testid="map-bottom-stack"]')).not.toBeNull()
    expect(bar.classes()).not.toContain('absolute')
  })

  it('switches the page to English and remembers it', async () => {
    wrapper = await mountWorkspace()
    expect(wrapper.find('[data-testid="rail-pilots"]').text()).toBe('Pilotes')

    await wrapper.find('[data-testid="language-select"]').setValue('en')
    expect(wrapper.find('[data-testid="rail-pilots"]').text()).toBe('Pilots')
    expect(JSON.parse(store.get(PREFS_KEY)!)).toMatchObject({ locale: 'en' })
  })

  it('asks for a refresh from the freshness widget', async () => {
    wrapper = await mountWorkspace()

    await wrapper.find('[data-testid="freshness-widget"]').trigger('click')
    expect(wrapper.emitted('refresh')).toHaveLength(1)
  })

  it('asks the password managers to ignore every field it shows', async () => {
    // GIVEN the workspace with its settings open and a markpoint in its panel
    wrapper = await mountWorkspace()
    await wrapper.find('[data-testid="tool-markpoint"]').trigger('click')
    await click(wrapper, [36.2, 37.1])
    await wrapper.find('[data-testid="tool-settings"]').trigger('click')

    // WHEN its fields are read THEN each one carries the ignore attributes
    const fields = wrapper.findAll('input, select, textarea')
    expect(fields.length).toBeGreaterThanOrEqual(5) // language, 3 coordinate formats, speed, markpoint name
    for (const field of fields) {
      expect(field.attributes('data-1p-ignore'), field.html()).toBe('')
      expect(field.attributes('autocomplete'), field.html()).toBe('off')
    }
  })

  it('shows the time to the next refresh as a ring animated by CSS, restarted at each refresh', async () => {
    // GIVEN the workspace, its next refresh in 30 s
    wrapper = await mountWorkspace()
    const ring = () => wrapper!.find('[data-testid="freshness-countdown"] .refresh-ring')
    const first = ring().element
    expect(parseInt((first as SVGElement).style.animationDuration)).toBeGreaterThan(29_000)

    // WHEN a refresh plans the next one THEN the ring is a new element (its animation starts again) for 30 s
    await wrapper.setProps({ nextRefreshAt: Date.now() + 30_000 })
    expect(ring().element).not.toBe(first)
    expect(parseInt((ring().element as SVGElement).style.animationDuration)).toBeGreaterThan(29_000)
    // and no text counts the seconds down: the widget says the age of the data, nothing else
    expect(wrapper.find('[data-testid="freshness-widget"]').text()).toBe(wrapper.find('[data-testid="freshness-age"]').text())
  })

  it('reads the age of the data again every 10 s, not every second', async () => {
    vi.useFakeTimers()
    try {
      // GIVEN data 4 s old when it arrived
      wrapper = await mountWorkspace({ ...DATA, age_seconds: 4 })
      const age = () => wrapper!.find('[data-testid="freshness-age"]').text()
      expect(age()).toBe('il y a 4 s')

      // WHEN 9 s pass THEN nothing changed on screen; at 10 s the age moves on
      await vi.advanceTimersByTimeAsync(9_000)
      expect(age()).toBe('il y a 4 s')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(age()).toBe('il y a 14 s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a place in the toolbar for the real-time switch', async () => {
    wrapper = await mountWorkspace()

    expect(wrapper.find('[data-testid="toolbar-realtime-slot"]').exists()).toBe(true)
  })
})

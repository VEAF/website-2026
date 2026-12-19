// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignScope } from '@/composables/useCampaignScope'
import CampaignMapView from '@/views/CampaignMapView.vue'
import type { CampaignData, CampaignLive } from '@/types/campaign'

vi.mock('@/api/campaign', () => ({ getCampaign: vi.fn(), openCampaignLease: vi.fn(), getCampaignLive: vi.fn() }))
// the recording's panel asks its own status: not recorded here
vi.mock('@/api/sitacRecording', () => ({ getRecordingStatus: vi.fn(async () => ({ available: false })) }))
// the radio tool shows for the users the radio is open to: none here
const auth = vi.hoisted(() => ({ canSendRadio: false, user: null as { roles: string[] } | null }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
import { getCampaign, getCampaignLive, openCampaignLease } from '@/api/campaign'

// Node's own (empty) `localStorage` global shadows the DOM one here: a plain in-memory one instead
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

const KEY = 'foothold2_server@Bouclier de l_Oronte'

const DATA: CampaignData = {
  key: KEY,
  server_name: 'VEAF - Foothold 2',
  campaign: 'Bouclier',
  theatre: 'Syria',
  kind: 'veaf',
  view: 'advanced',
  updated_at: '2026-12-05T10:00:00+00:00',
  age_seconds: 42,
  stale: false,
  server_status: 'Running',
  sitac: {
    zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }],
    supply: { blue: { stock: 10, routes: [], deliveries: [] } },
  },
} as CampaignData

type Mounted = Awaited<ReturnType<typeof mountAt>>

// The supply is a side panel of the full-screen page: open it from the rail and read its side titles
// ([] when the view offers no supply panel).
async function supplySides(wrapper: Mounted): Promise<string[]> {
  const rail = wrapper.find('[data-testid="rail-supply"]')
  if (!rail.exists()) return []
  if (!wrapper.find('[data-testid="drawer-supply"]').exists()) await rail.trigger('click')
  return wrapper.findAll('[data-testid="supply-side"] h3').map((h) => h.text())
}

async function mountAt(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(path)
  const route = router.currentRoute.value
  const props = route.name === 'campaign-fullscreen' ? { campaignKey: KEY, wide: true } : { campaignKey: KEY }
  const wrapper = mount(CampaignMapView, {
    props,
    global: {
      plugins: [router],
      stubs: {
        // same props as the real component (a bare `fullscreen` attribute is a boolean true)
        CampaignMap: {
          name: 'CampaignMap',
          props: { sitac: Object, fullscreen: Boolean },
          template: '<div class="map-stub" />',
        },
      },
    },
  })
  await flushPromises()
  return wrapper
}

describe('CampaignMapView', () => {
  beforeEach(() => {
    store.clear()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.mocked(getCampaign).mockResolvedValue(DATA)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(getCampaign).mockReset()
  })

  it.each([
    ['', 'page', '/fullscreen'],
    ['/fullscreen', 'wide', ''],
  ])('shows the same workspace at "%s", at its size, with the toggle to the other size in the same tab', async (suffix, size, other) => {
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}${suffix}`)
    await wrapper.find('[data-testid="profile-select"]').setValue('advanced') // every load opens on Public

    expect(wrapper.find('[data-testid="campaign-workspace"]').attributes('data-size')).toBe(size)
    const map = wrapper.findComponent({ name: 'CampaignMap' })
    expect(map.props('sitac')).toEqual(DATA.sitac)
    expect(map.props('fullscreen')).toBe(true) // the map fills the workspace at both sizes
    // the same tools and panels at both sizes (the old compact page and its button are gone)
    expect(wrapper.find('[data-testid="tool-ruler"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="rail-supply"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="drawer-supply"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="open-fullscreen"]').exists()).toBe(false)
    expect(wrapper.find('h1').exists()).toBe(false)
    const toggle = wrapper.find('[data-testid="toggle-wide"]')
    expect(toggle.attributes('href')).toBe(`/campaign/foothold2_server@Bouclier%20de%20l_Oronte${other}`)
    expect(toggle.attributes('target')).toBeUndefined()
  })

  it('keeps the workspace (open panel, tool) when switching size: one view for both routes', async () => {
    // GIVEN the page at page width, through the router, a panel open and the ruler on
    const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
    await router.push(`/campaign/${encodeURIComponent(KEY)}`)
    const Root = { template: '<RouterView />' }
    const wrapper = mount(Root, {
      global: {
        plugins: [router],
        stubs: { CampaignMap: { name: 'CampaignMap', props: { sitac: Object, fullscreen: Boolean }, template: '<div />' } },
      },
    })
    await flushPromises()
    await wrapper.find('[data-testid="rail-objectives"]').trigger('click')
    await wrapper.find('[data-testid="tool-ruler"]').trigger('click')

    // WHEN the toggle widens the page
    await router.push(wrapper.find('[data-testid="toggle-wide"]').attributes('href')!)
    await flushPromises()

    // THEN the same workspace is now wide, the panel and the tool kept, the data not fetched again
    expect(wrapper.find('[data-testid="campaign-workspace"]').attributes('data-size')).toBe('wide')
    expect(wrapper.find('[data-testid="drawer-objectives"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="tool-ruler"]').attributes('aria-pressed')).toBe('true')
    expect(getCampaign).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('asks the backend with the key only, and refreshes like the page', async () => {
    await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)
    expect(getCampaign).toHaveBeenCalledTimes(1)
    expect(vi.mocked(getCampaign).mock.calls[0]).toEqual([KEY])

    vi.advanceTimersByTime(30_000)
    await flushPromises()
    expect(getCampaign).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['public', 'Vue publique'],
    ['advanced', 'Vue pilote'],
    ['full', 'Vue maître de jeu'],
  ] as const)('labels the level the server returned (%s), once', async (view, label) => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, view })
    for (const path of [`/campaign/${encodeURIComponent(KEY)}`, `/campaign/${encodeURIComponent(KEY)}/fullscreen`]) {
      const wrapper = await mountAt(path)

      expect(wrapper.find('[data-testid="view-level"]').text()).toContain(label)
      // the label alone says it: no second copy at the end of the bar (where a visitor has no profile menu)
      expect(wrapper.text().split(label)).toHaveLength(2)
      wrapper.unmount()
    }
  })

  it('labels the level on the normal page too', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, view: 'public' })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}`)

    expect(wrapper.find('[data-testid="view-level"]').text()).toContain('Vue publique')
  })

  it('says the data is frozen on the full-screen map, like the page', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, stale: true, age_seconds: 600 })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)

    expect(wrapper.find('[data-testid="freshness"]').text()).toContain('Données figées')
    expect(wrapper.find('[data-testid="freshness"]').text()).toContain('10 min')
  })

  it('says the server is paused, not that the data is frozen, on the page and the full-screen map', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, stale: true, age_seconds: 7200, server_status: 'Paused' })
    for (const path of [`/campaign/${encodeURIComponent(KEY)}`, `/campaign/${encodeURIComponent(KEY)}/fullscreen`]) {
      const wrapper = await mountAt(path)
      const text = wrapper.find('[data-testid="freshness"]').text()

      expect(text).toContain('Serveur en pause')
      expect(text).toContain("dès qu'un joueur se connecte")
      expect(text).toContain('dernière sauvegarde')
      expect(text).not.toContain('Données figées')
      wrapper.unmount()
    }
  })

  it('keeps the frozen-data line for a running server with an old save', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, stale: true, age_seconds: 7200, server_status: 'Running' })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}`)

    expect(wrapper.find('[data-testid="freshness"]').text()).toContain('Données figées')
  })

  it('keeps the last map and says the refresh failed on the full-screen map', async () => {
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)
    expect(wrapper.find('[data-testid="refresh-error"]').exists()).toBe(false)

    vi.mocked(getCampaign).mockRejectedValue(new Error('network'))
    vi.advanceTimersByTime(30_000)
    await flushPromises()

    expect(wrapper.findComponent({ name: 'CampaignMap' }).exists()).toBe(true)
    expect(wrapper.find('[data-testid="refresh-error"]').text()).toContain('Le bot DCS a renvoyé une erreur.')
    expect(wrapper.find('[data-testid="refresh-error"]').text()).toContain('Sauvegarde du')
  })

  it("labels the panels own side and enemy from player_side", async () => {
    vi.mocked(getCampaign).mockResolvedValue({
      ...DATA,
      view: 'full',
      sitac: {
        player_side: 'red',
        zones: DATA.sitac.zones,
        sides: { blue: { resources: 10 }, red: { resources: 20 } },
        supply: { blue: { stock: 1 }, red: { stock: 2 } },
      },
    })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)
    // the enemy's side only shows once the game master previews with the game master profile
    await wrapper.find('[data-testid="profile-select"]').setValue('full')

    expect(await supplySides(wrapper)).toEqual(['Ravitaillement de votre camp (Rouge)', 'Ravitaillement ennemi (Bleu)'])
    const stock = wrapper.findAll('[data-testid="side-stock"]').map((s) => s.text())
    expect(stock[0]).toContain('Votre camp')
    expect(stock[0]).toContain('20')
    expect(stock[1]).toContain('Ennemi')
  })

  it('reads a block with no player_side as blue', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, sitac: { ...DATA.sitac, sides: { blue: { resources: 10 } } } })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)
    await wrapper.find('[data-testid="profile-select"]').setValue('advanced') // every load opens on Public

    expect(await supplySides(wrapper)).toEqual(['Ravitaillement de votre camp (Bleu)'])
    expect(wrapper.find('[data-testid="side-stock"]').text()).toContain('Votre camp')
  })
})

describe('CampaignMapView profile preview', () => {
  const FULL_SITAC = {
    player_side: 'blue',
    zones: [{ name: 'Minakh', lat: 36.5, lon: 36.9 }],
    sides: { blue: { credits: 100, resources: 50 }, red: { credits: 200, resources: 80 } },
    units: [
      { side: 'blue', kind: 'convoy', type: 'M-939', group: 'mine', lat: 36.1, lon: 36.2, detected: true },
      { side: 'red', kind: 'sam', type: 'SA-6', group: 'seen', lat: 36.3, lon: 36.4, detected: true },
      { side: 'red', kind: 'sam', type: 'SA-6', group: 'hidden', lat: 36.3, lon: 36.4, detected: false },
    ],
    supply: {
      blue: { stock: 10, routes: [], deliveries: [] },
      red: { stock: 20, per_hour: 3, routes: [{ zone: 'Tabqa', source: 'B' }], deliveries: [] },
    },
  }
  const gm = { ...DATA, view: 'full', sitac: FULL_SITAC } as unknown as CampaignData
  const PATH = `/campaign/${encodeURIComponent(KEY)}`
  const FULLSCREEN = `${PATH}/fullscreen`
  type Wrapper = Mounted
  const groups = (w: Wrapper) =>
    ((w.findComponent({ name: 'CampaignMap' }).props('sitac') as NonNullable<CampaignData['sitac']>).units ?? []).map(
      (u) => u.group ?? u.group_id,
    )
  const options = (w: Wrapper) => w.findAll('[data-testid="profile-select"] option').map((o) => o.attributes('value'))
  // the capabilities sit in a floating panel, opened from the bar's sliders icon
  const openCustomize = async (w: Wrapper) => {
    const toggle = w.find('[data-testid="customize-toggle"]')
    if (toggle.exists() && !w.find('[data-testid="customize"]').exists()) await toggle.trigger('click')
  }
  const boxes = async (w: Wrapper) => {
    await openCustomize(w)
    return w.findAll('[data-testid="customize"] input[type="checkbox"]').map((b) => b.attributes('data-capability'))
  }
  const capability = async (w: Wrapper, c: string) => {
    await openCustomize(w)
    return w.find(`[data-capability="${c}"]`)
  }

  beforeEach(() => {
    store.clear()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.mocked(getCampaign).mockResolvedValue(gm)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(getCampaign).mockReset()
  })

  it('opens on Maître de jeu for a game master, nothing else switched on', async () => {
    const wrapper = await mountAt(PATH)

    expect((wrapper.find('[data-testid="profile-select"]').element as HTMLSelectElement).value).toBe('full')
    expect(groups(wrapper)).toEqual(['mine', 'seen', 'hidden'])
    expect(await boxes(wrapper)).toHaveLength(6)
  })

  it('shows a game master on Public what a visitor sees, the level line keeping the real level', async () => {
    const wrapper = await mountAt(PATH)
    await wrapper.find('[data-testid="profile-select"]').setValue('public')

    expect(groups(wrapper)).toEqual([])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="view-level"]').text()).toContain('Vue maître de jeu')
    expect(options(wrapper)).toEqual(['public', 'advanced', 'controller', 'full'])
    expect(await boxes(wrapper)).toEqual([])
  })

  it('shows what a standard pilot sees with the Pilote profile', async () => {
    const wrapper = await mountAt(FULLSCREEN)

    await wrapper.find('[data-testid="profile-select"]').setValue('advanced')
    expect(groups(wrapper)).toEqual(['mine', 'seen'])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(await supplySides(wrapper)).toHaveLength(1)
    expect(await boxes(wrapper)).toEqual(['ownUnits', 'enemyDetectedUnits', 'ownSupply'])
  })

  it('shows everything with the game master profile picked again, whose six capabilities start ticked', async () => {
    const wrapper = await mountAt(FULLSCREEN)

    await wrapper.find('[data-testid="profile-select"]').setValue('public')
    await wrapper.find('[data-testid="profile-select"]').setValue('full')
    expect(groups(wrapper)).toEqual(['mine', 'seen', 'hidden'])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(2)
    expect(await supplySides(wrapper)).toHaveLength(2)
    expect(await boxes(wrapper)).toHaveLength(6)
    const checked = wrapper
      .findAll('[data-testid="customize"] input[type="checkbox"]')
      .filter((b) => (b.element as HTMLInputElement).checked)
    expect(checked).toHaveLength(6)
  })

  it('shows what a visitor would see with the Public profile', async () => {
    const wrapper = await mountAt(FULLSCREEN)

    await wrapper.find('[data-testid="profile-select"]').setValue('public')
    expect(groups(wrapper)).toEqual([])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(await supplySides(wrapper)).toEqual([])
    expect(wrapper.find('[data-testid="rail-supply"]').exists()).toBe(false)
    expect(await boxes(wrapper)).toEqual([])
  })

  it('opens the customisation in a floating panel from an icon of the bar, closed again by Escape', async () => {
    // GIVEN a game master on the game master profile: the capabilities are behind the sliders icon
    const wrapper = await mountAt(PATH)
    await wrapper.find('[data-testid="profile-select"]').setValue('full')
    const toggle = wrapper.find('[data-testid="customize-toggle"]')
    expect(wrapper.find('[data-testid="customize"]').exists()).toBe(false)

    // WHEN the icon is clicked THEN the panel shows its six boxes
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.findAll('[data-testid="customize"] input[type="checkbox"]')).toHaveLength(6)

    // WHEN Escape is pressed THEN it closes
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('[data-testid="customize"]').exists()).toBe(false)
  })

  it('removes exactly the capability that is unticked', async () => {
    const wrapper = await mountAt(FULLSCREEN)
    await wrapper.find('[data-testid="profile-select"]').setValue('full')

    await (await capability(wrapper, 'enemyResources')).setValue(false)
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(groups(wrapper)).toEqual(['mine', 'seen', 'hidden'])
    expect(await supplySides(wrapper)).toHaveLength(2)

    await (await capability(wrapper, 'enemyHiddenUnits')).setValue(false)
    expect(groups(wrapper)).toEqual(['mine', 'seen'])
  })

  it('keeps the profile and the unticked capabilities across the 30 s refresh', async () => {
    const wrapper = await mountAt(PATH)
    await wrapper.find('[data-testid="profile-select"]').setValue('full')
    await (await capability(wrapper, 'enemyHiddenUnits')).setValue(false)

    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
    expect(vi.mocked(getCampaign).mock.calls.length).toBeGreaterThan(1)
    expect(groups(wrapper)).toEqual(['mine', 'seen'])
    expect((wrapper.find('[data-testid="profile-select"]').element as HTMLSelectElement).value).toBe('full')
    expect(((await capability(wrapper, 'enemyHiddenUnits')).element as HTMLInputElement).checked).toBe(false)
  })

  it('opens on Public again at every page load for a visitor and a pilot, whatever was chosen before', async () => {
    for (const view of ['public', 'advanced']) {
      vi.mocked(getCampaign).mockResolvedValue({ ...gm, view } as CampaignData)
      const first = await mountAt(PATH)
      if (view !== 'public') await first.find('[data-testid="profile-select"]').setValue(view)
      first.unmount()

      for (const path of [PATH, `${PATH}/fullscreen`]) {
        const reloaded = await mountAt(path)
        // (a visitor has no selector: the block is the server's, already public)
        if (view !== 'public')
          expect(groups(reloaded)).toEqual([])
        if (view !== 'public')
          expect((reloaded.find('[data-testid="profile-select"]').element as HTMLSelectElement).value).toBe('public')
        reloaded.unmount()
      }
    }
    expect(store.size).toBe(0) // nothing about the profile was written in the browser
  })

  it('lets an advanced pilot choose Public or Advanced pilot, never Game master', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...gm, view: 'advanced' } as CampaignData)
    const wrapper = await mountAt(PATH)

    expect(options(wrapper)).toEqual(['public', 'advanced'])
    expect(groups(wrapper)).toEqual([])
    await wrapper.find('[data-testid="profile-select"]').setValue('advanced')
    expect(groups(wrapper)).toEqual(['mine', 'seen'])
  })

  it('gives a visitor no selector and no menu', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, view: 'public' } as CampaignData)
    const wrapper = await mountAt(PATH)

    expect(wrapper.find('[data-testid="profile-select"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="customize"]').exists()).toBe(false)
  })

  it('has the same selector and menu on the full-screen tab', async () => {
    const wrapper = await mountAt(`${PATH}/fullscreen`)

    expect(options(wrapper)).toEqual(['public', 'advanced', 'controller', 'full'])
    await wrapper.find('[data-testid="profile-select"]').setValue('full')
    expect(groups(wrapper)).toEqual(['mine', 'seen', 'hidden'])
  })
})

describe('CampaignMapView real time', () => {
  const gm = {
    ...DATA,
    view: 'full',
    realtime: true,
    sitac: {
      zones: DATA.sitac.zones,
      units: [{ side: 'red', kind: 'sam', group: 'saved', lat: 36, lon: 37, detected: true }],
    },
  } as unknown as CampaignData
  const PATH = `/campaign/${encodeURIComponent(KEY)}`
  const groups = (w: Mounted) =>
    ((w.findComponent({ name: 'CampaignMap' }).props('sitac') as CampaignData['sitac']).units ?? []).map((u) => u.group ?? u.group_id)

  beforeEach(() => {
    store.clear()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.mocked(getCampaign).mockResolvedValue(gm)
    vi.mocked(openCampaignLease).mockResolvedValue(undefined)
    vi.mocked(getCampaignLive).mockResolvedValue({
      key: KEY,
      lease_seconds_left: 60,
      players: [],
      players_age_seconds: 0.5,
      units: [{ name: 'u1', side: 'red', kind: 'sam', group: 'live', lat: 36.2, lon: 37.2, detected: true }],
      units_age_seconds: 1,
      units_pass: 1,
      refresh: { seq: 0, age_seconds: null, captures: [] },
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(getCampaign).mockReset()
    vi.mocked(openCampaignLease).mockReset()
    vi.mocked(getCampaignLive).mockReset()
  })

  it.each(['public', 'advanced'])('offers no switch to the %s view without real time', async (view) => {
    vi.mocked(getCampaign).mockResolvedValue({ ...gm, view, realtime: false } as CampaignData)
    const wrapper = await mountAt(PATH)

    expect(wrapper.find('[data-testid="realtime-toggle"]').exists()).toBe(false)
  })

  it("gives the controller the switch on the advanced view, and the live units on his map once on", async () => {
    // GIVEN the controller's map: the advanced view, real time allowed, with the advanced pilot profile
    vi.mocked(getCampaign).mockResolvedValue({ ...gm, view: 'advanced' } as CampaignData)
    const wrapper = await mountAt(PATH)
    await wrapper.find('[data-testid="profile-select"]').setValue('advanced')
    expect(groups(wrapper)).toEqual(['saved'])

    // WHEN the switch goes on
    await wrapper.find('[data-testid="realtime-toggle"]').trigger('click')
    await flushPromises()

    // THEN the live units (the bot's advanced cut) replace the saved ones
    expect(openCampaignLease).toHaveBeenCalledWith(KEY)
    expect(groups(wrapper)).toEqual(['live'])
    wrapper.unmount()
  })

  it("puts the game master's switch in the workspace toolbar, and the live units on the map once on", async () => {
    // GIVEN the game master's map, with the game master profile
    const wrapper = await mountAt(`${PATH}/fullscreen`)
    await wrapper.find('[data-testid="profile-select"]').setValue('full')
    const slot = wrapper.find('[data-testid="toolbar-realtime-slot"]')
    expect(slot.find('[data-testid="realtime-toggle"]').exists()).toBe(true)
    expect(groups(wrapper)).toEqual(['saved'])

    // WHEN the switch goes on
    await slot.find('[data-testid="realtime-toggle"]').trigger('click')
    await flushPromises()

    // THEN the lease is open and the live units replace the saved ones
    expect(openCampaignLease).toHaveBeenCalledWith(KEY)
    expect(wrapper.find('[data-testid="realtime-toggle"]').attributes('aria-pressed')).toBe('true')
    expect(groups(wrapper)).toEqual(['live'])

    // and switched off, the saved units come back
    await wrapper.find('[data-testid="realtime-toggle"]').trigger('click')
    expect(groups(wrapper)).toEqual(['saved'])
    wrapper.unmount()
  })

  it("switches real time on by itself on a server's live map, with no save history and the run's start from the feed", async () => {
    // GIVEN a server's live map, for the game master
    const SERVER_KEY = 'server:VEAF - Open Training'
    store.clear()
    vi.mocked(getCampaign).mockResolvedValue({
      ...gm,
      key: SERVER_KEY,
      kind: 'server',
      sitac: { theatre: 'Caucasus', player_side: 'blue', live_only: true, zones: [] },
    } as unknown as CampaignData)
    vi.mocked(getCampaignLive).mockResolvedValue({
      ...(await getCampaignLive(KEY)),
      started: 1765000000,
      received: true,
    })

    // WHEN
    const wrapper = mount(CampaignMapView, {
      props: { campaignKey: SERVER_KEY },
      global: {
        plugins: [createRouter({ history: createMemoryHistory(), routes: campaignRoutes })],
        stubs: { CampaignMap: { name: 'CampaignMap', props: { sitac: Object }, template: '<div />' } },
      },
    })
    await flushPromises()

    // THEN
    expect(openCampaignLease).toHaveBeenCalledWith(SERVER_KEY)
    expect(wrapper.find('[data-testid="realtime-toggle"]').attributes('aria-pressed')).toBe('true')
    expect(groups(wrapper)).toEqual(['live'])
    expect((wrapper.findComponent({ name: 'CampaignMap' }).props('sitac') as CampaignData['sitac']).started).toBe(1765000000)
    expect(wrapper.find('[data-testid="save-history-link"]').exists()).toBe(false)
    wrapper.unmount()
  })

  describe("the side of a server's map", () => {
    const SERVER_KEY = 'server:VEAF - Open Training'
    const mountServer = async (view: string, playerSide = 'blue') => {
      vi.mocked(getCampaign).mockResolvedValue({
        ...gm,
        key: SERVER_KEY,
        view,
        kind: 'server',
        sitac: { theatre: 'Caucasus', player_side: playerSide, live_only: true, zones: [] },
      } as unknown as CampaignData)
      const wrapper = mount(CampaignMapView, {
        props: { campaignKey: SERVER_KEY },
        global: {
          plugins: [createRouter({ history: createMemoryHistory(), routes: campaignRoutes })],
          stubs: { CampaignMap: { name: 'CampaignMap', props: { sitac: Object, ownSideOnly: Boolean }, template: '<div />' } },
        },
      })
      await flushPromises()
      return wrapper
    }
    const shown = (w: Awaited<ReturnType<typeof mountServer>>) =>
      w.findComponent({ name: 'CampaignMap' }).props() as { sitac: CampaignData['sitac']; ownSideOnly: boolean }
    afterEach(() => {
      auth.user = null
    })

    it('offers the controller both sides, blue first, and reads the one he picks', async () => {
      // GIVEN
      auth.user = { roles: ['ROLE_CAMPAIGN_CONTROLLER'] }
      const wrapper = await mountServer('advanced')
      expect(getCampaignLive).toHaveBeenLastCalledWith(SERVER_KEY, 'blue')
      expect(shown(wrapper).ownSideOnly).toBe(true)

      // WHEN
      await wrapper.find('[data-testid="side-select"]').setValue('red')
      await flushPromises()

      // THEN
      expect(getCampaignLive).toHaveBeenLastCalledWith(SERVER_KEY, 'red')
      expect(shown(wrapper).sitac!.player_side).toBe('red')
      wrapper.unmount()
    })

    it("drops the other side's picture that arrives after the change", async () => {
      // GIVEN a blue answer still on its way
      auth.user = { roles: ['ROLE_CAMPAIGN_CONTROLLER'] }
      const wrapper = await mountServer('advanced')
      const live = await getCampaignLive(SERVER_KEY)
      let late: (l: typeof live) => void = () => {}
      vi.mocked(getCampaignLive).mockReturnValue(new Promise((resolve) => (late = resolve)))
      await vi.advanceTimersByTimeAsync(5000)

      // WHEN red is picked, then blue's answer lands
      await wrapper.find('[data-testid="side-select"]').setValue('red')
      late({ ...live, units: [{ ...live.units[0], group: undefined, group_id: 'blue picture' }] })
      await flushPromises()

      // THEN
      expect(groups(wrapper)).not.toContain('blue picture')
      wrapper.unmount()
    })

    it("follows the players' side when the server runs a campaign", async () => {
      auth.user = { roles: ['ROLE_CAMPAIGN_CONTROLLER'] }
      const wrapper = await mountServer('advanced')
      const live = await getCampaignLive(SERVER_KEY)
      vi.mocked(getCampaignLive).mockResolvedValue({ ...live, side: 'blue' })
      await wrapper.find('[data-testid="side-select"]').setValue('red')
      await flushPromises()
      expect((wrapper.find('[data-testid="side-select"]').element as HTMLSelectElement).value).toBe('blue')
      expect(shown(wrapper).sitac!.player_side).toBe('blue')
      wrapper.unmount()
    })

    it('tells a pilot the side of his slot, with no choice, and asks for none', async () => {
      // GIVEN a pilot in a red slot, as the backend says from the start
      auth.user = { roles: ['ROLE_USER'] }
      vi.mocked(getCampaignLive).mockResolvedValue({ ...(await getCampaignLive(SERVER_KEY)), side: 'red' })

      // WHEN
      const wrapper = await mountServer('advanced', 'red')

      // THEN
      expect(wrapper.find('[data-testid="side-select"]').exists()).toBe(false)
      expect(getCampaignLive).toHaveBeenLastCalledWith(SERVER_KEY, null)
      expect(wrapper.find('[data-testid="side-shown"]').text()).toContain('Rouge')
      expect(shown(wrapper).sitac!.player_side).toBe('red')
      expect(useCampaignControl().binding.value?.side).toBe('red')
      wrapper.unmount()
    })

    it("follows a pilot's slot change at the next live read, and keeps nothing of the side left", async () => {
      // GIVEN a pilot in a blue slot, with a contact selected, pinned and measured on the radar
      auth.user = { roles: ['ROLE_USER'] }
      const live = await getCampaignLive(SERVER_KEY)
      vi.mocked(getCampaignLive).mockResolvedValue({ ...live, side: 'blue' })
      const wrapper = await mountServer('advanced')
      const scope = useCampaignScope()
      scope.select('a')
      scope.togglePin('a')
      scope.addBraa({ kind: 'point', pos: [1, 1] } as never, { kind: 'point', pos: [2, 2] } as never)
      expect(useCampaignControl().binding.value?.side).toBe('blue')

      // WHEN he takes a red slot
      vi.mocked(getCampaignLive).mockResolvedValue({ ...live, side: 'red', units: [{ ...live.units[0], group: 'red picture' }] })
      await vi.advanceTimersByTimeAsync(1000)
      await flushPromises()

      // THEN the units, the notes and the zones are red's, and the radar is empty-handed
      expect(groups(wrapper)).toEqual(['red picture'])
      expect(shown(wrapper).sitac!.player_side).toBe('red')
      expect(useCampaignControl().binding.value?.side).toBe('red')
      expect([scope.selected.value, scope.pinned.value, scope.braaLines.value]).toEqual([null, [], []])
      expect(wrapper.find('[data-testid="side-shown"]').text()).toContain('Rouge')
      wrapper.unmount()
    })

    it("follows a pilot's slot with the real time off, when the notes are refused", async () => {
      // GIVEN a pilot in a blue slot who switched the real time off
      auth.user = { roles: ['ROLE_USER'] }
      const wrapper = await mountServer('advanced')
      await wrapper.find('[data-testid="realtime-toggle"]').trigger('click')
      vi.mocked(getCampaign).mockClear()
      const answer = { ...(await getCampaign(SERVER_KEY)) }
      vi.mocked(getCampaign).mockResolvedValue({ ...answer, sitac: { ...answer.sitac, player_side: 'red' } } as CampaignData)

      // WHEN the backend refuses him blue's notes
      useCampaignControl().sideRefused.value++
      await flushPromises()

      // THEN
      expect(useCampaignControl().binding.value?.side).toBe('red')
      wrapper.unmount()
    })

    it('keeps the side of a pilot when the backend cannot say it', async () => {
      // GIVEN a red pilot with the real time off
      auth.user = { roles: ['ROLE_USER'] }
      const wrapper = await mountServer('advanced')
      await wrapper.find('[data-testid="realtime-toggle"]').trigger('click')
      const answer = { ...(await getCampaign(SERVER_KEY)) }
      const reload = async (player_side?: string) => {
        vi.mocked(getCampaign).mockResolvedValue({ ...answer, sitac: { ...answer.sitac, player_side } } as CampaignData)
        await vi.advanceTimersByTimeAsync(30_000)
        await flushPromises()
      }
      await reload('red')
      expect(useCampaignControl().binding.value?.side).toBe('red')

      // WHEN the bot fails: the block names no side
      await reload(undefined)

      // THEN
      expect(useCampaignControl().binding.value?.side).toBe('red')
      wrapper.unmount()
    })

    it('shows the game master what the chosen side sees, until he ticks the undetected enemies', async () => {
      // GIVEN a blue and a red unit, none seen by the other side
      auth.user = { roles: ['ROLE_CAMPAIGN_GAMEMASTER'] }
      const live = await getCampaignLive(SERVER_KEY)
      const unit = live.units[0]
      vi.mocked(getCampaignLive).mockImplementation(async (_key, side) => ({
        ...live,
        units: ['blue', 'red'].map((s) => ({ ...unit, side: s, group: s, detected: s === side })),
      }))
      const wrapper = await mountServer('full')
      const sides = () => shown(wrapper).sitac!.units!.filter((u) => u.kind !== 'aircraft').map((u) => u.side)
      expect(sides()).toEqual(['blue'])

      // WHEN
      await wrapper.find('[data-testid="side-select"]').setValue('red')
      await flushPromises()

      // THEN
      expect(sides()).toEqual(['red'])
      await wrapper.find('[data-testid="customize-toggle"]').trigger('click')
      await wrapper.find('[data-capability="enemyHiddenUnits"]').setValue(true)
      expect(sides()).toEqual(['blue', 'red'])
      wrapper.unmount()
    })

    it('keeps the theatre of the notes while the server has no mission, until it loads another one', async () => {
      // GIVEN a server's map on Syria
      auth.user = { roles: ['ROLE_CAMPAIGN_CONTROLLER'] }
      const wrapper = await mountServer('advanced')
      const control = useCampaignControl()
      expect(control.binding.value?.theatre).toBe('Syria')
      const answer = await getCampaign(SERVER_KEY)
      const reload = async (theatre: string | null) => {
        vi.mocked(getCampaign).mockResolvedValue({ ...answer, theatre, sitac: { ...answer.sitac, theatre: theatre ?? undefined } })
        await vi.advanceTimersByTimeAsync(30_000)
        await flushPromises()
      }

      // WHEN the bot gives no mission: the server stops, or restarts
      await reload(null)

      // THEN
      expect(control.binding.value?.theatre).toBe('Syria')
      await reload('Caucasus')
      expect(control.binding.value?.theatre).toBe('Caucasus')
      wrapper.unmount()
    })

    it("gives the map the bullseye and the weapons of the side worked, and both to the game master", async () => {
      // GIVEN a mission outside a campaign that sends them (VMCT FEAT-SITAC-LIVE-GAPS)
      auth.user = { roles: ['ROLE_CAMPAIGN_GAMEMASTER'] }
      const live = await getCampaignLive(SERVER_KEY)
      const weapon = (id: number, side: string) => ({ id, side, category: 'missile', latitude: 36, longitude: 37 })
      vi.mocked(getCampaignLive).mockResolvedValue({
        ...live,
        bullseye: { blue: { latitude: 36, longitude: 37 }, red: { latitude: 35, longitude: 38 } },
        weapons: [weapon(1, 'blue'), weapon(2, 'red')],
      } as CampaignLive)
      const wrapper = await mountServer('full')
      const told = () => {
        const { bullseye, weapons } = shown(wrapper).sitac!
        return [Object.keys(bullseye ?? {}), weapons?.map((w) => w.id)]
      }
      expect(told()).toEqual([['blue', 'red'], [1, 2]])

      // WHEN / THEN
      await wrapper.find('[data-testid="profile-select"]').setValue('controller')
      expect(told()).toEqual([['blue'], [1]])
      await wrapper.find('[data-testid="side-select"]').setValue('red')
      await flushPromises()
      expect(told()).toEqual([['red'], [2]])
      wrapper.unmount()
    })

    it("shows the game master's Pilote and Public profiles no more of a pilot than they receive", async () => {
      // GIVEN a blue and a red pilot, with all the game master's view carries
      auth.user = { roles: ['ROLE_CAMPAIGN_GAMEMASTER'] }
      const live = await getCampaignLive(SERVER_KEY)
      const pilot = (coalition: string) => ({
        playerName: coalition, coalition, latitude: 36, longitude: 37, fuel: 0.4, weapons: [{ name: 'R-27R', count: 2, kind: 'missile' }], iff: { mode3: '4201' },
      })
      vi.mocked(getCampaignLive).mockResolvedValue({ ...live, players: [pilot('blue'), pilot('red')] })
      const wrapper = await mountServer('full')
      const told = () =>
        Object.fromEntries(
          shown(wrapper).sitac!.players!.map((p) => [p.coalition, ['fuel', 'weapons', 'iff'].filter((k) => k in p)]),
        )
      expect(told()).toEqual({ blue: ['fuel', 'weapons', 'iff'], red: ['fuel', 'weapons', 'iff'] })

      // WHEN / THEN
      await wrapper.find('[data-testid="profile-select"]').setValue('advanced')
      expect(told()).toEqual({ blue: ['fuel', 'weapons', 'iff'], red: [] })
      // the side is chosen under Contrôleur or Maître de jeu, and Pilote shows the one chosen
      await wrapper.find('[data-testid="profile-select"]').setValue('controller')
      await wrapper.find('[data-testid="side-select"]').setValue('red')
      await wrapper.find('[data-testid="profile-select"]').setValue('advanced')
      await flushPromises()
      expect(told()).toEqual({ blue: [], red: ['fuel', 'weapons', 'iff'] })
      await wrapper.find('[data-testid="profile-select"]').setValue('public')
      expect(told()).toEqual({ blue: [], red: [] })
      wrapper.unmount()
    })

    it("starts on the user's own level, and shows him another one", async () => {
      auth.user = { roles: ['ROLE_CAMPAIGN_GAMEMASTER'] }
      const wrapper = await mountServer('full')
      expect((wrapper.find('[data-testid="profile-select"]').element as HTMLSelectElement).value).toBe('full')
      expect(shown(wrapper).ownSideOnly).toBe(false)
      await wrapper.find('[data-testid="profile-select"]').setValue('advanced')
      expect(shown(wrapper).ownSideOnly).toBe(true)
      wrapper.unmount()
    })
  })

  describe("the controller's profile", () => {
    const options = (w: Page) => w.findAll('[data-testid="profile-select"] option').map((o) => o.attributes('value'))
    const CONTROLLER = ['ROLE_CAMPAIGN_CONTROLLER']
    const GAMEMASTER = ['ROLE_CAMPAIGN_GAMEMASTER']
    const SERVER_KEY = 'server:VEAF - Open Training'
    const open = async (roles: string[], view: string, server = false) => {
      auth.user = { roles }
      vi.mocked(getCampaign).mockResolvedValue({
        ...gm,
        view,
        ...(server
          ? { key: SERVER_KEY, kind: 'server', sitac: { theatre: 'Syria', player_side: 'blue', live_only: true, zones: [] } }
          : {}),
      } as unknown as CampaignData)
      const wrapper = mount(CampaignMapView, {
        props: { campaignKey: server ? SERVER_KEY : KEY },
        global: {
          plugins: [createRouter({ history: createMemoryHistory(), routes: campaignRoutes })],
          stubs: {
            CampaignMap: {
              name: 'CampaignMap',
              props: { sitac: Object, ownSideOnly: Boolean, controllerLayers: Boolean },
              template: '<div />',
            },
          },
        },
      })
      await flushPromises()
      return wrapper
    }
    type Page = Awaited<ReturnType<typeof open>>
    const profileOf = (w: Page) => (w.find('[data-testid="profile-select"]').element as HTMLSelectElement).value
    const pick = async (w: Page, profile: string) => {
      await w.find('[data-testid="profile-select"]').setValue(profile)
      await flushPromises()
    }
    const pressed = (w: Page, button: string) => w.find(`[data-testid="${button}"]`).attributes('aria-pressed')
    const layersOf = (w: Page) => w.findComponent({ name: 'CampaignMap' }).props('controllerLayers')
    const tools = () => useCampaignControl().binding.value?.controller

    beforeEach(() => store.clear())
    afterEach(() => {
      auth.user = null
    })

    it("opens a controller's campaign on it: real time and radar on, his layers, his tools", async () => {
      const wrapper = await open(CONTROLLER, 'advanced')
      expect(profileOf(wrapper)).toBe('controller')
      expect(openCampaignLease).toHaveBeenCalledWith(KEY)
      expect(pressed(wrapper, 'realtime-toggle')).toBe('true')
      expect(pressed(wrapper, 'radar-toggle')).toBe('true')
      expect(layersOf(wrapper)).toBe(true)
      expect(tools()).toBe(true)
      // the airfields of his side only, as a pilot
      expect(wrapper.findComponent({ name: 'CampaignMap' }).props('ownSideOnly')).toBe(true)
      wrapper.unmount()
    })

    it('takes the tools, the radar and the layers away under Pilote, for a controller and a game master', async () => {
      for (const [roles, view] of [[CONTROLLER, 'advanced'], [GAMEMASTER, 'full']] as const) {
        store.clear()
        const wrapper = await open(roles as string[], view, true)
        await pick(wrapper, 'controller')
        expect([tools(), layersOf(wrapper), wrapper.find('[data-testid="side-select"]').exists()]).toEqual([true, true, true])
        await wrapper.find('[data-testid="side-select"]').setValue('red')
        await pick(wrapper, 'advanced')
        expect([tools(), layersOf(wrapper), wrapper.find('[data-testid="side-select"]').exists()]).toEqual([false, false, false])
        expect(pressed(wrapper, 'radar-toggle')).toBe('false')
        // the side he worked for stays, told and no longer offered
        expect(wrapper.find('[data-testid="side-shown"]').text()).toContain('Rouge')
        expect(useCampaignControl().binding.value?.side).toBe('red')
        wrapper.unmount()
      }
    })

    it('gives the game master his tools under Contrôleur and Maître de jeu only', async () => {
      const wrapper = await open(GAMEMASTER, 'full')
      const read: Record<string, unknown> = {}
      for (const profile of options(wrapper)) {
        await pick(wrapper, profile!)
        read[profile!] = tools()
      }
      expect(read).toEqual({ public: false, advanced: false, controller: true, full: true })
      wrapper.unmount()
    })

    it('opens on Maître de jeu again after a preview, its real time and radar as they were', async () => {
      const first = await open(GAMEMASTER, 'full')
      await pick(first, 'advanced')
      first.unmount()
      vi.mocked(openCampaignLease).mockClear()
      const second = await open([...GAMEMASTER, ...CONTROLLER], 'full')
      expect(profileOf(second)).toBe('full')
      expect([tools(), layersOf(second), pressed(second, 'realtime-toggle')]).toEqual([true, false, 'false'])
      expect(openCampaignLease).not.toHaveBeenCalled()
      second.unmount()
    })

    it('shows the game master a true preview: no save history under Pilote nor Contrôleur', async () => {
      const wrapper = await open(GAMEMASTER, 'full')
      const history = () => wrapper.find('[data-testid="save-history-link"]').exists()
      for (const [profile, shown] of [['advanced', false], ['controller', false], ['full', true], ['public', true]] as const) {
        await pick(wrapper, profile)
        expect([profile, history()]).toEqual([profile, shown])
      }
      wrapper.unmount()
    })

    it('switches real time on once: the reader who switches it off keeps it off', async () => {
      const wrapper = await open(GAMEMASTER, 'full')
      expect(pressed(wrapper, 'realtime-toggle')).toBe('false')
      await pick(wrapper, 'controller')
      expect(pressed(wrapper, 'realtime-toggle')).toBe('true')
      await wrapper.find('[data-testid="realtime-toggle"]').trigger('click')
      await pick(wrapper, 'advanced')
      await pick(wrapper, 'controller')
      expect(pressed(wrapper, 'realtime-toggle')).toBe('false')
      wrapper.unmount()
    })

    it('leaves real time off while the server of the campaign is stopped', async () => {
      const answer = { ...gm, view: 'advanced', server_status: 'Stopped' } as CampaignData
      auth.user = { roles: CONTROLLER }
      vi.mocked(getCampaign).mockResolvedValue(answer)
      const wrapper = await mountAt(PATH)
      expect(wrapper.find('[data-testid="realtime-toggle"]').attributes('aria-pressed')).toBe('false')
      vi.mocked(getCampaign).mockResolvedValue({ ...answer, server_status: 'Running' })
      await vi.advanceTimersByTimeAsync(30_000)
      await flushPromises()
      expect(wrapper.find('[data-testid="realtime-toggle"]').attributes('aria-pressed')).toBe('true')
      wrapper.unmount()
    })

    it('opens on the profile the controller picked last time', async () => {
      const first = await open(CONTROLLER, 'advanced')
      await pick(first, 'advanced')
      first.unmount()
      vi.mocked(openCampaignLease).mockClear()
      const second = await open(CONTROLLER, 'advanced')
      expect(profileOf(second)).toBe('advanced')
      expect(openCampaignLease).not.toHaveBeenCalled()
      expect(tools()).toBe(false)
      second.unmount()
    })

    it('changes nothing for a pilot', async () => {
      const wrapper = await open(['ROLE_USER'], 'advanced')
      expect(options(wrapper)).toEqual(['public', 'advanced'])
      expect(profileOf(wrapper)).toBe('public')
      expect(tools()).toBe(false)
      expect(pressed(wrapper, 'realtime-toggle')).toBe('false')
      wrapper.unmount()
    })
  })

  it('says when the mission sends no live feed', async () => {
    // GIVEN a mission that sent nothing a few seconds into the lease
    vi.mocked(getCampaignLive).mockResolvedValue({
      key: KEY,
      lease_seconds_left: 50,
      players: [],
      players_age_seconds: null,
      units: [],
      units_age_seconds: null,
      units_pass: null,
      refresh: { seq: 0, age_seconds: null, captures: [] },
      received: false,
    })
    const wrapper = await mountAt(PATH)

    // WHEN
    await wrapper.find('[data-testid="realtime-toggle"]').trigger('click')
    await flushPromises()

    // THEN
    expect(wrapper.find('[data-testid="realtime-no-feed"]').exists()).toBe(true)

    // and a renewed lease (its seconds back at 60) keeps it
    vi.mocked(getCampaignLive).mockResolvedValue({ ...(await getCampaignLive(KEY)), lease_seconds_left: 60 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.find('[data-testid="realtime-no-feed"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('blames no script while the server is paused: its timers are stopped', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...gm, server_status: 'Paused' } as CampaignData)
    vi.mocked(getCampaignLive).mockResolvedValue({
      key: KEY,
      lease_seconds_left: 50,
      players: [],
      players_age_seconds: null,
      units: [],
      units_age_seconds: null,
      units_pass: null,
      refresh: { seq: 0, age_seconds: null, captures: [] },
      received: false,
    })
    const wrapper = await mountAt(PATH)

    await wrapper.find('[data-testid="realtime-toggle"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="realtime-no-feed"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('says why the switch went off', async () => {
    vi.mocked(openCampaignLease).mockRejectedValue(
      Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data: { detail: { reason: 'server_not_running' } } } }),
    )
    const wrapper = await mountAt(PATH)

    await wrapper.find('[data-testid="realtime-toggle"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="realtime-error"]').text()).toBe("Temps réel : Le serveur n'est pas lancé.")
    expect(wrapper.find('[data-testid="realtime-toggle"]').attributes('aria-pressed')).toBe('false')
    wrapper.unmount()
  })
})

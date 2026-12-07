// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import CampaignMapView from '@/views/CampaignMapView.vue'
import type { CampaignData } from '@/types/campaign'

vi.mock('@/api/campaign', () => ({ getCampaign: vi.fn() }))
import { getCampaign } from '@/api/campaign'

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
  const props = route.name === 'campaign-fullscreen' ? { campaignKey: KEY, fullscreen: true } : { campaignKey: KEY }
  const wrapper = mount(CampaignMapView, {
    props,
    global: {
      plugins: [router],
      stubs: {
        // same props as the real component (a bare `fullscreen` attribute is a boolean true)
        CampaignMap: {
          name: 'CampaignMap',
          props: { sitac: Object, fullscreen: Boolean, fullscreenHref: String },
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

  it('offers the full-screen map of the same campaign in a new tab, and keeps the page compact', async () => {
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}`)
    await wrapper.find('[data-testid="profile-select"]').setValue('advanced') // every load opens on Public

    const href = '/campaign/foothold2_server@Bouclier%20de%20l_Oronte/fullscreen'
    const map = wrapper.findComponent({ name: 'CampaignMap' })
    expect(map.props('fullscreenHref')).toBe(href)
    expect(map.props('fullscreen')).toBeFalsy()
    const button = wrapper.find('[data-testid="open-fullscreen"]')
    expect(button.attributes('href')).toBe(href)
    expect(button.attributes('target')).toBe('_blank')
    // the lists moved to the panels of the full-screen page
    expect(wrapper.find('[data-testid="panel-supply"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="rail-supply"]').exists()).toBe(false)
  })

  it('renders the map alone in full screen: no title, no panels, no full-screen button', async () => {
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)
    await wrapper.find('[data-testid="profile-select"]').setValue('advanced') // every load opens on Public

    const map = wrapper.findComponent({ name: 'CampaignMap' })
    expect(map.exists()).toBe(true)
    expect(map.props('sitac')).toEqual(DATA.sitac)
    expect(map.props('fullscreen')).toBe(true)
    expect(map.props('fullscreenHref')).toBeUndefined()
    expect(wrapper.find('h1').exists()).toBe(false)
    // the panels wait closed on the rail
    expect(wrapper.find('[data-testid="rail-supply"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="panel-supply"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="campaign-fullscreen"]').classes()).toContain('h-screen')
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
    ['advanced', 'Vue avancée'],
    ['full', 'Vue maître de jeu'],
  ] as const)('labels the level the server returned (%s) on the full-screen map', async (view, label) => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, view })
    const wrapper = await mountAt(`/campaign/${encodeURIComponent(KEY)}/fullscreen`)

    expect(wrapper.find('[data-testid="view-level"]').text()).toBe(label)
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
      (u) => u.group,
    )
  const options = (w: Wrapper) => w.findAll('[data-testid="profile-select"] option').map((o) => o.attributes('value'))
  const boxes = (w: Wrapper) =>
    w.findAll('[data-testid="customize"] input[type="checkbox"]').map((b) => b.attributes('data-capability'))

  beforeEach(() => {
    store.clear()
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.mocked(getCampaign).mockResolvedValue(gm)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.mocked(getCampaign).mockReset()
  })

  it('opens on Public for a game master: what a visitor sees, the level line keeping the real level', async () => {
    const wrapper = await mountAt(PATH)

    expect(groups(wrapper)).toEqual([])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="view-level"]').text()).toContain('Vue maître de jeu')
    expect(wrapper.find('[data-testid="profile-preview"]').text()).toBe('Aperçu : profil Public')
    expect(options(wrapper)).toEqual(['public', 'advanced', 'full'])
    expect(boxes(wrapper)).toEqual([])
  })

  it('shows what a standard advanced pilot sees with the Pilote avancé profile', async () => {
    const wrapper = await mountAt(FULLSCREEN)

    await wrapper.find('[data-testid="profile-select"]').setValue('advanced')
    expect(groups(wrapper)).toEqual(['mine', 'seen'])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(await supplySides(wrapper)).toHaveLength(1)
    expect(wrapper.find('[data-testid="profile-preview"]').text()).toBe('Aperçu : profil Pilote avancé')
    expect(boxes(wrapper)).toEqual(['ownUnits', 'enemyDetectedUnits', 'ownSupply'])
  })

  it('shows everything with the game master profile, whose six capabilities start ticked', async () => {
    const wrapper = await mountAt(FULLSCREEN)

    await wrapper.find('[data-testid="profile-select"]').setValue('full')
    expect(groups(wrapper)).toEqual(['mine', 'seen', 'hidden'])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(2)
    expect(await supplySides(wrapper)).toHaveLength(2)
    expect(boxes(wrapper)).toHaveLength(6)
    const checked = wrapper
      .findAll('[data-testid="customize"] input[type="checkbox"]')
      .filter((b) => (b.element as HTMLInputElement).checked)
    expect(checked).toHaveLength(6)
    // the profile is the real level: nothing to say it is a preview
    expect(wrapper.find('[data-testid="profile-preview"]').exists()).toBe(false)
  })

  it('shows what a visitor would see with the Public profile', async () => {
    const wrapper = await mountAt(FULLSCREEN)

    await wrapper.find('[data-testid="profile-select"]').setValue('public')
    expect(groups(wrapper)).toEqual([])
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(await supplySides(wrapper)).toEqual([])
    expect(wrapper.find('[data-testid="rail-supply"]').exists()).toBe(false)
    expect(boxes(wrapper)).toEqual([])
  })

  it('removes exactly the capability that is unticked', async () => {
    const wrapper = await mountAt(FULLSCREEN)
    await wrapper.find('[data-testid="profile-select"]').setValue('full')

    await wrapper.find('[data-capability="enemyResources"]').setValue(false)
    expect(wrapper.findAll('[data-testid="side-stock"]')).toHaveLength(1)
    expect(groups(wrapper)).toEqual(['mine', 'seen', 'hidden'])
    expect(await supplySides(wrapper)).toHaveLength(2)

    await wrapper.find('[data-capability="enemyHiddenUnits"]').setValue(false)
    expect(groups(wrapper)).toEqual(['mine', 'seen'])
  })

  it('keeps the profile and the unticked capabilities across the 30 s refresh', async () => {
    const wrapper = await mountAt(PATH)
    await wrapper.find('[data-testid="profile-select"]').setValue('full')
    await wrapper.find('[data-capability="enemyHiddenUnits"]').setValue(false)

    await vi.advanceTimersByTimeAsync(30_000)
    await flushPromises()
    expect(vi.mocked(getCampaign).mock.calls.length).toBeGreaterThan(1)
    expect(groups(wrapper)).toEqual(['mine', 'seen'])
    expect((wrapper.find('[data-testid="profile-select"]').element as HTMLSelectElement).value).toBe('full')
    expect((wrapper.find('[data-capability="enemyHiddenUnits"]').element as HTMLInputElement).checked).toBe(false)
  })

  it('opens on Public again at every page load, for the three roles, whatever was chosen before', async () => {
    for (const view of ['public', 'advanced', 'full']) {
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
    expect(wrapper.find('[data-testid="profile-preview"]').text()).toBe('Aperçu : profil Public')
    await wrapper.find('[data-testid="profile-select"]').setValue('advanced')
    expect(groups(wrapper)).toEqual(['mine', 'seen'])
    expect(wrapper.find('[data-testid="profile-preview"]').exists()).toBe(false)
  })

  it('gives a visitor no selector and no menu', async () => {
    vi.mocked(getCampaign).mockResolvedValue({ ...DATA, view: 'public' } as CampaignData)
    const wrapper = await mountAt(PATH)

    expect(wrapper.find('[data-testid="profile-select"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="customize"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="profile-preview"]').exists()).toBe(false)
  })

  it('has the same selector and menu on the full-screen tab', async () => {
    const wrapper = await mountAt(`${PATH}/fullscreen`)

    expect(options(wrapper)).toEqual(['public', 'advanced', 'full'])
    await wrapper.find('[data-testid="profile-select"]').setValue('full')
    expect(groups(wrapper)).toEqual(['mine', 'seen', 'hidden'])
  })
})

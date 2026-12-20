// @vitest-environment happy-dom
// DCS's answer for a point (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION): a markpoint and a click on an empty point of the map
// ask the campaign's server, through the bot, for the terrain elevation, the MGRS and the lat/lon; a visitor asks
// nothing, and without an answer the site's own coordinates stay, with « altitude indisponible ».
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { buildMapModel } from '@/utils/campaign'
import { MARKPOINTS_KEY } from '@/utils/campaignPrefs'
import type { CampaignData, CampaignSitac, LatLon } from '@/types/campaign'
import realFull from '@/utils/fixtures/northern-syria-full.json'

const auth = { canSendRadio: false, canListenRadio: false, user: null as { roles: string[] } | null }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
const getCampaignPoint = vi.fn()
vi.mock('@/api/campaign', () => ({
  runCampaignAction: vi.fn(),
  getCampaignPoint: (...args: unknown[]) => getCampaignPoint(...args),
}))
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

const DATA = realFull as unknown as CampaignData
const ANSWER = { elevation: 384, mgrs: '37S BV 12345 67890', latitude: 36.20001, longitude: 37.10002, theatre: 'Syria' }
const showPoint = vi.fn()
const showSitePoint = vi.fn()
const MapStub = {
  name: 'CampaignMap',
  props: ['sitac', 'fullscreen', 'tool', 'rulerPoints', 'markpoints', 'coordFormat', 'unit', 'radioReady', 'speakers'],
  emits: ['cursor', 'mapClick', 'markpointClick', 'radioTarget', 'mapMenu'],
  methods: { focus: vi.fn(), showPoint, showSitePoint },
  template: '<div class="map-stub" />',
}

async function mountWorkspace(roles: string[] | null, extra: Record<string, unknown> = {}) {
  auth.user = roles ? { roles } : null
  // the backend's `action_role`: a base pilot for the spec's PILOT, none for a visitor
  const data = { ...DATA, action_role: roles?.includes('PILOT') ? 'pilot' : null } as CampaignData
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(`/campaign/${encodeURIComponent(DATA.key)}/fullscreen`)
  const sitac = DATA.sitac as CampaignSitac
  const wrapper = mount(CampaignWorkspace, {
    props: { data, sitac, model: buildMapModel(sitac), fetchedAt: Date.now(), nextRefreshAt: Date.now() + 30_000, wide: true, ...extra },
    global: { plugins: [router], stubs: { CampaignMap: MapStub, RadioTool: true } },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}
type Wrapper = Awaited<ReturnType<typeof mountWorkspace>>
const map = (w: Wrapper) => w.findComponent({ name: 'CampaignMap' })
async function click(w: Wrapper, pos: LatLon) {
  map(w).vm.$emit('mapClick', pos)
  await flushPromises()
}
async function dropMarkpoint(w: Wrapper, pos: LatLon) {
  await w.find('[data-testid="tool-markpoint"]').trigger('click')
  await click(w, pos)
}
const ADVANCED = ['ROLE_USER', 'PILOT']

describe('CampaignWorkspace elevation', () => {
  let wrapper: Wrapper | null = null
  beforeEach(() => store.clear())
  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
    vi.clearAllMocks()
  })

  it("keeps DCS's answer with a markpoint and shows its elevation and MGRS", async () => {
    // GIVEN an advanced pilot, whose campaign server answers
    getCampaignPoint.mockResolvedValue(ANSWER)
    wrapper = await mountWorkspace(ADVANCED)

    // WHEN he drops a markpoint
    await dropMarkpoint(wrapper, [36.2, 37.1])

    // THEN DCS is asked for that point, and the markpoint keeps DCS's lat/lon, elevation and MGRS
    expect(getCampaignPoint).toHaveBeenCalledWith(DATA.key, 36.2, 37.1)
    const kept = { lat: 36.20001, lon: 37.10002, label: 'Repère 1', source: 'dcs', elevation: 384, mgrs: '37S BV 12345 67890' }
    expect(map(wrapper).props('markpoints')).toEqual([kept])
    expect(JSON.parse(store.get(MARKPOINTS_KEY)!)[DATA.key]).toEqual([kept])
    expect(wrapper.find('[data-testid="markpoint-height"]').text()).toBe('Élévation du terrain : 1260 ft (384 m)')
    expect(wrapper.find('[data-testid="markpoint-mgrs"]').text()).toContain('37S BV 12345 67890')
  })

  it('says « altitude indisponible » and keeps the site\'s coordinates when the server does not answer', async () => {
    // GIVEN the bot refuses (the server is stopped, or runs another map)
    getCampaignPoint.mockRejectedValue(new Error('409'))
    wrapper = await mountWorkspace(ADVANCED)

    // WHEN
    await dropMarkpoint(wrapper, [36.2, 37.1])

    // THEN
    expect(map(wrapper).props('markpoints')).toEqual([{ lat: 36.2, lon: 37.1, label: 'Repère 1', source: 'site' }])
    const height = wrapper.find('[data-testid="markpoint-height"]').text()
    expect(height).toContain('altitude indisponible')
    expect(height).toContain('coordonnées calculées par le site')
    expect(wrapper.find('[data-testid="markpoint-mgrs"]').exists()).toBe(false)
  })

  it('keeps the name the user gave the markpoint while DCS was asked', async () => {
    // GIVEN an answer that comes after a rename
    let answer: (value: typeof ANSWER) => void = () => {}
    getCampaignPoint.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    wrapper = await mountWorkspace(ADVANCED)
    await dropMarkpoint(wrapper, [36.2, 37.1])
    await wrapper.find('[data-testid="markpoint-label"]').setValue('IP')
    await wrapper.find('[data-testid="markpoint-label"]').trigger('change')

    // WHEN DCS answers
    answer(ANSWER)
    await flushPromises()

    // THEN
    expect(map(wrapper).props('markpoints')[0]).toMatchObject({ label: 'IP', source: 'dcs', elevation: 384 })
  })

  it('asks DCS for an empty point an advanced pilot clicks, and shows it in the map panel', async () => {
    // GIVEN
    getCampaignPoint.mockResolvedValue(ANSWER)
    wrapper = await mountWorkspace(ADVANCED)

    // WHEN
    await click(wrapper, [36.2, 37.1])

    // THEN the map is handed the point and DCS's pending answer
    expect(getCampaignPoint).toHaveBeenCalledWith(DATA.key, 36.2, 37.1)
    expect(showPoint).toHaveBeenCalledTimes(1)
    const [lat, lon, answer] = showPoint.mock.calls[0]
    expect([lat, lon]).toEqual([36.2, 37.1])
    await expect(answer).resolves.toEqual(ANSWER)
  })

  it("does nothing on a visitor's click on an empty point, nor on a markpoint of his", async () => {
    // GIVEN
    wrapper = await mountWorkspace(['ROLE_USER', 'ROLE_CAMPAIGN_MAP'])

    // WHEN
    await click(wrapper, [36.2, 37.1])
    await dropMarkpoint(wrapper, [36.3, 37.2])

    // THEN
    expect(getCampaignPoint).not.toHaveBeenCalled()
    expect(showPoint).not.toHaveBeenCalled()
    expect(map(wrapper).props('markpoints')).toEqual([{ lat: 36.3, lon: 37.2, label: 'Repère 1', source: 'site' }])
  })

  it('only closes the menu of a point when the click is meant for that', async () => {
    // GIVEN an open menu of a point
    wrapper = await mountWorkspace(ADVANCED)
    map(wrapper).vm.$emit('mapMenu', [36.0, 37.0], { x: 100, y: 120 })
    await flushPromises()
    expect(wrapper.find('[data-testid="action-menu"]').exists()).toBe(true)

    // WHEN the map is clicked elsewhere
    await click(wrapper, [36.2, 37.1])

    // THEN the menu closes, and no point is asked
    expect(wrapper.find('[data-testid="action-menu"]').exists()).toBe(false)
    expect(getCampaignPoint).not.toHaveBeenCalled()
  })

  it('answers a click in a replay with the site\'s coordinates and the bullseye, asking nothing of DCS (FEAT-SITAC-REPLAY-LIVE-TOOLS 07)', async () => {
    // GIVEN a replay, whose data has no campaign role (nothing to act on in the past)
    const sitac = { ...(DATA.sitac as CampaignSitac), player_side: 'blue', bullseye: { blue: { latitude: 36, longitude: 37 } } } as CampaignSitac
    wrapper = await mountWorkspace(ADVANCED, { replay: true, data: { ...DATA, action_role: null }, sitac })
    // WHEN an empty point is clicked
    await click(wrapper, [36.2, 37.1])
    // THEN DCS is not asked; the point says where it is from the bullseye
    expect(getCampaignPoint).not.toHaveBeenCalled()
    expect(showPoint).not.toHaveBeenCalled()
    expect(showSitePoint).toHaveBeenCalledWith(36.2, 37.1, [expect.stringMatching(/^B \d{3}\/\d+ NM$/)])
  })
})

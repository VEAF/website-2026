// @vitest-environment happy-dom
// The map's radio shortcuts in the workspace: the "Radio" button is offered only while the live radio listens to the
// campaign's server, and its result reaches the user as a toast.
import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { buildMapModel } from '@/utils/campaign'
import type { CampaignData, CampaignSitac } from '@/types/campaign'
import realFull from '@/utils/fixtures/northern-syria-full.json'

vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ canSendRadio: true }) }))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const live = {
  state: ref('live'),
  server: ref<string | null>(null),
  selected: ref(0),
  txRadio: ref<number | null>(null),
  airbases: ref([{ name: 'Hama', code: null, coalition: 2, vhf_mhz: [118.05] }]),
  channels: ref([]),
  pilots: ref([]),
  follow: vi.fn(),
  setRadio: vi.fn((): string | null => null),
}
vi.mock('@/composables/useSharedLiveRadio', () => ({ useSharedLiveRadio: () => live }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} })

const DATA = realFull as unknown as CampaignData
const MapStub = {
  name: 'CampaignMap',
  props: ['sitac', 'fullscreen', 'tool', 'rulerPoints', 'markpoints', 'coordFormat', 'unit', 'radioReady'],
  emits: ['cursor', 'mapClick', 'markpointClick', 'radioTarget'],
  methods: { focus: vi.fn(), flash: vi.fn() },
  template: '<div class="map-stub" />',
}

async function mountWorkspace() {
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(`/campaign/${encodeURIComponent(DATA.key)}/fullscreen`)
  const wrapper = mount(CampaignWorkspace, {
    props: {
      data: DATA,
      sitac: DATA.sitac as CampaignSitac,
      model: buildMapModel(DATA.sitac),
      fetchedAt: Date.now(),
      nextRefreshAt: Date.now() + 30_000,
      wide: true,
    },
    global: { plugins: [router], stubs: { CampaignMap: MapStub, RadioTool: true } },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

describe('CampaignWorkspace radio shortcuts', () => {
  it("offers the radio on the map only while the live radio listens to the campaign's server", async () => {
    // GIVEN a radio open on another server
    live.server.value = 'Another server'
    const wrapper = await mountWorkspace()
    const map = () => wrapper.findComponent({ name: 'CampaignMap' })

    // THEN no radio button on the map
    expect(map().props('radioReady')).toBe(false)

    // WHEN the radio listens to the campaign's server
    live.server.value = DATA.server_name ?? null
    await flushPromises()

    // THEN the map offers it
    expect(map().props('radioReady')).toBe(true)
    wrapper.unmount()
  })

  it("tunes the radio from an object of the map and says what it did", async () => {
    // GIVEN
    live.server.value = DATA.server_name ?? null
    const wrapper = await mountWorkspace()

    // WHEN the panel's button of Hama is clicked, then the one of an airfield the mission does not know
    wrapper.findComponent({ name: 'CampaignMap' }).vm.$emit('radioTarget', { kind: 'airfield', name: 'Hama' })
    wrapper.findComponent({ name: 'CampaignMap' }).vm.$emit('radioTarget', { kind: 'airfield', name: 'Incirlik' })
    await flushPromises()

    // THEN
    expect(live.setRadio).toHaveBeenCalledWith(0, 118.05, 'AM')
    expect(toast.success).toHaveBeenCalledWith('Radio 1 : Hama (VHF), 118.050 AM.')
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('Incirlik'))
    wrapper.unmount()
  })

  it('centres the map on the aircraft of a pilot picked in the radio tool, and rings it', async () => {
    // GIVEN
    const wrapper = await mountWorkspace()
    const player = { name: 'Zip', unit: 'F-16C_50', color: '#00f', pos: [36.5, 36.9], side: 'blue', unitName: null }

    // WHEN the radio tool asks for a pilot's aircraft
    wrapper.findComponent({ name: 'RadioTool' }).vm.$emit('locate', player)
    await flushPromises()

    // THEN
    expect(MapStub.methods.flash).toHaveBeenCalledWith([36.5, 36.9], 11)
    wrapper.unmount()
  })
})

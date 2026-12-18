// @vitest-environment happy-dom
// The map's radio shortcuts in the workspace: the "Radio" button is offered only while the live radio listens to the
// campaign's server, and its result reaches the user as a toast.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { campaignRoutes } from '@/router/campaignRoutes'
import CampaignWorkspace from '@/components/campaign/CampaignWorkspace.vue'
import { buildMapModel } from '@/utils/campaign'
import type { CampaignData, CampaignSitac } from '@/types/campaign'
import realFull from '@/utils/fixtures/northern-syria-full.json'

const auth = { canSendRadio: true, canListenRadio: true }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const live = {
  state: ref('live'),
  server: ref<string | null>(null),
  selected: ref(0),
  txRadio: ref<number | null>(null),
  airbases: ref([{ name: 'Hama', code: null, coalition: 2, vhf_mhz: [118.05] }]),
  channels: ref([]),
  radios: reactive([{ speaking: null as string | null, speakingGuard: false }, { speaking: null as string | null, speakingGuard: false }]),
  pilots: ref([]),
  radioColours: ref(['green', 'purple']),
  follow: vi.fn(),
  setRadio: vi.fn((): string | null => null),
}
vi.mock('@/composables/useSharedLiveRadio', () => ({ useSharedLiveRadio: () => live }))
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} })

const DATA = realFull as unknown as CampaignData
const MapStub = {
  name: 'CampaignMap',
  props: ['sitac', 'fullscreen', 'tool', 'rulerPoints', 'markpoints', 'coordFormat', 'unit', 'radioReady', 'speakers'],
  emits: ['cursor', 'mapClick', 'markpointClick', 'radioTarget'],
  methods: { focus: vi.fn() },
  template: '<div class="map-stub" />',
}

// the backend's `radio`: the user may listen on the campaign's server
async function mountWorkspace(radio = true) {
  const router = createRouter({ history: createMemoryHistory(), routes: campaignRoutes })
  await router.push(`/campaign/${encodeURIComponent(DATA.key)}/fullscreen`)
  const wrapper = mount(CampaignWorkspace, {
    props: {
      data: { ...DATA, radio } as CampaignData,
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
  afterEach(() => Object.assign(auth, { canSendRadio: true, canListenRadio: true }))

  it('opens the live radio to a listener who may not send', async () => {
    // GIVEN a listener
    Object.assign(auth, { canSendRadio: false, canListenRadio: true })
    live.server.value = DATA.server_name ?? null

    // WHEN
    const wrapper = await mountWorkspace()

    // THEN the radio tool is there, and the map hears the campaign's server
    expect(wrapper.findComponent({ name: 'RadioTool' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'CampaignMap' }).props('radioReady')).toBe(true)
  })

  it('gives no radio to a user who may not listen', async () => {
    // GIVEN
    Object.assign(auth, { canSendRadio: false, canListenRadio: false })
    live.server.value = DATA.server_name ?? null

    // WHEN
    const wrapper = await mountWorkspace(false)

    // THEN
    expect(wrapper.findComponent({ name: 'RadioTool' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'CampaignMap' }).props('radioReady')).toBe(false)
  })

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
})

describe('CampaignWorkspace pilot who talks (#270)', () => {
  it("gives the map the speakers of the radios, only while the radio listens to the campaign's server", async () => {
    // GIVEN a radio listening to the campaign's server, with a pilot talking on radio 1 and another on the guard
    live.server.value = DATA.server_name ?? null
    const wrapper = await mountWorkspace()
    const speakers = () => wrapper.findComponent({ name: 'CampaignMap' }).props('speakers')
    expect(speakers()).toEqual([])

    // WHEN the radios hear them
    live.radios[0].speaking = 'Zip'
    live.radios[1].speaking = 'Rico'
    live.radios[1].speakingGuard = true
    await flushPromises()

    // THEN the map is told, guard included, with each radio's colour
    expect(speakers()).toEqual([
      { name: 'Zip', guard: false, colour: 'green' },
      { name: 'Rico', guard: true, colour: 'purple' },
    ])

    // WHEN the live radio clears them (SPEAKING_MS after the last frame)
    live.radios.forEach((r) => {
      r.speaking = null
      r.speakingGuard = false
    })
    await flushPromises()
    expect(speakers()).toEqual([])

    // WHEN the radio listens to another server, a talking pilot is not ours
    live.radios[0].speaking = 'Zip'
    live.server.value = 'Another server'
    await flushPromises()
    expect(speakers()).toEqual([])
    live.radios[0].speaking = null
    wrapper.unmount()
  })
})

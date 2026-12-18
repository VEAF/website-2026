// @vitest-environment happy-dom
import type { RadioChannel } from '@/types/radio'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import RadioTool from '@/components/campaign/RadioTool.vue'

vi.mock('@/api/radio', () => ({
  getRadioServers: vi.fn(),
  sendRadioMessage: vi.fn(async () => ({ id: 1, gateway_id: null, queued: 0 })),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 1 }, canSendRadio: true, isAdmin: false }) }))
import { getRadioServers, sendRadioMessage } from '@/api/radio'

// The shared engine, as the radio tool sees it
const live = {
  state: ref('idle'),
  error: ref<string | null>(null),
  hello: ref<Record<string, unknown> | null>(null),
  srsConnected: ref(true),
  coalition: ref(0),
  radios: reactive([
    { freq_mhz: 251, modulation: 'AM', volume: 0.8, pan: 0, guard: false, simul: false, speaking: null, speakingGuard: false },
  ]),
  tuned: ref([{ freq_mhz: 251, modulation: 'AM', guard_mhz: null }]),
  tunedCoalition: ref(0),
  selected: ref(0),
  txRadio: ref<number | null>(null),
  txMask: ref(0),
  txOnGuard: ref(false),
  txDenied: ref<string | null>(null),
  server: ref<string | null>(null),
  effects: ref(true),
  agc: ref(true),
  echo: ref(false),
  dirty: ref(false),
  pttKey: ref('Space'),
  pttCapture: ref(false),
  radioPttKeys: ref<(string | null)[]>([]),
  pttCaptureRadio: ref<number | null>(null),
  radioColours: ref<string[]>(['green', 'orange']),
  setRadioColour: vi.fn(),
  setRadioPttKey: vi.fn((): string | null => null),
  setPttKey: vi.fn(() => null),
  pilots: ref([]),
  following: ref<string | null>(null),
  followLost: ref<string | null>(null),
  follow: vi.fn(),
  unfollow: vi.fn(),
  airbases: ref([]),
  airbasesError: ref<string | null>(null),
  channels: ref<RadioChannel[]>([]),
  channelsError: ref<string | null>(null),
  connect: vi.fn(),
  disconnect: vi.fn(),
  tune: vi.fn(),
  applyOutputs: vi.fn(),
  addRadio: vi.fn(),
  removeRadio: vi.fn(),
  guardFrequency: () => 243,
  canSimul: () => true,
  multiTx: () => true,
  txPlan: vi.fn(() => ({ mask: 1, guardMask: 0, problem: null })),
  startTx: vi.fn(),
  stopTx: vi.fn(),
}
vi.mock('@/composables/useSharedLiveRadio', () => ({ useSharedLiveRadio: () => live }))

const FOOTHOLD = 'VEAF - Foothold 2'
const SERVERS = {
  servers: [
    { name: FOOTHOLD, label: 'Foothold 2', srs_port: 5402 },
    { name: 'VEAF - Privé 1', label: 'Privé 1', srs_port: 5102 },
  ],
  voices: [],
}

function supportedBrowser() {
  for (const name of ['AudioDecoder', 'AudioEncoder', 'AudioWorkletNode']) vi.stubGlobal(name, class {})
  vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn() } })
}

async function tool(serverName: string | null = FOOTHOLD) {
  const wrapper = mount(RadioTool, { props: { serverName }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

async function opened(serverName: string | null = FOOTHOLD) {
  const wrapper = await tool(serverName)
  await wrapper.find('[data-testid="tool-radio"]').trigger('click')
  await flushPromises()
  return wrapper
}

describe('RadioTool', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    supportedBrowser()
    vi.mocked(getRadioServers).mockResolvedValue(SERVERS)
    live.state.value = 'idle'
    live.server.value = null
    live.hello.value = null
    live.txRadio.value = null
    live.pttKey.value = 'Space'
    live.coalition.value = 0
    live.radios.splice(1)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  it('stays a button until the user opens it, and asks for the servers then', async () => {
    const wrapper = await tool()

    expect(wrapper.find('[data-testid="radio-tool-panel"]').isVisible()).toBe(false)
    expect(getRadioServers).not.toHaveBeenCalled()

    await wrapper.find('[data-testid="tool-radio"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="radio-tool-panel"]').isVisible()).toBe(true)
    expect(getRadioServers).toHaveBeenCalledTimes(1)
  })

  it("connects to the campaign's server", async () => {
    const wrapper = await opened()

    expect(wrapper.text()).toContain('Foothold 2 (SRS 5402)')
    await wrapper.find('[data-testid="radio-connect"]').trigger('click')

    expect(live.connect).toHaveBeenCalledWith(FOOTHOLD)
  })

  it('says when the campaign server has no SRS server known', async () => {
    const wrapper = await opened('VEAF - Inconnu')

    expect(wrapper.find('[data-testid="radio-no-server"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="radio-connect"]').exists()).toBe(false)
  })

  it('offers to switch when the radio listens to another server', async () => {
    live.state.value = 'live'
    live.server.value = 'VEAF - Privé 1'
    const wrapper = await opened()

    await wrapper.find('[data-testid="radio-switch"]').trigger('click')

    expect(live.disconnect).toHaveBeenCalled()
    expect(live.connect).toHaveBeenCalledWith(FOOTHOLD)
  })

  it('keeps push-to-talk working while the panel is hidden', async () => {
    live.state.value = 'live'
    live.server.value = FOOTHOLD
    live.hello.value = { callsign: 'WEB Zip', transmit: true, max_radios: 10, max_tx_s: 60 }
    const wrapper = await tool()

    expect(wrapper.find('[data-testid="radio-live-dot"]').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' }))

    expect(live.startTx).toHaveBeenCalledWith(0, false, true)
    expect(live.stopTx).toHaveBeenCalled()
  })

  it('stops waiting for a push-to-talk key when the panel closes', async () => {
    const wrapper = await opened()
    live.pttCapture.value = true

    await wrapper.find('[data-testid="tool-radio"]').trigger('click')

    expect(live.pttCapture.value).toBe(false)
  })

  it('sends a text-to-speech message on the frequency of the radio whose button was pressed', async () => {
    // GIVEN the radio live on the campaign's server, a second radio on 124 FM
    live.state.value = 'live'
    live.server.value = FOOTHOLD
    live.coalition.value = 2
    live.hello.value = { callsign: 'WEB Zip', transmit: true, max_radios: 10, max_tx_s: 60 }
    live.radios.push({ freq_mhz: 124, modulation: 'FM', volume: 0.8, pan: 0, guard: false, simul: false, speaking: null, speakingGuard: false })
    const wrapper = await opened()

    // WHEN the second radio's "Synthèse" is opened, a text typed and sent
    await wrapper.find('[data-test="tts-1"]').trigger('click')
    expect(wrapper.findAll('[data-test="radio-tts"]')).toHaveLength(1)
    await wrapper.find('[data-test="tts-text"]').setValue('  Viper, RTB  ')
    await wrapper.find('[data-test="radio-tts"]').trigger('submit')
    await flushPromises()

    // THEN it goes on that radio's frequency, for the coalition listened to, on the campaign's server
    expect(sendRadioMessage).toHaveBeenCalledWith({
      server_name: FOOTHOLD,
      frequencies: [{ mhz: 124, modulation: 'FM' }],
      coalition: 2,
      text: 'Viper, RTB',
      voice: null,
    })
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('124.000 FM'))
  })

  it('grows wider with the radios, up to the window', async () => {
    live.state.value = 'live'
    live.server.value = FOOTHOLD
    const wrapper = await opened()
    const columns = () => wrapper.find('[data-testid="radio-tool-panel"]').attributes('data-columns')

    const one = columns()
    for (const mhz of [124, 125, 126, 127, 128, 129]) {
      live.radios.push({ freq_mhz: mhz, modulation: 'AM', volume: 0.8, pan: 0, guard: false, simul: false, speaking: null, speakingGuard: false })
    }
    await flushPromises()

    // one column per radio, six at most: more go on a second row
    expect(one).toBe('1')
    expect(columns()).toBe('6')
  })

  it("stays inside the map, left of the panels' rail", async () => {
    // GIVEN a 1280 px window whose map ends at 1216 px, where the rail begins
    vi.stubGlobal('innerWidth', 1280)
    const area = document.createElement('div')
    area.getBoundingClientRect = () => ({ left: 0, right: 1216, top: 56, bottom: 664, width: 1216, height: 608 }) as DOMRect
    const wrapper = mount(RadioTool, { props: { serverName: FOOTHOLD, area }, attachTo: document.body })
    await flushPromises()

    // WHEN the panel opens
    await wrapper.find('[data-testid="tool-radio"]').trigger('click')
    await flushPromises()

    // THEN its right edge is 8 px left of the rail, and it is no wider than the map
    const style = wrapper.find('[data-testid="radio-tool-panel"]').attributes('style') ?? ''
    expect(style).toContain('right: 72px')
    expect(style).toContain('max-width: 1200px')
    wrapper.unmount()
  })
})

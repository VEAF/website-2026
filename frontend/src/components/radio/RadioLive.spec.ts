// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'
import RadioLive from '@/components/radio/RadioLive.vue'

vi.mock('@/api/radio', () => ({ openLiveRadio: vi.fn() }))
const live = {
  state: ref('idle'),
  error: ref<string | null>(null),
  hello: ref<Record<string, unknown> | null>(null),
  srsConnected: ref(true),
  coalition: ref(0),
  radios: reactive([
    { freq_mhz: 251, modulation: 'AM', volume: 0.8, pan: 0, guard: true, simul: false, speaking: null, speakingGuard: false },
    { freq_mhz: 124, modulation: 'AM', volume: 0.8, pan: 0, guard: false, simul: false, speaking: null, speakingGuard: false },
  ]),
  tuned: ref([
    { freq_mhz: 251, modulation: 'AM', guard_mhz: 243 },
    { freq_mhz: 124, modulation: 'AM', guard_mhz: null },
  ]),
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
  connect: vi.fn(),
  disconnect: vi.fn(),
  tune: vi.fn(),
  applyOutputs: vi.fn(),
  addRadio: vi.fn(),
  removeRadio: vi.fn(),
  isGuard: () => false,
  guardFrequency: (r: { freq_mhz: number }) => (r.freq_mhz > 200 ? 243 : 121.5),
  canSimul: () => true,
  multiTx: () => true,
  txPlan: vi.fn((_i: number, onGuard?: boolean) => ({
    mask: 1,
    guardMask: 0,
    problem: onGuard ? 'La garde est réservée aux administrateurs' : null,
  })),
  startTx: vi.fn(),
  stopTx: vi.fn(),
}
let fakeLive = false
vi.mock('@/composables/useLiveRadio', async (orig) => {
  const real = await orig<typeof import('@/composables/useLiveRadio')>()
  return { useLiveRadio: () => (fakeLive ? live : real.useLiveRadio()) }
})

const SERVERS = [{ name: 'VEAF - Privé 1', label: 'Privé 1', srs_port: 5102 }]

function page() {
  return mount(RadioLive, { props: { servers: SERVERS, serverName: 'VEAF - Privé 1' } })
}

describe('RadioLive', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    fakeLive = false
  })

  it('says the browser cannot do it without WebCodecs', () => {
    const wrapper = page()

    expect(wrapper.find('[data-test="unsupported"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="live-connect"]').exists()).toBe(false)
  })

  it('offers to connect to the chosen server', () => {
    for (const name of ['AudioDecoder', 'AudioEncoder', 'AudioWorkletNode']) vi.stubGlobal(name, class {})
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn() } })

    const wrapper = page()

    expect(wrapper.find('[data-test="unsupported"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="live-connect"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.text()).toContain('Privé 1 (SRS 5102)')
  })
})

describe('RadioLive while live', () => {
  function supportedBrowser() {
    for (const name of ['AudioDecoder', 'AudioEncoder', 'AudioWorkletNode']) vi.stubGlobal(name, class {})
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn() } })
  }

  function livePage() {
    fakeLive = true
    supportedBrowser()
    Object.assign(live, { connect: vi.fn(), disconnect: vi.fn(), startTx: vi.fn(), stopTx: vi.fn() })
    live.state.value = 'live'
    live.server.value = 'VEAF - Privé 1'
    live.error.value = null
    live.hello.value = { callsign: 'WEB Zip', transmit: true, guard: false, max_radios: 10, max_tx_s: 60 }
    const servers = [...SERVERS, { name: 'VEAF - Privé 2', label: 'Privé 2', srs_port: 5202 }]
    return mount(RadioLive, { props: { servers, serverName: 'VEAF - Privé 1' }, attachTo: document.body })
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    fakeLive = false
    document.body.innerHTML = ''
  })

  it('shows the server listened to', () => {
    const wrapper = livePage()

    expect(wrapper.find('[data-test="callsign"]').text()).toContain('Privé 1 (SRS 5102)')
  })

  it('closes the session when another server is picked in the form', async () => {
    const wrapper = livePage()

    await wrapper.setProps({ serverName: 'VEAF - Privé 2' })

    expect(live.disconnect).toHaveBeenCalled()
    expect(live.error.value).toContain('Serveur changé')
  })

  it('keeps push-to-talk on the space bar when a volume slider has the focus', async () => {
    const wrapper = livePage()
    const slider = wrapper.find('input[type="range"]').element as HTMLInputElement
    slider.focus()

    slider.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }))
    slider.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true }))

    expect(live.startTx).toHaveBeenCalledWith(0, false)
    expect(live.stopTx).toHaveBeenCalled()
  })

  it('selects a radio with its number key, then talks on it with the space bar', async () => {
    const wrapper = livePage()
    live.selected.value = 0

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    await wrapper.vm.$nextTick()

    expect(live.selected.value).toBe(1)
    expect(live.startTx).toHaveBeenCalledWith(1, false)
  })

  it('leaves the digit keys to a focused list (modulation)', async () => {
    const wrapper = livePage()
    live.selected.value = 0
    const select = wrapper.find('select[aria-label="Modulation de la radio 1"]').element

    select.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', bubbles: true }))
    await wrapper.vm.$nextTick()

    expect(live.selected.value).toBe(0)
  })

  it('shows the guard button of a radio that watches the guard, off with the reason', () => {
    const wrapper = livePage()

    const button = wrapper.find('[data-test="talk-guard-0"]')
    expect(button.exists()).toBe(true)
    expect(button.text()).toContain('Garde 243.0')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('title')).toBe('La garde est réservée aux administrateurs')
    expect(wrapper.find('[data-test="talk-guard-1"]').exists()).toBe(false)
  })

  it('leaves the space bar to a text field', async () => {
    const wrapper = livePage()
    const field = wrapper.find('input[type="number"]').element as HTMLInputElement

    field.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }))

    expect(live.startTx).not.toHaveBeenCalled()
  })
})

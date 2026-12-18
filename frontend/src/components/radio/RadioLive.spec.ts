// @vitest-environment happy-dom
import type { RadioChannel } from '@/types/radio'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import RadioLive from '@/components/radio/RadioLive.vue'
import { sendRadioMessage } from '@/api/radio'

vi.mock('@/api/radio', () => ({ openLiveRadio: vi.fn(), getRadioAirbases: vi.fn(async () => []),
  sendRadioMessage: vi.fn(async () => ({ id: 1, gateway_id: null, queued: 2 })),
  getRadioChannels: vi.fn(async () => ({ server_name: 'x', theatre: null, seq: null, channels: [] })),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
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
  dirty: ref(false),
  pttKey: ref('Space'),
  pttCapture: ref(false),
  radioPttKeys: ref<(string | null)[]>([]),
  pttCaptureRadio: ref<number | null>(null),
  radioColours: ref<string[]>(['green', 'orange']),
  setRadioColour: vi.fn(),
  setRadioPttKey: vi.fn((): string | null => null),
  setPttKey: vi.fn((code: string): string | null => {
    live.pttKey.value = code
    return null
  }),
  pilots: ref<Record<string, unknown>[]>([]),
  following: ref<string | null>(null),
  followLost: ref<string | null>(null),
  follow: vi.fn(),
  unfollow: vi.fn(),
  airbases: ref<{ name: string; code: string; coalition: number; vhf_mhz: number[] }[]>([]),
  airbasesError: ref<string | null>(null),
  channels: ref<RadioChannel[]>([]),
  channelsError: ref<string | null>(null),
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
vi.mock('@/composables/useSharedLiveRadio', async (orig) => {
  const real = await orig<typeof import('@/composables/useSharedLiveRadio')>()
  return { useSharedLiveRadio: () => (fakeLive ? live : real.useSharedLiveRadio()) }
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
    Object.assign(live, { follow: vi.fn(), unfollow: vi.fn() })
    live.setPttKey.mockClear()
    live.pttKey.value = 'Space'
    live.pttCapture.value = false
    live.radioPttKeys.value = []
    live.pttCaptureRadio.value = null
    live.setRadioPttKey.mockReset()
    live.setRadioPttKey.mockImplementation(() => null)
    live.radioColours.value = ['green', 'orange']
    live.setRadioColour.mockClear()
    live.txRadio.value = null
    live.pilots.value = []
    live.following.value = null
    live.followLost.value = null
    live.airbases.value = []
    live.channels.value = []
    live.channelsError.value = null
    live.coalition.value = 0
    live.radios[0].freq_mhz = 251
    live.radios[0].modulation = 'AM'
    live.radios[0].freq_mhz = 251
    live.radios[0].modulation = 'AM'
    const servers = [...SERVERS, { name: 'VEAF - Privé 2', label: 'Privé 2', srs_port: 5202 }]
    const wrapper = mount(RadioLive, { props: { servers, serverName: 'VEAF - Privé 1' }, attachTo: document.body })
    mounted.push(wrapper)
    return wrapper
  }
  // each page listens to the window's keys: one left mounted would answer the next test's keys too
  const mounted: ReturnType<typeof mount>[] = []

  afterEach(() => {
    mounted.splice(0).forEach((w) => w.unmount())
    vi.unstubAllGlobals()
    fakeLive = false
    document.body.innerHTML = ''
  })

  it('hides the talk buttons, the text-to-speech and the push-to-talk key on a listen-only ticket', async () => {
    // GIVEN a listener's ticket
    const wrapper = livePage()
    live.hello.value = { callsign: 'WEB Zip', transmit: false, guard: false, max_radios: 10, max_tx_s: 60 }
    await flushPromises()

    // WHEN the push-to-talk key is pressed
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))

    // THEN nothing to send with, and no transmission
    expect(wrapper.find('[data-test="talk-0"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="tts-0"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="ptt"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="live-disconnect"]').exists()).toBe(true)
    expect(live.startTx).not.toHaveBeenCalled()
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

    expect(live.startTx).toHaveBeenCalledWith(0, false, true)
    expect(live.stopTx).toHaveBeenCalled()
  })

  it('selects a radio with its number key, then talks on it with the space bar', async () => {
    const wrapper = livePage()
    live.selected.value = 0

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    await wrapper.vm.$nextTick()

    expect(live.selected.value).toBe(1)
    expect(live.startTx).toHaveBeenCalledWith(1, false, true)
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

  it('talks with the push-to-talk key the user chose, and leaves the space bar alone', async () => {
    livePage()
    live.pttKey.value = 'KeyT'

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(live.startTx).not.toHaveBeenCalled()
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyT' }))
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyT' }))

    expect(live.startTx).toHaveBeenCalledWith(0, false, true)
    expect(live.stopTx).toHaveBeenCalled()
  })

  it('takes the next key pressed as the push-to-talk key, and refuses a radio key', async () => {
    const wrapper = livePage()
    live.setPttKey.mockImplementation((code: string) => (code.startsWith('Digit') ? 'La touche est déjà prise' : null))

    await wrapper.find('[data-test="ptt-change"]').trigger('click')
    expect(live.pttCapture.value).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit4' }))

    expect(live.setPttKey).toHaveBeenCalledWith('Digit4')
    expect(toast.error).toHaveBeenCalledWith('La touche est déjà prise')
    expect(live.pttCapture.value).toBe(false)
    expect(live.startTx).not.toHaveBeenCalled()
  })

  it('gives the key choice up when a field has the focus, and leaves the letter to the field', async () => {
    const wrapper = livePage()
    live.pttCapture.value = true
    const field = wrapper.find('input[type="number"]').element as HTMLInputElement
    const key = new KeyboardEvent('keydown', { code: 'KeyT', bubbles: true, cancelable: true })

    field.dispatchEvent(key)

    expect(live.pttCapture.value).toBe(false)
    expect(live.setPttKey).not.toHaveBeenCalled()
    expect(key.defaultPrevented).toBe(false)
  })

  it("keeps Escape, while choosing the key, from reaching the page (the map's tools)", async () => {
    const page = vi.fn()
    window.addEventListener('keydown', page)
    try {
      livePage()
      live.pttCapture.value = true

      document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }))

      expect(live.pttCapture.value).toBe(false)
      expect(live.setPttKey).not.toHaveBeenCalled()
      expect(page).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', page)
    }
  })

  // FEAT-WEB-RADIO-PTT-PER-RADIO: one push-to-talk key per radio
  it("talks on radio 2 with radio 2's key while radio 1 is selected, and stops at its release", async () => {
    // GIVEN radio 1 selected, KeyB the key of radio 2
    livePage()
    live.selected.value = 0
    live.radioPttKeys.value = [null, 'KeyB']
    // WHEN KeyB is held then released
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB' }))
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyB' }))
    // THEN radio 2 talked, without becoming the selected radio
    expect(live.startTx).toHaveBeenCalledWith(1, false, false)
    expect(live.selected.value).toBe(0)
    expect(live.stopTx).toHaveBeenCalled()
  })

  it('lets the first of two keys held talk, and ignores the second, its release too', async () => {
    livePage()
    live.radioPttKeys.value = ['KeyA', 'KeyB']
    live.startTx.mockImplementation((i: number) => {
      live.txRadio.value = i
    })
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyB' }))
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyB' }))
    expect(live.startTx).toHaveBeenCalledTimes(1)
    expect(live.startTx).toHaveBeenCalledWith(0, false, false)
    expect(live.stopTx).not.toHaveBeenCalled()
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyA' }))
    expect(live.stopTx).toHaveBeenCalled()
  })

  it('ignores the key of a radio that does not exist', () => {
    livePage()
    live.radioPttKeys.value = [null, null, 'KeyC']
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyC' }))
    expect(live.startTx).not.toHaveBeenCalled()
  })

  it("takes the next key pressed as a radio's key, and shows a refused one's reason", async () => {
    const wrapper = livePage()
    live.setRadioPttKey.mockImplementation(() => 'La touche Espace est déjà prise (parler sur la radio choisie).')
    await wrapper.find('[data-test="radio-ptt-change-1"]').trigger('click')
    expect(live.pttCaptureRadio.value).toBe(1)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }))
    expect(live.setRadioPttKey).toHaveBeenCalledWith(1, 'Space')
    expect(toast.error).toHaveBeenCalledWith('La touche Espace est déjà prise (parler sur la radio choisie).')
    expect(live.pttCaptureRadio.value).toBeNull()
    expect(live.startTx).not.toHaveBeenCalled()
  })

  it("shows a radio's key and takes it away", async () => {
    const wrapper = livePage()
    live.radioPttKeys.value = [null, 'KeyB']
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="radio-ptt-change-1"]').text()).toBe('B')
    expect(wrapper.find('[data-test="radio-ptt-clear-0"]').exists()).toBe(false)
    await wrapper.find('[data-test="radio-ptt-clear-1"]').trigger('click')
    expect(live.setRadioPttKey).toHaveBeenCalledWith(1, null)
  })

  it('stops waiting for a key when the radio leaves the page', () => {
    const wrapper = livePage()
    live.pttCapture.value = true

    wrapper.unmount()

    expect(live.pttCapture.value).toBe(false)
  })

  it('offers the pilots by side, and follows the one picked', async () => {
    const wrapper = livePage()
    live.pilots.value = [
      { id: 'b', name: 'Zip', coalition: 2, unit: 'F-16C_50', radios: [] },
      { id: 'r', name: 'Ivan', coalition: 1, unit: 'Su-27', radios: [] },
    ]
    await wrapper.vm.$nextTick()

    const groups = wrapper.findAll('[data-test="follow-select"] optgroup').map((g) => g.attributes('label'))
    expect(groups).toEqual(['Bleus', 'Rouges'])
    await wrapper.find('[data-test="follow-select"]').setValue('r')
    expect(live.follow).toHaveBeenCalledWith('r')

    live.following.value = 'r'
    await wrapper.vm.$nextTick()
    await wrapper.find('[data-test="unfollow"]').trigger('click')
    expect(live.unfollow).toHaveBeenCalled()
  })

  it('sends a text-to-speech message on one radio from the radio page', async () => {
    const wrapper = livePage()
    live.coalition.value = 1

    await wrapper.find('[data-test="tts-0"]').trigger('click')
    await wrapper.find('[data-test="tts-text"]').setValue('Tower, ready')
    await wrapper.find('[data-test="radio-tts"]').trigger('submit')
    await flushPromises()

    expect(sendRadioMessage).toHaveBeenCalledWith({
      server_name: 'VEAF - Privé 1',
      frequencies: [{ mhz: 251, modulation: 'AM' }],
      coalition: 1,
      text: 'Tower, ready',
      voice: null,
    })
    expect(toast.success).toHaveBeenCalledWith('Message envoyé sur 251.000 AM (2 message(s) avant lui sur cette fréquence)')
    // the form stays open, emptied, for the next message
    expect((wrapper.find('[data-test="tts-text"]').element as HTMLTextAreaElement).value).toBe('')
    live.coalition.value = 0
  })

  it('refuses a text-to-speech message until the settings are applied, as "Parler"', async () => {
    // GIVEN settings changed but not applied (a frequency or the coalition)
    const wrapper = livePage()
    live.dirty.value = true
    await wrapper.vm.$nextTick()

    // WHEN a text is typed
    await wrapper.find('[data-test="tts-0"]').trigger('click')
    await wrapper.find('[data-test="tts-text"]').setValue('Not applied yet')
    await wrapper.find('[data-test="radio-tts"]').trigger('submit')
    await flushPromises()

    // THEN nothing goes, with the reason "Parler" gives
    expect(wrapper.find('[data-test="tts-send"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-test="tts-problem"]').text()).toBe("Appliquez d'abord les réglages")
    expect(sendRadioMessage).not.toHaveBeenCalledWith(expect.objectContaining({ text: 'Not applied yet' }))
    live.dirty.value = false
  })

  it('keeps the text-to-speech message off a radio with no valid frequency', async () => {
    const wrapper = livePage()
    live.radios[1].freq_mhz = null as unknown as number
    await wrapper.vm.$nextTick()

    await wrapper.find('[data-test="tts-1"]').trigger('click')
    await wrapper.find('[data-test="tts-text"]').setValue('Hello')

    expect(wrapper.find('[data-test="tts-send"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-test="radio-tts"]').text()).toContain('fréquence invalide')
    live.radios[1].freq_mhz = 124
  })

  it("tunes a radio on an airfield's VHF frequency picked in the list", async () => {
    const wrapper = livePage()
    live.airbases.value = [{ name: 'Batumi', code: 'UGSB', coalition: 2, vhf_mhz: [131] }]
    live.radios[0].modulation = 'FM'
    await wrapper.vm.$nextTick()

    await wrapper.find('[data-test="preset-0"]').setValue('dcs-Batumi-131')

    expect(live.radios[0].freq_mhz).toBe(131)
    expect(live.radios[0].modulation).toBe('AM')
  })

  const CHANNELS: RadioChannel[] = [
    { side: 'blue', kind: 'support', name: 'Magic', title: 'Magic', freq_mhz: 282.2, modulation: 'AM' },
    { side: 'red', kind: 'support', name: 'Overlord', title: 'Overlord', freq_mhz: 251.5, modulation: 'AM' },
    { side: 'all', kind: 'jtac', name: 'JTAC 1688', title: 'JTAC 1688', freq_mhz: 40.4, modulation: 'FM' },
    { side: 'blue', kind: 'airfield', name: 'Batumi', title: 'Batumi / 16X', freq_mhz: 260, modulation: 'AM' },
  ]

  function groups(wrapper: ReturnType<typeof livePage>) {
    return wrapper
      .find('[data-test="preset-0"]')
      .findAll('optgroup')
      .map((g) => [g.attributes('label'), g.findAll('option').map((o) => o.text())])
  }

  it("lists the mission's channels of the coalition chosen, by heading, then the airfields", async () => {
    const wrapper = livePage()
    live.channels.value = CHANNELS
    live.airbases.value = [{ name: 'Batumi', code: 'UGSB', coalition: 2, vhf_mhz: [131] }]
    live.coalition.value = 2
    await wrapper.vm.$nextTick()

    expect(groups(wrapper)).toEqual([
      ['Aérodromes', ['Batumi 260.000 AM']],
      ['Soutien', ['Magic 282.200 AM']],
      ['JTAC', ['JTAC 1688 40.400 FM']],
      ['Aérodromes (VHF de DCS)', ['Batumi 131.000']],
    ])

    live.coalition.value = 1
    await wrapper.vm.$nextTick()
    expect(groups(wrapper).map((g) => g[0])).toEqual(['Soutien', 'JTAC', 'Aérodromes (VHF de DCS)'])
    expect(groups(wrapper)[0][1]).toEqual(['Overlord 251.500 AM'])
  })

  it('a spectator sees every side', async () => {
    const wrapper = livePage()
    live.channels.value = CHANNELS
    await wrapper.vm.$nextTick()

    expect(groups(wrapper)[1]).toEqual(['Soutien', ['Magic 282.200 AM', 'Overlord 251.500 AM']])
  })

  it('a channel picked takes its frequency and modulation, without sending them', async () => {
    const wrapper = livePage()
    live.channels.value = CHANNELS
    await wrapper.vm.$nextTick()

    await wrapper.find('[data-test="preset-0"]').setValue('jtac-0')

    expect(live.radios[0].freq_mhz).toBe(40.4)
    expect(live.radios[0].modulation).toBe('FM')
    expect(live.tune).not.toHaveBeenCalled()
  })

  it("names the channel a radio is on, else 'Manuel'", async () => {
    const wrapper = livePage()
    live.channels.value = CHANNELS
    live.radios[0].freq_mhz = 282.2
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="channel-0"]').text()).toBe('Magic')
    expect(wrapper.find('[data-test="channel-1"]').text()).toBe('Manuel')
  })

  it("does not name a channel of the other side: red on Magic's frequency is 'Manuel'", async () => {
    // GIVEN red, on the frequency of the blue Magic
    const wrapper = livePage()
    live.channels.value = CHANNELS
    live.coalition.value = 1
    live.radios[0].freq_mhz = 282.2
    await wrapper.vm.$nextTick()

    // THEN
    expect(wrapper.find('[data-test="channel-0"]').text()).toBe('Manuel')
  })

  it('says when the mission publishes no channel for the coalition chosen', async () => {
    // GIVEN a mission that publishes for blue only, listened to as red
    const wrapper = livePage()
    live.channels.value = CHANNELS.filter((c) => c.side === 'blue')
    live.coalition.value = 1
    live.radios[0].freq_mhz = 282.2
    await wrapper.vm.$nextTick()

    // THEN
    expect(wrapper.find('[data-test="no-channels"]').text()).toContain('pour cette coalition')
    expect(wrapper.find('[data-test="channel-0"]').exists()).toBe(false)
  })

  it('says when the mission publishes no channel, and when the list is unavailable', async () => {
    const wrapper = livePage()
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-test="no-channels"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="channel-0"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="preset-0"]').exists()).toBe(false)

    live.channelsError.value = 'Les canaux radio de la mission sont indisponibles.'
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="no-channels"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="channels-error"]').text()).toContain('indisponibles')
  })

  // FEAT-SITAC-CARD-CONTENT 03: one colour per radio
  it("shows each radio's colour beside its name, and changes it from the palette", async () => {
    const wrapper = livePage()
    await wrapper.vm.$nextTick()
    expect((wrapper.find('[data-test="radio-colour-1"]').element as HTMLElement).style.backgroundColor).toBe('#f97316')
    expect(wrapper.find('[data-test="radio-colours-1"]').exists()).toBe(false)

    await wrapper.find('[data-test="radio-colour-1"]').trigger('click')
    expect(wrapper.findAll('[data-test="radio-colours-1"] [data-colour]')).toHaveLength(10)
    await wrapper.find('[data-test="radio-colours-1"] [data-colour="pink"]').trigger('click')

    expect(live.setRadioColour).toHaveBeenCalledWith(1, 'pink')
    expect(wrapper.find('[data-test="radio-colours-1"]').exists()).toBe(false)
  })

  it('frames a radio that receives in its colour, and in red on the guard', async () => {
    const wrapper = livePage()
    const receiving = live.radios[1] as { speaking: string | null; speakingGuard: boolean }
    receiving.speaking = 'Zip'
    await wrapper.vm.$nextTick()
    const frame = () => wrapper.findAll('[data-test="live-radio"]')[1].element as HTMLElement
    expect(frame().style.borderColor).toBe('#f97316')
    expect(frame().className).not.toContain('border-green-500')

    receiving.speakingGuard = true
    await wrapper.vm.$nextTick()
    expect(frame().style.borderColor).toBe('')
    expect(frame().className).toContain('border-red-500')
    receiving.speaking = null
    receiving.speakingGuard = false
  })
})

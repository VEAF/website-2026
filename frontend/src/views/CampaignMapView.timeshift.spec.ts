// @vitest-environment happy-dom
// The timeshift of the live campaign map (VMCT FEAT-SITAC-FLIGHT-RECORDING 08): going back, the bar, coming back live,
// catching up, the role, and nothing live drawn over the moment shown.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { resetCampaignScope, useCampaignScope } from '@/composables/useCampaignScope'
import CampaignMapView from '@/views/CampaignMapView.vue'
import type { CampaignData } from '@/types/campaign'
import type { RecordingStatus } from '@/types/sitacRecording'
import type { ReplayInfo, ReplayWindow } from '@/types/sitacReplay'

vi.mock('@/api/campaign', () => ({ getCampaign: vi.fn(), openCampaignLease: vi.fn(), getCampaignLive: vi.fn() }))
vi.mock('@/api/sitacRecording', () => ({ getRecordingStatus: vi.fn(), dropMark: vi.fn(), saveRecordingBuffer: vi.fn() }))
vi.mock('@/api/sitacReplay', () => ({
  getReplayInfo: vi.fn(),
  getReplayWindow: vi.fn(),
  getRecordingRadio: vi.fn(),
  getBufferRadio: vi.fn(async () => ({ transmissions: [], note: null })),
  getBufferAudio: vi.fn(async () => Promise.reject(new Error('no audio in the tests'))),
}))
const auth = vi.hoisted(() => ({ canSendRadio: false, user: null as { roles: string[] } | null }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
import { getCampaign } from '@/api/campaign'
import { getRecordingStatus } from '@/api/sitacRecording'
import { getBufferRadio, getReplayInfo, getReplayWindow } from '@/api/sitacReplay'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
})

const KEY = 'server:prive1'
// the real time of the test: the buffer holds from 12:00:00 to 12:19:50 (on disk 10 s behind)
const NOW = Date.parse('2026-12-19T12:20:00Z')
const T0 = Date.parse('2026-12-19T12:00:00Z') / 1000
const END = '2026-12-19T12:19:50Z'

const LIVE: CampaignData = {
  key: KEY,
  server_name: 'Privé 1',
  campaign: 'Training',
  theatre: 'Caucasus',
  kind: 'server',
  view: 'advanced',
  realtime: false,
  updated_at: null,
  age_seconds: 0,
  stale: false,
  server_status: 'Running',
  sitac: { live_only: true, theatre: 'Caucasus', zones: [], units: [{ name: 'Live SAM', kind: 'ground', side: 'red', lat: 42, lon: 42 }] },
} as unknown as CampaignData

function status(extra: Partial<RecordingStatus> = {}): RecordingStatus {
  return {
    available: true,
    off: false,
    recording: false,
    can_record: false,
    can_watch_buffer: true,
    server_id: 7,
    buffering: true,
    buffer_minutes: 120,
    buffer: { since: '2026-12-19T12:00:00Z', until: END, segments: [{ since: '2026-12-19T12:00:00Z', until: END }] },
    ...extra,
  } as RecordingStatus
}

const INFO: ReplayInfo = {
  kind: 'buffer',
  id: 7,
  server_name: 'Privé 1',
  key: KEY,
  mission: 'Training',
  theatre: 'Caucasus',
  status: null,
  origin: null,
  by: null,
  since: '2026-12-19T12:00:00Z',
  until: END,
  segments: [{ since: '2026-12-19T12:00:00Z', until: END }],
  views: ['blue', 'red', 'game_master'],
  radio: 'none',
  radio_note: null,
  can_save: false,
  marks: [{ t: '2026-12-19T12:10:00Z', text: 'merge', by: 'Zip' }],
  window_s: 600,
}

// one AI aircraft flies east in the recording, 0.001° a second: its longitude says the moment shown
const lonAt = (t: number) => 41 + (t - T0) * 0.001
function windowOf(since: number, until: number): ReplayWindow {
  const tables = (t: number) => ({
    players: [],
    players_age_seconds: 0.5,
    aircraft: [{ name: 'Magic 1-1', kind: 'aircraft', side: 'blue', lat: 42, lon: lonAt(t) }],
    weapons: [],
    units: [],
    units_age_seconds: 0.5,
  })
  const lines: ReplayWindow['lines'] = []
  for (let t = Math.ceil(since) + 1; t <= until; t += 1) lines.push({ t, type: 'frame', view: 'blue', full: true, data: tables(t) })
  return {
    since,
    until,
    objects: { zones: [{ id: 1, name: 'Recorded zone', side: 'blue' }], notes: [], cards: [] },
    frame: tables(since),
    mission: { name: 'Training', theatre: 'Caucasus' },
    lines,
  }
}

// the workspace is not drawn here: what it is given, and its slots
let shown: { data: CampaignData; sitac: { units?: { name?: string; lon?: number }[] } } | null = null
const Workspace = defineComponent({
  props: { data: Object, sitac: Object, model: Object, timeshift: Boolean, replaySpeakers: Array },
  setup(props, { slots }) {
    return () => {
      shown = { data: props.data as CampaignData, sitac: props.sitac as never }
      return h('div', { 'data-testid': 'workspace', 'data-timeshift': String(props.timeshift) }, [
        slots.realtime?.(),
        slots.banners?.(),
        slots.timebar?.(),
      ])
    }
  },
})

const unitNames = () => (shown?.sitac.units ?? []).map((u) => u.name)
const shownLon = () => shown?.sitac.units?.find((u) => u.name === 'Magic 1-1')?.lon

async function mountView() {
  const wrapper = mount(CampaignMapView, {
    props: { campaignKey: KEY },
    global: { stubs: { CampaignWorkspace: Workspace, RouterLink: { template: '<a><slot /></a>' } } },
  })
  await flushPromises()
  return wrapper
}

/** Real time passes, the clocks ticking. */
async function pass(ms: number) {
  for (let done = 0; done < ms; done += 100) await vi.advanceTimersByTimeAsync(100)
  await flushPromises()
}

describe('CampaignMapView, timeshift', () => {
  beforeEach(() => {
    store.clear()
    resetCampaignScope()
    vi.clearAllMocks()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    vi.setSystemTime(NOW)
    shown = null
    vi.mocked(getCampaign).mockResolvedValue(LIVE)
    vi.mocked(getRecordingStatus).mockResolvedValue(status())
    vi.mocked(getReplayInfo).mockResolvedValue(INFO)
    vi.mocked(getReplayWindow).mockImplementation(async (_source, _view, since, until) => windowOf(since, until))
  })
  afterEach(() => vi.useRealTimers())

  it('shows nothing to whoever may not watch the buffer', async () => {
    // GIVEN a visitor without ROLE_SITAC_BUFFER
    vi.mocked(getRecordingStatus).mockResolvedValue(status({ can_watch_buffer: false, server_id: null }))

    // WHEN the live map opens
    const wrapper = await mountView()

    // THEN no time bar, and the buffer is never read
    expect(wrapper.find('[data-testid="timeshift"]').exists()).toBe(false)
    expect(getReplayInfo).not.toHaveBeenCalled()
  })

  it('goes back 30 s, plays at ×1 in the past with nothing live drawn over it, and comes back live', async () => {
    // GIVEN the live map, the slim bar of the buffer ending on DIRECT
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="timeshift-live"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="timeshift-live-label"]').text()).toBe('DIRECT')
    expect(shown?.data.campaign).toBe('Training')
    expect(unitNames()).not.toContain('Magic 1-1')
    // the mark shows on it, with its author
    expect(wrapper.find('[data-testid="timeshift-mark"]').attributes('title')).toBe('merge — Zip')

    // WHEN the visitor steps back
    await wrapper.find('[data-testid="timeshift-back"]').trigger('click')
    await flushPromises()

    // THEN the map shows the buffer 30 s ago, and only it: the live unit is gone, the recorded aircraft is there
    const back = NOW / 1000 - 30
    expect(shown?.data.key).toBe(KEY)
    expect(unitNames()).toEqual(['Magic 1-1'])
    expect(shownLon()).toBeCloseTo(lonAt(back), 3)
    expect(wrapper.find('[data-testid="timeshift-banner"]').text()).toContain('Différé −0:30')
    expect(wrapper.find('[data-testid="timeshift-go-live"]').exists()).toBe(true)
    // the SITAC's objects are those recorded, read-only
    const control = useCampaignControl()
    expect(control.binding.value?.controller).toBe(false)
    expect(control.zones.value.map((z) => z.name)).toEqual(['Recorded zone'])

    // WHEN 10 s pass at ×1
    await pass(10_000)

    // THEN it played on, still 30 s behind
    expect(shownLon()).toBeCloseTo(lonAt(back + 10), 2)
    expect(wrapper.find('[data-testid="timeshift-banner"]').text()).toContain('Différé −0:30')

    // WHEN a second step back
    await wrapper.find('[data-testid="replay-back"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="timeshift-banner"]').text()).toContain('Différé −1:00')

    // WHEN DIRECT
    const bind = vi.spyOn(control, 'bind')
    await wrapper.find('[data-testid="timeshift-go-live"]').trigger('click')
    await flushPromises()

    // THEN the live map again, its objects bound again
    expect(wrapper.find('[data-testid="timeshift-live"]').exists()).toBe(true)
    expect(unitNames()).not.toContain('Magic 1-1')
    expect(bind).toHaveBeenCalledWith(null)
    expect(bind.mock.calls.at(-1)?.[0]).toMatchObject({ key: KEY })
  })

  it('feeds the radar from the moment shown: its switch, its clock, its trail read from the past (FEAT-SITAC-REPLAY-LIVE-TOOLS 10)', async () => {
    // GIVEN the live map without real time, the radar left on
    const scope = useCampaignScope()
    scope.setRadar(true)
    const wrapper = await mountView()
    expect(wrapper.find('[data-testid="radar-toggle"]').exists()).toBe(false)
    expect(scope.replay.value).toBeNull()

    // WHEN the visitor steps back
    await wrapper.find('[data-testid="timeshift-back"]').trigger('click')
    await flushPromises()

    // THEN the radar is offered and draws the moment shown: its time is the timeshift's clock, the window read from a
    // trail before it, the recorded aircraft at hand in the past
    expect(wrapper.find('[data-testid="radar-toggle"]').exists()).toBe(true)
    expect(scope.on.value).toBe(true)
    const back = NOW - 30_000
    expect(scope.replay.value?.now()).toBe(back)
    expect(scope.contacts.value).toEqual([])
    const asked = vi.mocked(getReplayWindow).mock.calls.map((c) => c[2])
    expect(asked).toContain(back / 1000 - 60)
    // (its feed was half a second old when it was read: the aircraft was that much further)
    const [past] = scope.replay.value!.past([back - 20_000])
    expect(past?.units?.find((u) => u.name === 'Magic 1-1')?.lon).toBeCloseTo(lonAt(back / 1000 - 19.5), 6)

    // WHEN DIRECT: the radar is the live one again, and goes with the real time off
    await wrapper.find('[data-testid="timeshift-go-live"]').trigger('click')
    await flushPromises()
    expect(scope.replay.value).toBeNull()
    expect(wrapper.find('[data-testid="radar-toggle"]').exists()).toBe(false)
  })

  it('goes 30 s before a mark clicked on the bar', async () => {
    // GIVEN the live map
    const wrapper = await mountView()

    // WHEN the mark is clicked
    await wrapper.find('[data-testid="timeshift-mark"]').trigger('click')
    await flushPromises()

    // THEN the map shows 30 s before it
    expect(shownLon()).toBeCloseTo(lonAt(Date.parse('2026-12-19T12:10:00Z') / 1000 - 30), 3)
  })

  it('draws the radio traffic under the live bar, and a click on it goes 2 s before it', async () => {
    // GIVEN a buffer with the gateway's radio, one blue call at 12:05
    vi.mocked(getReplayInfo).mockResolvedValue({ ...INFO, radio: 'gateway' })
    vi.mocked(getBufferRadio).mockResolvedValue({
      transmissions: [
        { id: 7, started_at: '2026-12-19T12:05:00Z', ended_at: '2026-12-19T12:05:03Z', coalition: 2, sender: 'Zip', unit: null, frequency_mhz: 251, kind: 'srs' },
      ],
      note: null,
    })
    const wrapper = await mountView()
    // THEN the live bar shows it, its radio read once for the whole buffer
    expect(getBufferRadio).toHaveBeenCalledTimes(1)
    const tick = wrapper.find('[data-testid="radio-tick"]')
    expect(tick.attributes('title')).toBe('1 message radio — Zip — 251.000 MHz')

    // WHEN it is clicked
    await tick.trigger('click')
    await flushPromises()

    // THEN the map shows 2 s before it
    expect(shownLon()).toBeCloseTo(lonAt(Date.parse('2026-12-19T12:05:00Z') / 1000 - 2), 3)
    // and the shifted bar shows it too
    expect(wrapper.find('[data-testid="replay-timebar"] [data-testid="radio-tick"]').exists()).toBe(true)
  })

  it('drops the live objects the moment it shifts, though the past is not read yet', async () => {
    // GIVEN the live map, its objects bound live, and the past's windows slow to come
    const wrapper = await mountView()
    const control = useCampaignControl()
    expect(control.binding.value?.key).toBe(KEY)
    vi.mocked(getReplayWindow).mockImplementation(() => new Promise(() => {}))

    // WHEN the visitor steps back
    await wrapper.find('[data-testid="timeshift-back"]').trigger('click')
    await flushPromises()

    // THEN nothing live is bound: no live object shown nor editable over the past
    expect(control.binding.value).toBeNull()
  })

  it('a click at the end of the bar stays just behind live, not at the oldest moment', async () => {
    // GIVEN the live map, the bar 100 px wide
    const wrapper = await mountView()
    const segment = wrapper.findAll('[data-testid="timeshift-segment"]').at(-1)!
    segment.element.getBoundingClientRect = () => ({ left: 0, width: 100, top: 0, height: 8 }) as DOMRect

    // WHEN its last pixel is clicked
    await segment.trigger('click', { clientX: 100 })
    await flushPromises()

    // THEN the map shows 15 s before the end of the buffer (12:19:50)
    expect(shownLon()).toBeCloseTo(lonAt(Date.parse('2026-12-19T12:19:35Z') / 1000), 3)
  })

  it('catches up faster than ×1 and comes back live by itself', async () => {
    // GIVEN the map shifted 30 s back
    const wrapper = await mountView()
    await wrapper.find('[data-testid="timeshift-back"]').trigger('click')
    await flushPromises()

    // WHEN it plays at ×8 until it reaches the end of the buffer
    await wrapper.find('[data-testid="replay-speed-8"]').trigger('click')
    await pass(4_000)

    // THEN it is live again
    expect(wrapper.find('[data-testid="timeshift-live"]').exists()).toBe(true)
    expect(unitNames()).not.toContain('Magic 1-1')
  })

  it('reads the buffer more often while shifted', async () => {
    // GIVEN the live map: the buffer read once at the start
    const wrapper = await mountView()
    const reads = vi.mocked(getReplayInfo).mock.calls.length

    // WHEN shifted for 11 s
    await wrapper.find('[data-testid="timeshift-back"]').trigger('click')
    await pass(11_000)

    // THEN it was read again at least twice (every 5 s), so the clock never runs past what it holds
    expect(vi.mocked(getReplayInfo).mock.calls.length - reads).toBeGreaterThanOrEqual(2)
  })
})

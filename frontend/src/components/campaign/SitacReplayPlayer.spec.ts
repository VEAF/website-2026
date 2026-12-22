// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import SitacReplayPlayer from '@/components/campaign/SitacReplayPlayer.vue'
import { resetCampaignScope, useCampaignScope } from '@/composables/useCampaignScope'
import type { ReplayInfo, ReplayWindow } from '@/types/sitacReplay'

vi.mock('@/api/sitacReplay', () => ({
  getReplayInfo: vi.fn(),
  getReplayWindow: vi.fn(),
  getRecordingRadio: vi.fn(),
  getBufferRadio: vi.fn(async () => ({ transmissions: [], note: null })),
  getBufferAudio: vi.fn(),
  addRecordingMark: vi.fn(async () => ({ t: SINCE, text: 'x', by: 'Zip' })),
}))
vi.mock('@/api/sitacRecording', () => ({
  saveRecordingBuffer: vi.fn(async () => 9),
  dropMark: vi.fn(async () => ({ t: SINCE, text: 'x', by: 'Zip' })),
}))
const toast = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
import { addRecordingMark, getBufferRadio, getRecordingRadio, getReplayInfo, getReplayWindow } from '@/api/sitacReplay'
import { dropMark, saveRecordingBuffer } from '@/api/sitacRecording'

const SINCE = '2026-12-19T12:00:00Z'
const T0 = Date.parse(SINCE) / 1000

function info(kind: 'recording' | 'buffer', extra: Partial<ReplayInfo> = {}): ReplayInfo {
  return {
    kind,
    id: 1,
    server_name: 'Privé 1',
    key: 'server:prive1',
    mission: 'Démo',
    theatre: 'Caucasus',
    status: 'saved',
    origin: 'recorder',
    by: 'Zip',
    since: SINCE,
    until: '2026-12-19T12:20:00Z',
    segments: [{ since: SINCE, until: '2026-12-19T12:20:00Z' }],
    views: ['blue', 'red', 'game_master'],
    radio: 'saved',
    radio_note: null,
    can_save: false,
    window_s: 600,
    ...extra,
  }
}

function windowOf(since: number, until: number): ReplayWindow {
  return {
    since,
    until,
    objects: { zones: [], notes: [], cards: [] },
    frame: null,
    mission: { name: 'Démo', theatre: 'Caucasus' },
    lines: [{ t: since, type: 'frame', full: true, data: { players: [], units: [] } }],
  }
}

// --- a recording as the recorder writes it (the buffer of Privé 2, 2026-12-19): a whole frame at a window's start and
// every 10 s, the moving part alone (players, aircraft, weapons) every 2 s. One AI aircraft flies east, 0.001° of
// longitude a second: its longitude says the moment the map shows.
const LON0 = 56
const lonAt = (t: number) => LON0 + (t - T0) * 0.001

function liveTables(t: number, full: boolean): Record<string, unknown> {
  const aircraft = [{ name: 'Magic 1-1', group: 'Magic 1', type: 'E-2C', side: 'blue', kind: 'aircraft', lat: 24.38, lon: lonAt(t), heading: 90 }]
  const moving = { players: [], players_age_seconds: 0.8, aircraft, weapons: [] }
  return full ? { ...moving, units: [], units_age_seconds: 0.2, airfields: [] } : moving
}

function flightWindow(since: number, until: number): ReplayWindow {
  const lines: ReplayWindow['lines'] = []
  for (let t = Math.floor(since / 2) * 2 + 2; t <= until; t += 2) lines.push({ t, type: 'frame', view: 'game_master', full: t % 10 === 0, data: liveTables(t, t % 10 === 0) })
  return { since, until, objects: { zones: [], notes: [], cards: [] }, frame: liveTables(since, true), mission: { name: 'Démo', theatre: 'Caucasus' }, lines }
}

// the windows asked and not answered yet: the test answers them, in the order it chooses
let waiting: { since: number; until: number; answer: () => void }[] = []
function slowWindows() {
  waiting = []
  vi.mocked(getReplayWindow).mockImplementation(
    (_source, _view, since, until) => new Promise((resolve) => waiting.push({ since, until, answer: () => resolve(flightWindow(since, until)) })),
  )
}
async function answer(since: number) {
  const index = waiting.findIndex((w) => w.since === since)
  expect(index, `a window asked from ${since - T0} s`).toBeGreaterThanOrEqual(0)
  const [w] = waiting.splice(index, 1)
  w.answer()
  await flushPromises()
}

// the map itself is not drawn here: its slots and what it is given
let shownSitac: { units?: { name?: string; lon?: number }[]; weather?: unknown; players?: unknown[] } | null = null
const Workspace = defineComponent({
  props: { side: { type: String, default: null }, ownSideOnly: Boolean, replaySpeakers: { type: Array, default: () => [] }, sitac: { type: Object, default: null } },
  setup(props, { slots }) {
    return () => {
      shownSitac = props.sitac as typeof shownSitac
      return h('div', { 'data-testid': 'workspace', 'data-side': props.side ?? 'all' }, [slots.realtime?.(), slots.profile?.(), slots.banners?.(), slots.overlay?.(), slots.timebar?.()])
    }
  },
})

/** The longitude of the aircraft on the map, the moment it shows. */
const shownLon = () => shownSitac?.units?.find((u) => u.name === 'Magic 1-1')?.lon

function mountPlayer(kind: 'recording' | 'buffer') {
  return mount(SitacReplayPlayer, {
    props: { kind, id: 1 },
    global: { stubs: { CampaignWorkspace: Workspace, RouterLink: { template: '<a><slot /></a>' } } },
  })
}

describe('SitacReplayPlayer', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    resetCampaignScope()
    vi.clearAllMocks()
    vi.mocked(getReplayWindow).mockImplementation(async (_source, _view, since, until) => windowOf(since, until))
    vi.mocked(getRecordingRadio).mockResolvedValue({
      tracks: [
        { side: 'blue', since: SINCE, until: '2026-12-19T12:20:00Z', url: '/blue.ogg' },
        { side: 'red', since: SINCE, until: '2026-12-19T12:20:00Z', url: '/red.ogg' },
      ],
      transmissions: [],
    })
  })

  it("opens a recording at its start in the game master's view", async () => {
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording'))
    const wrapper = mountPlayer('recording')
    await flushPromises()
    expect(getReplayWindow).toHaveBeenCalledWith({ kind: 'recording', id: 1 }, 'game_master', T0, T0 + 120)
    expect(wrapper.get('[data-testid="workspace"]').attributes('data-side')).toBe('all')
    expect(wrapper.get('[data-testid="replay-clock"]').text()).not.toBe('')
  })

  it('reads the window again for the view the profile and the side choose, and the radio follows a side', async () => {
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording'))
    const wrapper = mountPlayer('recording')
    await flushPromises()
    // Maître de jeu first: no side to choose
    expect((wrapper.get('[data-testid="profile-select"]').element as HTMLSelectElement).value).toBe('full')
    expect(wrapper.find('[data-testid="replay-side"]').exists()).toBe(false)
    vi.mocked(getReplayWindow).mockClear()

    // GIVEN Pilote: the blue view
    await wrapper.get('[data-testid="profile-select"]').setValue('advanced')
    await flushPromises()
    expect(getReplayWindow).toHaveBeenCalledWith({ kind: 'recording', id: 1 }, 'blue', T0, T0 + 120)
    // WHEN the red side is chosen
    await wrapper.get('[data-testid="replay-side"]').setValue('red')
    await flushPromises()
    expect(getReplayWindow).toHaveBeenCalledWith({ kind: 'recording', id: 1 }, 'red', T0, T0 + 120)
    expect(wrapper.get('[data-testid="workspace"]').attributes('data-side')).toBe('red')
    expect((wrapper.get('[data-testid="replay-radio-side"]').element as HTMLSelectElement).value).toBe('red')
  })

  it('feeds the radar from the recorded frames: the window read from as far back as the trail, the past at hand', async () => {
    // GIVEN the radar switched on, a buffer opening on its last ten minutes
    const scope = useCampaignScope()
    scope.setRadar(true)
    slowWindows()
    vi.mocked(getReplayInfo).mockResolvedValue(info('buffer', { radio: 'none' }))
    const wrapper = mountPlayer('buffer')
    await flushPromises()
    // THEN the switch shows, and the window starts a trail (60 s) before the clock
    expect(wrapper.find('[data-testid="radar-toggle"]').exists()).toBe(true)
    expect(scope.on.value).toBe(true)
    expect(waiting.map((w) => w.since - T0)).toEqual([540])
    await answer(T0 + 540)
    // the radar's time is the clock's, and the pictures before it are read from the window
    const replay = scope.replay.value!
    expect(replay.now()).toBe((T0 + 600) * 1000)
    const [before, earlier] = replay.past([(T0 + 590) * 1000, (T0 + 500) * 1000])
    expect((before?.units ?? []).find((u) => u.name === 'Magic 1-1')?.lon).toBeCloseTo(lonAt(T0 + 590))
    expect(earlier).toBeNull()
    wrapper.unmount()
    expect(scope.replay.value).toBeNull()
  })

  it('places the aircraft at the very moment shown, between two recorded frames, and so its past', async () => {
    // GIVEN a recording made every 2 s, its feed 0.8 s old when it was read
    vi.mocked(getReplayWindow).mockImplementation(async (_source, _view, since, until) => flightWindow(since, until))
    vi.mocked(getReplayInfo).mockResolvedValue(info('buffer', { radio: 'none' }))
    const wrapper = mountPlayer('buffer')
    await flushPromises()
    const replay = useCampaignScope().replay.value!
    expect(replay.playing()).toBe(false)
    // WHEN the moment is one of a frame THEN the aircraft is 0.8 s further than the feed says: the moment's own place
    const place = () => replay.places()!.get(`24.38,${shownLon()}`)!
    const shownAt = replay.now() / 1000
    expect(place().pos[1]).toBeCloseTo(shownLon()! + 0.0008, 6)
    expect(shownAt).toBe(T0 + 600)
    const [past] = replay.past([(T0 + 603) * 1000])
    // (recorded at 602 with the feed of 601.2)
    expect(past!.units!.find((u) => u.name === 'Magic 1-1')!.lon).toBeCloseTo(lonAt(T0 + 603.8), 6)
    wrapper.unmount()
  })

  it("reads the window again from the trail's past when the radar is switched on, the map kept meanwhile", async () => {
    slowWindows()
    vi.mocked(getReplayInfo).mockResolvedValue(info('buffer', { radio: 'none' }))
    mountPlayer('buffer')
    await flushPromises()
    await answer(T0 + 600)
    expect(shownLon()).toBeCloseTo(lonAt(T0 + 600))

    useCampaignScope().setRadar(true)
    await flushPromises()
    expect(waiting.map((w) => w.since - T0)).toEqual([540])
    expect(shownLon()).toBeCloseTo(lonAt(T0 + 600))
    await answer(T0 + 540)
    expect(shownLon()).toBeCloseTo(lonAt(T0 + 600))
  })

  it('gives the Météo and Pilotes panels what the frame recorded (FEAT-SITAC-REPLAY-LIVE-TOOLS 09)', async () => {
    const weather = { qnh_hpa: 1013, wind_from_mag: 270, wind_kt: 12 }
    const players = [{ name: 'Enfield 1-1', playerName: 'Zip', coalition: 'blue', unitType: 'F-16C_50', latitude: 42, longitude: 42 }]
    vi.mocked(getReplayWindow).mockImplementation(async (_source, _view, since, until) => ({
      ...windowOf(since, until),
      lines: [{ t: since, type: 'frame', full: true, data: { players, units: [], weather } }],
    }))
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording', { radio: 'none' }))
    mountPlayer('recording')
    await flushPromises()
    expect(shownSitac?.weather).toEqual(weather)
    expect(shownSitac?.players).toHaveLength(1)
  })

  it("shows the recorded radio's panel, the frequencies of the period read-only", async () => {
    vi.mocked(getRecordingRadio).mockResolvedValue({
      tracks: [{ side: 'blue', since: SINCE, until: '2026-12-19T12:20:00Z', url: '/blue.ogg' }],
      transmissions: [
        { id: 1, started_at: SINCE, ended_at: '2026-12-19T12:00:20Z', coalition: 2, sender: 'Paluche', unit: 'F-16C_50', frequency_mhz: 290, kind: 'srs' },
      ],
    })
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording'))
    const wrapper = mountPlayer('recording')
    await flushPromises()
    const rows = wrapper.findAll('[data-testid="replay-radio-frequency"]')
    expect(rows.map((r) => r.text())).toEqual([expect.stringContaining('290.000 AM')])
    // the clock at the start: Paluche speaks, his frequency lit
    expect(rows[0].attributes('data-speaking')).toBe('true')
    expect(wrapper.get('[data-testid="replay-radio-speaker"]').text()).toBe('Paluche')
  })

  it('says a recording has no radio', async () => {
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording', { radio: 'none' }))
    const wrapper = mountPlayer('recording')
    await flushPromises()
    expect(wrapper.find('[data-testid="replay-no-radio"]').exists()).toBe(true)
    expect(getRecordingRadio).not.toHaveBeenCalled()
  })

  it('opens a buffer on its last ten minutes and saves the stretch marked', async () => {
    vi.mocked(getReplayInfo).mockResolvedValue(info('buffer', { radio: 'gateway', can_save: true }))
    const wrapper = mountPlayer('buffer')
    await flushPromises()
    expect(getReplayWindow).toHaveBeenCalledWith({ kind: 'buffer', id: 1 }, 'game_master', T0 + 600, T0 + 720)

    const tools = wrapper.get('[data-testid="replay-selection-tools"]')
    const [start, end] = tools.findAll('button')
    await start.trigger('click')
    await wrapper.get('[data-testid="replay-forward"]').trigger('click')
    await end.trigger('click')
    const save = wrapper.findAll('button').find((b) => b.text().includes('Sauvegarder'))
    expect(save).toBeDefined()
    await save!.trigger('click')
    await flushPromises()
    expect(saveRecordingBuffer).toHaveBeenCalledWith('server:prive1', {
      since: '2026-12-19T12:10:00.000Z',
      until: '2026-12-19T12:10:30.000Z',
    })
    expect(toast.success).toHaveBeenCalled()
  })
  it("reads a buffer's radio for the whole time bar once, draws it, then reads only what the buffer gained", async () => {
    // GIVEN a buffer of 20 minutes with the gateway's radio: two blue calls close together
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      vi.mocked(getReplayInfo).mockResolvedValue(info('buffer', { radio: 'gateway' }))
      vi.mocked(getBufferRadio).mockResolvedValue({
        transmissions: [
          { id: 7, started_at: '2026-12-19T12:15:00Z', ended_at: '2026-12-19T12:15:03Z', coalition: 2, sender: 'Zip', unit: null, frequency_mhz: 251, kind: 'srs' },
          { id: 8, started_at: '2026-12-19T12:15:10Z', ended_at: '2026-12-19T12:15:12Z', coalition: 2, sender: 'Rex', unit: null, frequency_mhz: 251, kind: 'srs' },
        ],
        note: null,
      })
      const wrapper = mountPlayer('buffer')
      await flushPromises()
      // THEN the radio of the whole bar is asked once, the windows read meanwhile asking nothing more
      expect(getBufferRadio).toHaveBeenCalledTimes(1)
      expect(getBufferRadio).toHaveBeenCalledWith(1, T0, T0 + 1200 + 30, 'blue')
      // and it is one band under the time bar
      expect(wrapper.findAll('[data-testid="radio-band"]')).toHaveLength(1)

      // WHEN the time axis is read again, the buffer grown by a minute
      vi.mocked(getReplayInfo).mockResolvedValue(info('buffer', { radio: 'gateway', segments: [{ since: SINCE, until: '2026-12-19T12:21:00Z' }] }))
      await vi.advanceTimersByTimeAsync(30_000) // the player's BUFFER_REFRESH_MS
      await flushPromises()
      // THEN only from a little before the end of the last read
      expect(getBufferRadio).toHaveBeenLastCalledWith(1, T0 + 1200 - 60, T0 + 1260 + 30, 'blue')

      // WHEN the red radio is chosen
      vi.mocked(getBufferRadio).mockClear()
      await wrapper.get('[data-testid="replay-radio-side"]').setValue('red')
      await flushPromises()
      // THEN the whole bar is read again for red
      expect(getBufferRadio).toHaveBeenCalledWith(1, T0, T0 + 1260 + 30, 'red')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks no more of the buffer's radio once the player is closed during a read", async () => {
    // GIVEN a buffer whose radio is slow to come
    vi.mocked(getReplayInfo).mockResolvedValue(info('buffer', { radio: 'gateway' }))
    let answer: (value: { transmissions: []; note: null }) => void = () => {}
    vi.mocked(getBufferRadio).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    const wrapper = mountPlayer('buffer')
    await flushPromises()
    expect(getBufferRadio).toHaveBeenCalledTimes(1)
    // WHEN the player is closed, then the read comes back
    wrapper.unmount()
    answer({ transmissions: [], note: null })
    await flushPromises()
    // THEN nothing more is asked
    expect(getBufferRadio).toHaveBeenCalledTimes(1)
  })

  it('shows the window of where the clock is, whatever the order the slow site answers in (the units do not jump back)', async () => {
    // GIVEN a recording open at its start, its first window read
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording', { radio: 'none' }))
    slowWindows()
    const wrapper = mountPlayer('recording')
    await flushPromises()
    await answer(T0)
    expect(shownLon()).toBeCloseTo(lonAt(T0), 6)

    // WHEN the slider goes to 5 min, then back to 3 min 20 before the first answer comes, and the site answers the
    // second jump before the first
    const slider = wrapper.get('[data-testid="replay-slider"]')
    await slider.setValue(300_000)
    await slider.setValue(200_000)
    await flushPromises()
    expect(waiting.map((w) => w.since - T0)).toEqual([300]) // one read at a time
    await answer(T0 + 300)
    // the 5 min window no longer holds the clock: it is not shown (the map stays on the last moment read before the
    // clock), the 3 min 20 one is asked
    expect(shownLon()).toBeLessThanOrEqual(lonAt(T0 + 200))
    expect(waiting.map((w) => w.since - T0)).toEqual([200])
    await answer(T0 + 200)

    // THEN the map shows the aircraft where it was at 3 min 20
    expect(shownLon()).toBeCloseTo(lonAt(T0 + 200), 6)
  })

  it('paused, a jump ahead then quickly back to the start keeps the units at the start (David, 2026-12-19)', async () => {
    // GIVEN a recording paused at its start, its first window read
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording', { radio: 'none' }))
    slowWindows()
    const wrapper = mountPlayer('recording')
    await flushPromises()
    await answer(T0)
    const slider = wrapper.get('[data-testid="replay-slider"]')

    // WHEN the slider goes to 5 min and back to the start before the 5 min window comes back
    await slider.setValue(300_000)
    await slider.setValue(0)
    await flushPromises()
    await answer(T0 + 300)

    // THEN the map still shows the start, and nothing more is asked
    expect(shownLon()).toBeCloseTo(lonAt(T0), 6)
    expect(waiting).toEqual([])
  })

  it('asks one window at a time while the clock runs past a slow answer, and the aircraft only moves forward', async () => {
    // GIVEN a recording playing at ×8 from its start, its first window read
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
    try {
      vi.mocked(getReplayInfo).mockResolvedValue(info('recording', { radio: 'none' }))
      slowWindows()
      const wrapper = mountPlayer('recording')
      await flushPromises()
      await answer(T0)
      await wrapper.get('[data-testid="replay-speed-8"]').trigger('click')
      await wrapper.get('[data-testid="replay-toggle"]').trigger('click')

      // WHEN the clock runs 3 min of the recording (22.5 s at ×8) while the site does not answer
      const seen: number[] = []
      for (let i = 0; i < 225; i++) {
        await vi.advanceTimersByTimeAsync(100)
        seen.push(shownLon()!)
        // THEN never more than one window on its way
        expect(waiting.length).toBeLessThanOrEqual(1)
      }
      // the site answers: the window ahead takes over, and the next one is read
      while (waiting.length) await answer(waiting[0].since)
      seen.push(shownLon()!)

      // THEN the aircraft never went back, and it is where the clock is
      for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1])
      expect(seen.at(-1)).toBeGreaterThan(lonAt(T0 + 120))
    } finally {
      vi.useRealTimers()
    }
  })

  it('« Marquer » drops a mark at the moment shown: in the buffer, or added to the saved recording', async () => {
    // GIVEN the buffer's player of a recorder, at its last ten minutes
    vi.mocked(getReplayInfo).mockResolvedValue(info('buffer', { radio: 'none', can_mark: true }))
    const buffer = mountPlayer('buffer')
    await flushPromises()
    await buffer.get('[data-testid="mark-toggle"]').trigger('click')
    expect(buffer.get('[data-testid="mark-when"]').text()).toContain('le moment affiché')
    await buffer.get('[data-testid="mark-text"]').setValue('merge')
    await buffer.get('[data-testid="mark-form"]').trigger('submit')
    await flushPromises()
    // THEN it goes in the buffer, at the moment shown, and the marks are read again
    expect(dropMark).toHaveBeenCalledWith('server:prive1', 'merge', (T0 + 600) * 1000)
    expect(getReplayInfo).toHaveBeenCalledTimes(2)

    // GIVEN a saved recording, at its start
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording', { radio: 'none', id: 4, can_mark: true }))
    const saved = mountPlayer('recording')
    await flushPromises()
    await saved.get('[data-testid="mark-toggle"]').trigger('click')
    await saved.get('[data-testid="mark-text"]').setValue('RTB')
    await saved.get('[data-testid="mark-form"]').trigger('submit')
    await flushPromises()
    expect(addRecordingMark).toHaveBeenCalledWith(4, 'RTB', T0 * 1000)
  })

  it('offers no « Marquer » to whoever may not mark', async () => {
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording', { radio: 'none' }))
    const wrapper = mountPlayer('recording')
    await flushPromises()
    expect(wrapper.find('[data-testid="mark-toggle"]').exists()).toBe(false)
  })
})

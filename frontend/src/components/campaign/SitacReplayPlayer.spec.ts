// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import SitacReplayPlayer from '@/components/campaign/SitacReplayPlayer.vue'
import type { ReplayInfo, ReplayWindow } from '@/types/sitacReplay'

vi.mock('@/api/sitacReplay', () => ({
  getReplayInfo: vi.fn(),
  getReplayWindow: vi.fn(),
  getRecordingRadio: vi.fn(),
  getBufferRadio: vi.fn(async () => ({ transmissions: [], note: null })),
  getBufferAudio: vi.fn(),
}))
vi.mock('@/api/sitacRecording', () => ({ saveRecordingBuffer: vi.fn(async () => 9) }))
const toast = { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
import { getRecordingRadio, getReplayInfo, getReplayWindow } from '@/api/sitacReplay'
import { saveRecordingBuffer } from '@/api/sitacRecording'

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

// the map itself is not drawn here: its slots and what it is given
const Workspace = defineComponent({
  props: { side: { type: String, default: null }, ownSideOnly: Boolean, replaySpeakers: { type: Array, default: () => [] } },
  setup(props, { slots }) {
    return () =>
      h('div', { 'data-testid': 'workspace', 'data-side': props.side ?? 'all' }, [slots.profile?.(), slots.banners?.(), slots.timebar?.()])
  },
})

function mountPlayer(kind: 'recording' | 'buffer') {
  return mount(SitacReplayPlayer, {
    props: { kind, id: 1 },
    global: { stubs: { CampaignWorkspace: Workspace, RouterLink: { template: '<a><slot /></a>' } } },
  })
}

describe('SitacReplayPlayer', () => {
  beforeEach(() => {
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

  it('reads the window again for the view chosen, and the radio follows a side', async () => {
    vi.mocked(getReplayInfo).mockResolvedValue(info('recording'))
    const wrapper = mountPlayer('recording')
    await flushPromises()
    vi.mocked(getReplayWindow).mockClear()

    await wrapper.get('[data-testid="replay-view"]').setValue('red')
    await flushPromises()
    expect(getReplayWindow).toHaveBeenCalledWith({ kind: 'recording', id: 1 }, 'red', T0, T0 + 120)
    expect(wrapper.get('[data-testid="workspace"]').attributes('data-side')).toBe('red')
    expect((wrapper.get('[data-testid="replay-radio-side"]').element as HTMLSelectElement).value).toBe('red')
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
})

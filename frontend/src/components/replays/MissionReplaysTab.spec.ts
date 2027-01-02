// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MissionReplaysTab from '@/components/replays/MissionReplaysTab.vue'
import type { ReplayRecording } from '@/types/replays'
import type { ReplayItem, ReplayList } from '@/types/sitacReplay'

vi.mock('@/api/replays', () => ({ getReplays: vi.fn() }))
vi.mock('@/api/servers', () => ({ getServers: vi.fn() }))
vi.mock('@/api/sitacReplay', () => ({ getReplayList: vi.fn() }))
import { getReplays } from '@/api/replays'
import { getServers } from '@/api/servers'
import { getReplayList } from '@/api/sitacReplay'

function tacview(id: number, start: string, end: string): ReplayRecording {
  return { id, server_name: 'VEAF - Public 1', title: 'Foothold', size: 1, duration: 3600, recorded_at: start, ended_at: end, aircraft: 2 }
}

function sitac(id: number, start: string, end: string, extra: Partial<ReplayItem> = {}): ReplayItem {
  return {
    id,
    server_name: 'Public 1',
    mission: 'Foothold',
    theatre: 'Syria',
    origin: 'buffer',
    status: 'saved',
    started_at: start,
    ended_at: end,
    by: null,
    radio_status: 'saved',
    size_bytes: 1,
    keep: false,
    ...extra,
  }
}

function sitacList(items: ReplayItem[], extra: Partial<ReplayList> = {}): ReplayList {
  return { items, total: items.length, servers: [], buffers: [], see_all: false, has_player: true, can_watch_buffer: false, can_manage: false, ...extra }
}

function mountTab(canReadTacview = true) {
  return mount(MissionReplaysTab, {
    props: { tacview: canReadTacview },
    global: { stubs: { RouterLink: { props: ['to'], template: '<a :data-to="JSON.stringify(to)"><slot /></a>' } } },
  })
}

describe('MissionReplaysTab', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getServers).mockResolvedValue([
      { id: 1, name: 'Public 1', code: 'p1', dcsbot_name: 'VEAF - Public 1', sitac_recording: true, mission_upload: false },
    ])
  })

  it('shows each Tacview run with the SITAC recordings under it, and the old ones under their server and day', async () => {
    // GIVEN a run with one recording in it, and a recording of a month ago whose Tacview file is gone
    vi.mocked(getReplays).mockResolvedValue({
      rows: [tacview(46, '2026-12-18T10:00:00', '2026-12-18T14:00:00')],
      total: 1,
      offset: 0,
      limit: 100,
      indexed: true,
    })
    vi.mocked(getReplayList).mockResolvedValue(
      sitacList([
        sitac(7, '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z'),
        sitac(3, '2026-11-25T11:00:00Z', '2026-11-25T12:00:00Z', { radio_status: 'none' }),
      ]),
    )

    const wrapper = mountTab()
    await flushPromises()

    // THEN two rows, newest first
    const runs = wrapper.findAll('[data-testid="mission-run"]')
    expect(runs).toHaveLength(2)
    expect(runs[0].text()).toContain('Public 1')
    expect(runs[0].find('[data-testid="mission-tacview"]').attributes('data-to')).toContain('"id":46')
    expect(runs[0].findAll('[data-testid="mission-sitac"]')).toHaveLength(1)
    expect(runs[0].find('[data-testid="mission-sitac-radio"]').text()).toBe('Avec la radio')
    expect(runs[1].find('[data-testid="mission-tacview"]').exists()).toBe(false)
    expect(runs[1].text()).toContain('Plus de fichier Tacview')
    // the Tacview retention is the bot's setting: no figure for it (FIX-SITE-DOC-REVIEW-6-44 04)
    expect(wrapper.text()).not.toContain('14 jours')
    expect(runs[1].find('[data-testid="mission-sitac-radio"]').text()).toBe('Sans radio')
  })

  it('reads both lists whole, a batch after the other', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => tacview(i + 1, '2026-12-18T10:00:00', '2026-12-18T11:00:00'))
    vi.mocked(getReplays)
      .mockResolvedValueOnce({ rows, total: 101, offset: 0, limit: 100, indexed: true })
      .mockResolvedValueOnce({ rows: [tacview(500, '2026-12-17T10:00:00', '2026-12-17T11:00:00')], total: 101, offset: 100, limit: 100, indexed: true })
    vi.mocked(getReplayList).mockResolvedValue(sitacList([]))

    const wrapper = mountTab()
    await flushPromises()

    expect(vi.mocked(getReplays).mock.calls.map((c) => c[0])).toEqual([
      { offset: 0, limit: 100 },
      { offset: 100, limit: 100 },
    ])
    expect(wrapper.text()).toContain('101 missions')
  })

  it('does not ask for Tacview without the right: the SITAC recordings go under their server and day', async () => {
    vi.mocked(getReplayList).mockResolvedValue(sitacList([sitac(7, '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z')], { see_all: true }))

    const wrapper = mountTab(false)
    await flushPromises()

    expect(getReplays).not.toHaveBeenCalled()
    expect(wrapper.findAll('[data-testid="mission-run"]')).toHaveLength(1)
    expect(wrapper.find('[data-testid="mission-day"]').exists()).toBe(true)
  })

  it('still shows the SITAC recordings when the bot is down, and says so', async () => {
    vi.mocked(getReplays).mockRejectedValue({ isAxiosError: true, response: { status: 503 } })
    vi.mocked(getReplayList).mockResolvedValue(sitacList([sitac(7, '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z')]))

    const wrapper = mountTab()
    await flushPromises()

    expect(wrapper.find('[data-testid="missions-tacview-error"]').text()).toContain('ne répond pas')
    expect(wrapper.findAll('[data-testid="mission-sitac"]')).toHaveLength(1)
  })

  it('tells a member without a linked DCS player how to link it', async () => {
    vi.mocked(getReplays).mockResolvedValue({ rows: [], total: 0, offset: 0, limit: 100, indexed: true })
    vi.mocked(getReplayList).mockResolvedValue(sitacList([], { has_player: false }))

    const wrapper = mountTab()
    await flushPromises()

    expect(wrapper.find('[data-testid="missions-unlinked"]').exists()).toBe(true)
  })

  it('filters on a server', async () => {
    vi.mocked(getReplays).mockResolvedValue({ rows: [], total: 0, offset: 0, limit: 100, indexed: true })
    vi.mocked(getReplayList).mockResolvedValue(
      sitacList([
        sitac(7, '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z'),
        sitac(8, '2026-12-18T11:00:00Z', '2026-12-18T12:00:00Z', { server_name: 'Privé' }),
      ]),
    )

    const wrapper = mountTab()
    await flushPromises()
    expect(wrapper.findAll('[data-testid="mission-run"]')).toHaveLength(2)

    await wrapper.find('[data-testid="mission-filter-server"]').setValue('Privé')

    const runs = wrapper.findAll('[data-testid="mission-run"]')
    expect(runs).toHaveLength(1)
    expect(runs[0].text()).toContain('Privé')
  })
})

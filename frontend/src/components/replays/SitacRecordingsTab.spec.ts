// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import SitacRecordingsTab from '@/components/replays/SitacRecordingsTab.vue'
import type { ReplayItem, ReplayList } from '@/types/sitacReplay'

vi.mock('@/api/sitacReplay', () => ({
  getReplayList: vi.fn(),
  getRecordingExportLink: vi.fn(async () => '/api/sitac-replay/recordings/7/export?token=x'),
  importRecording: vi.fn(async () => 8),
  deleteRecording: vi.fn(async () => {}),
  setRecordingKeep: vi.fn(async () => {}),
}))
const confirm = vi.fn(async () => true)
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }) }))
import { deleteRecording, getReplayList, importRecording, setRecordingKeep } from '@/api/sitacReplay'

function item(extra: Partial<ReplayItem> = {}): ReplayItem {
  return {
    id: 7,
    server_name: 'Privé 1',
    mission: 'Démo',
    theatre: 'Caucasus',
    origin: 'import',
    status: 'saved',
    started_at: '2026-12-19T19:00:00Z',
    ended_at: '2026-12-19T20:00:00Z',
    by: 'Zip',
    radio_status: 'saved',
    size_bytes: 1000,
    keep: false,
    ...extra,
  }
}

function list(extra: Partial<ReplayList> = {}): ReplayList {
  return { items: [item()], total: 1, servers: [], buffers: [], see_all: true, has_player: true, can_watch_buffer: false, can_manage: false, ...extra }
}

function mountView() {
  return mount(SitacRecordingsTab, {
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  })
}

describe('SitacRecordingsTab', () => {
  beforeEach(() => vi.clearAllMocks())

  it('offers every visitor to open a file of their PC, and no action without the role', async () => {
    vi.mocked(getReplayList).mockResolvedValue(list())
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="open-local"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="import"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="recording-actions"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Importé')
  })

  it('gives the recordings admin the actions, a recording being written excepted', async () => {
    vi.mocked(getReplayList).mockResolvedValue(
      list({ can_manage: true, items: [item(), item({ id: 9, status: 'recording' })], total: 2 }),
    )
    const wrapper = mountView()
    await flushPromises()
    expect(wrapper.find('[data-testid="import"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="recording-export"]')).toHaveLength(1)

    // keep it past 30 days
    await wrapper.get('[data-testid="recording-keep"]').trigger('click')
    await flushPromises()
    expect(setRecordingKeep).toHaveBeenCalledWith(7, true)
    expect(wrapper.get('[data-testid="recording-keep"]').attributes('aria-pressed')).toBe('true')

    // delete it, once confirmed
    await wrapper.get('[data-testid="recording-delete"]').trigger('click')
    await flushPromises()
    expect(confirm).toHaveBeenCalledOnce()
    expect(deleteRecording).toHaveBeenCalledWith(7)
  })

  it('does not delete without the confirmation', async () => {
    vi.mocked(getReplayList).mockResolvedValue(list({ can_manage: true }))
    confirm.mockResolvedValueOnce(false)
    const wrapper = mountView()
    await flushPromises()
    await wrapper.get('[data-testid="recording-delete"]').trigger('click')
    await flushPromises()
    expect(deleteRecording).not.toHaveBeenCalled()
  })

  it('imports the chosen file and lists it', async () => {
    vi.mocked(getReplayList).mockResolvedValue(list({ can_manage: true }))
    const wrapper = mountView()
    await flushPromises()
    const input = wrapper.get('[data-testid="import"] input')
    const file = new File([new Uint8Array([80, 75])], 'sitac.zip')
    Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
    await input.trigger('change')
    await flushPromises()
    expect(importRecording).toHaveBeenCalledWith(file, expect.any(Function))
    expect(getReplayList).toHaveBeenCalledTimes(2)
  })
})

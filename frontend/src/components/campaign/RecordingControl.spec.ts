// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import RecordingControl from '@/components/campaign/RecordingControl.vue'
import type { RecordingStatus } from '@/types/sitacRecording'

vi.mock('@/api/sitacRecording', () => ({
  getRecordingStatus: vi.fn(),
  setRecordingOff: vi.fn(async () => undefined),
  saveRecordingBuffer: vi.fn(async () => 1),
  startRecorder: vi.fn(async () => 2),
  stopRecording: vi.fn(async () => 2),
  addRecordingSchedule: vi.fn(async () => ({})),
  deleteRecordingSchedule: vi.fn(async () => undefined),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const confirm = vi.fn(async () => true)
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
import {
  addRecordingSchedule,
  getRecordingStatus,
  saveRecordingBuffer,
  setRecordingOff,
  startRecorder,
  stopRecording,
} from '@/api/sitacRecording'

const KEY = 'server:VEAF Privé 1'

function status(fields: Partial<RecordingStatus> = {}): RecordingStatus {
  return {
    available: true,
    off: false,
    recording: false,
    can_record: false,
    can_watch_buffer: false,
    buffering: null,
    buffer: null,
    buffer_minutes: null,
    auto_stop_minutes: null,
    recorder: null,
    schedule: null,
    schedules: null,
    ...fields,
  }
}

const RECORDER = {
  can_record: true,
  buffering: true,
  buffer: { since: '2026-12-21T18:00:00.000Z', until: '2026-12-21T19:00:00.000Z' },
  buffer_minutes: 120,
  auto_stop_minutes: 30,
  schedules: [],
}

async function mountWith(answer: RecordingStatus) {
  vi.mocked(getRecordingStatus).mockResolvedValue(answer)
  const wrapper = mount(RecordingControl, { props: { campaignKey: KEY } })
  await flushPromises()
  return wrapper
}

describe('RecordingControl', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.useRealTimers())

  it('shows nothing on a server not recorded, nor to a visitor while nothing records', async () => {
    expect((await mountWith(status({ available: false }))).find('[data-testid="recording-control"]').exists()).toBe(false)
    expect((await mountWith(status())).find('[data-testid="recording-control"]').exists()).toBe(false)
  })

  it('shows every visitor the red dot while it records, without a panel', async () => {
    const wrapper = await mountWith(status({ recording: true }))
    expect(wrapper.find('[data-testid="recording-dot"]').attributes('data-recording')).toBe('true')
    expect(wrapper.find('[data-testid="recording-toggle"]').exists()).toBe(false)
  })

  it('lets the recorder keep the last minutes of the memory', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    await wrapper.find('[data-testid="recording-save-minutes"]').setValue('30')
    await wrapper.find('[data-testid="recording-save"]').trigger('click')
    await flushPromises()
    expect(saveRecordingBuffer).toHaveBeenCalledWith(KEY, 30)
    expect(toast.success).toHaveBeenCalled()
  })

  it('starts the recorder with a head of the memory', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    await wrapper.find('[data-testid="recorder-head"]').setValue('15')
    await wrapper.find('[data-testid="recorder-start"]').trigger('click')
    await flushPromises()
    expect(startRecorder).toHaveBeenCalledWith(KEY, 15)
    expect(toast.success).toHaveBeenCalled()
  })

  it('stops a running recorder', async () => {
    const wrapper = await mountWith(
      status({
        ...RECORDER,
        recording: true,
        recorder: { id: 2, started_at: '2026-12-21T18:45:00.000Z', by: 'Zip', auto_stop_from: '2026-12-21T19:00:00.000Z' },
      }),
    )
    expect(wrapper.find('[data-testid="recording-dot"]').attributes('data-recording')).toBe('true')
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="recorder-running"]').text()).toContain('Zip')
    await wrapper.find('[data-testid="recorder-stop"]').trigger('click')
    await flushPromises()
    expect(stopRecording).toHaveBeenCalledWith(KEY, 'recorder')
  })

  it('adds a schedule on the days chosen', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="schedule-add"]').attributes('disabled')).toBeDefined()
    await wrapper.find('[data-testid="schedule-day-0"]').trigger('click')
    await wrapper.find('[data-testid="schedule-day-4"]').trigger('click')
    await wrapper.find('[data-testid="schedule-start"]').setValue('21:00')
    await wrapper.find('[data-testid="schedule-end"]').setValue('01:00')
    await wrapper.find('[data-testid="schedule-add"]').trigger('click')
    await flushPromises()
    expect(addRecordingSchedule).toHaveBeenCalledWith(KEY, { days: [0, 4], start: '21:00', end: '01:00', label: null })
  })

  it('turns recording off after a confirmation, and back on', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    await wrapper.find('[data-testid="recording-switch-off"]').trigger('click')
    await flushPromises()
    expect(confirm).toHaveBeenCalled()
    expect(setRecordingOff).toHaveBeenCalledWith(KEY, true)

    const off = await mountWith(status({ ...RECORDER, off: true }))
    await off.find('[data-testid="recording-toggle"]').trigger('click')
    expect(off.find('[data-testid="recording-off"]').exists()).toBe(true)
    await off.find('[data-testid="recording-switch-on"]').trigger('click')
    await flushPromises()
    expect(setRecordingOff).toHaveBeenCalledWith(KEY, false)
  })

  it('shows the memory to ROLE_SITAC_BUFFER without the recorder', async () => {
    const wrapper = await mountWith(
      status({ can_watch_buffer: true, buffer: RECORDER.buffer, buffer_minutes: 120, buffering: false }),
    )
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="recording-buffer"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="recording-save"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="recorder-start"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="recording-switch-off"]').exists()).toBe(false)
  })

  it('says why the backend refused', async () => {
    vi.mocked(startRecorder).mockRejectedValueOnce(
      Object.assign(new Error('409'), { isAxiosError: true, response: { data: { detail: { reason: 'already_recording' } } } }),
    )
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    await wrapper.find('[data-testid="recorder-start"]').trigger('click')
    await flushPromises()
    expect(toast.error).toHaveBeenCalledWith('Le magnétoscope tourne déjà.')
  })
})

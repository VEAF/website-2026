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
  dropMark: vi.fn(async () => ({ t: '2026-12-21T19:00:00.000Z', text: 'merge', by: 'Zip' })),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const confirm = vi.fn(async () => true)
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
import {
  addRecordingSchedule,
  dropMark,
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
  // 30 min of flight, a pause of 15 min, 15 min more
  buffer: {
    since: '2026-12-21T18:00:00.000Z',
    until: '2026-12-21T19:00:00.000Z',
    segments: [
      { since: '2026-12-21T18:00:00.000Z', until: '2026-12-21T18:30:00.000Z' },
      { since: '2026-12-21T18:45:00.000Z', until: '2026-12-21T19:00:00.000Z' },
    ],
  },
  buffer_minutes: 120,
  auto_stop_minutes: 30,
  schedules: [],
}

async function mountWith(answer: RecordingStatus, shownAt: number | null = null) {
  vi.mocked(getRecordingStatus).mockResolvedValue(answer)
  const wrapper = mount(RecordingControl, { props: { campaignKey: KEY, shownAt } })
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

  it('shows the flight of the memory, its pause apart, and keeps all of it', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    const segments = wrapper.findAll('[data-testid="recording-segment"]')
    expect(segments).toHaveLength(2)
    // each stretch as wide as it flew: 30 min, then 15
    expect(segments.map((s) => (s.element as HTMLElement).style.flexGrow)).toEqual(['1800000', '900000'])
    await wrapper.find('[data-testid="recording-save-all"]').trigger('click')
    await flushPromises()
    expect(saveRecordingBuffer).toHaveBeenCalledWith(KEY, null)
    expect(toast.success).toHaveBeenCalled()
  })

  it('keeps the part picked with the two handles, over the pause', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    // 20 min of flight from the start, 40 min of flight from the start: 18:20, and 18:55 after the pause
    await wrapper.find('[data-testid="recording-pick-start"]').setValue(String(20 * 60_000))
    await wrapper.find('[data-testid="recording-pick-end"]').setValue(String(40 * 60_000))
    expect(wrapper.findAll('[data-testid="recording-picked"]')).toHaveLength(2)
    expect(wrapper.find('[data-testid="recording-pick"]').text()).toContain('20 min')
    await wrapper.find('[data-testid="recording-save"]').trigger('click')
    await flushPromises()
    expect(saveRecordingBuffer).toHaveBeenCalledWith(KEY, {
      since: '2026-12-21T18:20:00.000Z',
      until: '2026-12-21T18:55:00.000Z',
    })
  })

  it('drops a pick the memory moved past, the handles with it', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    // an end 5 min in: 18:05
    await wrapper.find('[data-testid="recording-pick-end"]').setValue(String(5 * 60_000))
    // the memory moved on: it now starts at 18:10
    vi.mocked(getRecordingStatus).mockResolvedValue(
      status({
        ...RECORDER,
        buffer: {
          since: '2026-12-21T18:10:00.000Z',
          until: '2026-12-21T19:10:00.000Z',
          segments: [
            { since: '2026-12-21T18:10:00.000Z', until: '2026-12-21T18:30:00.000Z' },
            { since: '2026-12-21T18:45:00.000Z', until: '2026-12-21T19:10:00.000Z' },
          ],
        },
      }),
    )
    await wrapper.find('[data-testid="recording-save-all"]').trigger('click')
    await flushPromises()
    // the end handle is back at the edge, all the flight picked
    const end = wrapper.find('[data-testid="recording-pick-end"]').element as HTMLInputElement
    expect(Number(end.value)).toBe(45 * 60_000)
    expect(wrapper.find('[data-testid="recording-pick"]').text()).toContain('45 min')
  })

  it('sends the edges as nothing when nothing is picked', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    await wrapper.find('[data-testid="recording-save"]').trigger('click')
    await flushPromises()
    expect(saveRecordingBuffer).toHaveBeenCalledWith(KEY, { since: null, until: null })
  })

  it('starts the recorder from now, or at the start of the part picked', async () => {
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.find('[data-testid="recording-toggle"]').trigger('click')
    await wrapper.find('[data-testid="recorder-start"]').trigger('click')
    await flushPromises()
    expect(startRecorder).toHaveBeenLastCalledWith(KEY, null)

    await wrapper.find('[data-testid="recording-pick-start"]').setValue(String(10 * 60_000))
    await wrapper.find('[data-testid="recorder-head"]').setValue(true)
    await wrapper.find('[data-testid="recorder-start"]').trigger('click')
    await flushPromises()
    expect(startRecorder).toHaveBeenLastCalledWith(KEY, '2026-12-21T18:10:00.000Z')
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
    // the stop by itself follows the starter's slot, not the server (FIX-SITE-DOC-REVIEW-6-44 03)
    expect(wrapper.find('[data-testid="recorder-auto-stop"]').text()).toContain('après que Zip a quitté son slot')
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
    expect(wrapper.find('[data-testid="recording-timeline"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="recording-pick-start"]').exists()).toBe(false)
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
  it('offers « Marquer » to the recorder only while a player is on the server', async () => {
    expect((await mountWith(status(RECORDER))).find('[data-testid="mark-toggle"]').exists()).toBe(true)
    expect((await mountWith(status({ ...RECORDER, buffering: false }))).find('[data-testid="mark-toggle"]').exists()).toBe(false)
    expect((await mountWith(status({ ...RECORDER, off: true }))).find('[data-testid="mark-toggle"]').exists()).toBe(false)
    const watcher = await mountWith(status({ can_watch_buffer: true, buffer: RECORDER.buffer, buffering: true }))
    expect(watcher.find('[data-testid="mark-toggle"]').exists()).toBe(false)
  })

  it('drops a mark with the text typed, then says so', async () => {
    // GIVEN the recorder on a server with a player
    const wrapper = await mountWith(status(RECORDER))
    // WHEN they open the form and send a text
    await wrapper.get('[data-testid="mark-toggle"]').trigger('click')
    expect(wrapper.get('[data-testid="mark-send"]').attributes('disabled')).toBeDefined()
    await wrapper.get('[data-testid="mark-text"]').setValue('  merge  ')
    await wrapper.get('[data-testid="mark-form"]').trigger('submit')
    await flushPromises()
    // THEN the mark is sent trimmed, the form closes and the map is told
    expect(dropMark).toHaveBeenCalledWith(KEY, 'merge', null)
    expect(wrapper.emitted('marked')).toHaveLength(1)
  })

  it('while the map is shifted, marks the moment shown, even with nobody on the server, and says which', async () => {
    // GIVEN the map shifted to 15:54:12, nobody on the server (the memory paused)
    const shown = new Date(2026, 11, 19, 15, 54, 12, 400).getTime()
    const wrapper = await mountWith(status({ ...RECORDER, buffering: false }), shown)

    // WHEN the recorder opens the form, the map plays on, and they send a text
    await wrapper.get('[data-testid="mark-toggle"]').trigger('click')
    await wrapper.setProps({ shownAt: shown + 5000 })
    expect(wrapper.get('[data-testid="mark-when"]').text()).toBe('La marque sera posée à 15:54:12, le moment affiché.')
    await wrapper.get('[data-testid="mark-text"]').setValue('merge')
    await wrapper.get('[data-testid="mark-form"]').trigger('submit')
    await flushPromises()

    // THEN the mark goes at the moment shown when the form opened
    expect(dropMark).toHaveBeenCalledWith(KEY, 'merge', shown)
    expect(toast.success).toHaveBeenCalledWith('Marque posée.')
    expect(wrapper.find('[data-testid="mark-form"]').exists()).toBe(false)
    expect(wrapper.emitted('marked')).toHaveLength(1)
  })

  it('says why a mark was refused, and keeps the text', async () => {
    vi.mocked(dropMark).mockRejectedValueOnce(
      Object.assign(new Error('409'), { isAxiosError: true, response: { data: { detail: { reason: 'buffer_paused' } } } }),
    )
    const wrapper = await mountWith(status(RECORDER))
    await wrapper.get('[data-testid="mark-toggle"]').trigger('click')
    await wrapper.get('[data-testid="mark-text"]').setValue('merge')
    await wrapper.get('[data-testid="mark-form"]').trigger('submit')
    await flushPromises()
    expect(toast.error).toHaveBeenCalledWith('Personne n’est sur le serveur : la mémoire est en pause, la marque n’est pas posée.')
    expect((wrapper.get('[data-testid="mark-text"]').element as HTMLInputElement).value).toBe('merge')
    expect(wrapper.emitted('marked')).toBeUndefined()
  })
  it('shows a steady red dot while the memory runs, apart from the recorder’s pulsing one', async () => {
    // GIVEN the memory running, then not, then the recorder on
    const running = (await mountWith(status(RECORDER))).get('[data-testid="recording-dot"]')
    const idle = (await mountWith(status({ ...RECORDER, buffering: false }))).get('[data-testid="recording-dot"]')
    const recorder = (await mountWith(status({ ...RECORDER, recording: true }))).get('[data-testid="recording-dot"]')
    // THEN each reads at a glance
    expect(running.classes()).toContain('text-red-500')
    expect(running.classes()).not.toContain('animate-pulse')
    expect(running.attributes('data-buffering')).toBe('true')
    expect(idle.classes()).toContain('text-white/60')
    expect(recorder.classes()).toContain('animate-pulse')
  })
})

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { AxiosError, type AxiosResponse } from 'axios'
import MissionUploadView from './MissionUploadView.vue'
import * as api from '@/api/missionUpload'

const confirm = vi.fn()
const error = vi.fn()
vi.mock('@/api/missionUpload')
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm }) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ success: vi.fn(), error }) }))

const refusal = (status: number, reason: string, message: string) =>
  new AxiosError('refused', undefined, undefined, undefined, {
    status,
    data: { detail: { reason, message } },
  } as AxiosResponse)

async function mounted(name = 'Essai.miz') {
  const wrapper = mount(MissionUploadView, { global: { stubs: { AppBreadcrumb: true } } })
  await flushPromises()
  await wrapper.get('[data-testid="drop"]').trigger('drop', { dataTransfer: { files: [new File(['x'], name)] } })
  return wrapper
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(api.getMissionUploadPage).mockResolvedValue({
    servers: [{ id: 3, name: 'Privé 1' }],
    max_mb: 100,
    recent: [],
  })
  vi.mocked(api.getServerMissions).mockResolvedValue({
    folders: ['', 'campagnes', 'oneshot'],
    missions: ['oneshot/Jeudi.miz'],
  })
  vi.mocked(api.uploadMission).mockResolvedValue('oneshot/Essai.miz')
})

describe('MissionUploadView', () => {
  it('sends a dropped mission to the one-off folder, without replacing anything', async () => {
    const wrapper = await mounted()
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(confirm).not.toHaveBeenCalled()
    expect(vi.mocked(api.uploadMission).mock.calls[0]).toMatchObject([3, {}, { folder: 'oneshot', overwrite: false }])
    expect(wrapper.get('[data-testid="sent"]').text()).toContain('oneshot/Essai.miz')
  })

  it.each([true, false])('asks before it replaces a mission (answer: %s)', async (answer) => {
    confirm.mockResolvedValue(answer)
    const wrapper = await mounted('JEUDI.miz')
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(confirm).toHaveBeenCalledOnce()
    expect(vi.mocked(api.uploadMission).mock.calls.map((c) => c[2].overwrite)).toEqual(answer ? [true] : [])
  })

  it('asks too when the mission came after the list was read', async () => {
    confirm.mockResolvedValue(true)
    vi.mocked(api.uploadMission).mockRejectedValueOnce(refusal(409, 'file_exists', 'existe'))
    const wrapper = await mounted()
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(vi.mocked(api.uploadMission).mock.calls.map((c) => c[2].overwrite)).toEqual([false, true])
  })

  it('keeps the chosen folder and the confirmation when the refresh after an upload fails', async () => {
    const wrapper = await mounted()
    await wrapper.get('#mission-folder').setValue('')
    vi.mocked(api.getMissionUploadPage).mockRejectedValue(new Error('cut'))
    await wrapper.get('form').trigger('submit')
    await flushPromises()

    expect(wrapper.find('[data-testid="sent"]').exists()).toBe(true)
    expect((wrapper.get('#mission-folder').element as HTMLSelectElement).value).toBe('')
  })

  it('refuses a file that is no .miz, and says what the backend refused', async () => {
    const wrapper = await mounted('notes.txt')
    expect(wrapper.get('[data-testid="file-error"]').text()).toContain('.miz')
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined()

    vi.mocked(api.uploadMission).mockRejectedValueOnce(refusal(502, 'bot_refused', 'Le bot a refusé : occupé'))
    await wrapper.get('[data-testid="drop"]').trigger('drop', { dataTransfer: { files: [new File(['x'], 'A.miz')] } })
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(error).toHaveBeenCalledWith('Le bot a refusé : occupé')
  })
})

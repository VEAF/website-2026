// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import RadioMessagesView from '@/views/admin/RadioMessagesView.vue'
import type { RadioMessageLog } from '@/types/radio'

vi.mock('@/api/radio', () => ({ getRadioMessages: vi.fn(), createRadioBan: vi.fn() }))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
import { createRadioBan, getRadioMessages } from '@/api/radio'

function message(fields: Partial<RadioMessageLog>): RadioMessageLog {
  return {
    id: 1,
    created_at: '2026-12-07T18:00:00Z',
    user_id: 7,
    author_nickname: 'Bavard',
    server_name: 'Privé 1',
    srs_port: 5102,
    frequencies: '251.000 AM',
    on_guard: false,
    coalition: 0,
    text: 'Bonjour',
    voice: null,
    status_code: 202,
    gateway_id: 'abc',
    error: null,
    author_is_admin: false,
    author_banned: false,
    ...fields,
  }
}

async function page() {
  const wrapper = mount(RadioMessagesView, {
    global: { stubs: { AppBreadcrumb: true, RouterLink: true } },
    attachTo: document.body,
  })
  await flushPromises()
  return wrapper
}

describe('RadioMessagesView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = ''
  })

  it('offers "Bannir" only for an author who is neither an admin, nor already banned, nor deleted', async () => {
    vi.mocked(getRadioMessages).mockResolvedValue({
      items: [
        message({ id: 1, author_nickname: 'Bavard' }),
        message({ id: 2, author_nickname: 'Chef', author_is_admin: true }),
        message({ id: 3, author_nickname: 'Puni', author_banned: true }),
        message({ id: 4, author_nickname: 'Parti', user_id: null }),
      ],
      total: 4,
    })

    const wrapper = await page()

    const rows = wrapper.findAll('tbody tr')
    expect(rows.map((r) => r.find('[data-test="ban"]').exists())).toEqual([true, false, false, false])
    expect(rows[2].text()).toContain('Banni')
    wrapper.unmount()
  })

  it('shows that a message went out on the guard', async () => {
    vi.mocked(getRadioMessages).mockResolvedValue({
      items: [message({ frequencies: '251.000 AM, 243.000 AM', on_guard: true })],
      total: 1,
    })

    const wrapper = await page()

    expect(wrapper.find('[data-test="on-guard"]').text()).toContain('Garde')
    wrapper.unmount()
  })

  it('bans the author for good with the typed reason', async () => {
    vi.mocked(getRadioMessages).mockResolvedValue({ items: [message({})], total: 1 })
    vi.mocked(createRadioBan).mockResolvedValue({} as never)
    const wrapper = await page()

    await wrapper.find('[data-test="ban"]').trigger('click')
    const reason = document.querySelector('#ban-reason') as HTMLTextAreaElement
    reason.value = '  Spam  '
    reason.dispatchEvent(new Event('input'))
    await flushPromises()
    ;(document.querySelector('[data-test="ban-form"]') as HTMLFormElement).dispatchEvent(new Event('submit'))
    await flushPromises()

    expect(createRadioBan).toHaveBeenCalledWith({ user_id: 7, reason: 'Spam', ends_at: null })
    expect(getRadioMessages).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })
})

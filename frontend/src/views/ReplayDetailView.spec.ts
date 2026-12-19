// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import ReplayDetailView from '@/views/ReplayDetailView.vue'
import type { ReplayAircraft, ReplayDetail } from '@/types/replays'

vi.mock('@/api/replays', () => ({ getReplay: vi.fn(), downloadReplay: vi.fn() }))
const toast = { error: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const auth = { canSeeAllReplays: true }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
import { downloadReplay, getReplay } from '@/api/replays'

const aircraft = (object_id: number, pilot: string, mine: boolean): ReplayAircraft => ({
  object_id,
  // as the bot answers it: the Tacview class in `type`, the model in `name`
  type: 'Air+FixedWing',
  name: 'F-16C_50',
  pilot,
  group_name: 'Uzi',
  created_offset: 10,
  deleted_offset: 3700,
  mine,
})

function detail(flights: ReplayAircraft[]): ReplayDetail {
  return {
    recording: {
      id: 46,
      server_name: 'VEAF - Public 1',
      title: 'Foothold',
      size: 12_345_678,
      duration: 5400,
      recorded_at: '2026-12-18T20:30:00',
      aircraft: flights.length,
    },
    aircraft: flights,
  }
}

async function mountWith(answer: ReplayDetail | Error | { response: { status: number } }) {
  if (answer instanceof Error || 'response' in answer) vi.mocked(getReplay).mockRejectedValue(answer)
  else vi.mocked(getReplay).mockResolvedValue(answer)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/replays', name: 'replays', component: { template: '<div />' } }],
  })
  const wrapper = mount(ReplayDetailView, {
    props: { id: '46' },
    global: { plugins: [router], stubs: { AppBreadcrumb: true } },
  })
  await flushPromises()
  return wrapper
}

describe('ReplayDetailView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.canSeeAllReplays = true
  })

  it('lists the aircraft and marks my flight', async () => {
    const wrapper = await mountWith(detail([aircraft(1025, 'Viper', false), aircraft(2049, 'Zip', true)]))

    expect(getReplay).toHaveBeenCalledWith(46)
    const rows = wrapper.findAll('[data-test="aircraft-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[1].classes()).toContain('font-semibold')
    const model = rows[0].find('[data-test="aircraft-model"]')
    expect(model.text()).toBe('F-16C 50')
    expect(model.attributes('title')).toBe('Air+FixedWing')
    expect(rows[0].text()).toContain('0:10')
    expect(rows[0].text()).toContain('1:01:40')
  })

  it('« Tout le fichier » downloads the whole recording', async () => {
    const wrapper = await mountWith(detail([aircraft(1025, 'Viper', false)]))

    await wrapper.find('[data-test="download-all"]').trigger('click')

    expect(downloadReplay).toHaveBeenCalledWith(46, undefined)
  })

  it('« Mon vol seul » downloads my flight only', async () => {
    const wrapper = await mountWith(detail([aircraft(1025, 'Viper', false), aircraft(2049, 'Zip', true)]))

    await wrapper.find('[data-test="download-mine"]').trigger('click')

    expect(downloadReplay).toHaveBeenCalledWith(46, 2049)
  })

  it('no « Mon vol seul » when I did not fly in it', async () => {
    const wrapper = await mountWith(detail([aircraft(1025, 'Viper', false)]))

    expect(wrapper.find('[data-test="download-mine"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="download-flight"]').exists()).toBe(false)
  })

  it('with several flights of mine, each has its own button', async () => {
    const wrapper = await mountWith(detail([aircraft(2049, 'Zip', true), aircraft(3073, 'Zip', true)]))

    expect(wrapper.find('[data-test="download-mine"]').exists()).toBe(false)
    const buttons = wrapper.findAll('[data-test="download-flight"]')
    expect(buttons).toHaveLength(2)
    await buttons[1].trigger('click')
    expect(downloadReplay).toHaveBeenCalledWith(46, 3073)
  })

  it('tells when the download cannot start', async () => {
    vi.mocked(downloadReplay).mockRejectedValue(new Error('down'))
    const wrapper = await mountWith(detail([aircraft(1025, 'Viper', false)]))

    await wrapper.find('[data-test="download-all"]').trigger('click')
    await flushPromises()

    expect(toast.error).toHaveBeenCalled()
    expect(wrapper.find('[data-test="download-all"]').attributes('disabled')).toBeUndefined()
  })

  it('a member gets « Mon vol seul » and never « Tout le fichier »', async () => {
    auth.canSeeAllReplays = false
    const wrapper = await mountWith(detail([aircraft(2049, 'Zip', true)]))

    expect(wrapper.find('[data-test="download-all"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Tes vols (1)')
    await wrapper.find('[data-test="download-mine"]').trigger('click')
    expect(downloadReplay).toHaveBeenCalledWith(46, 2049)
  })

  it('says a recording past its 14 days is gone', async () => {
    const wrapper = await mountWith({ response: { status: 404 } })

    expect(wrapper.find('[data-test="error"]').text()).toContain('14 jours')
  })
})

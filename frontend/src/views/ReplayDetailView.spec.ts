// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import ReplayDetailView from '@/views/ReplayDetailView.vue'
import type { ReplayAircraft, ReplayDetail } from '@/types/replays'

vi.mock('@/api/replays', () => ({ getReplay: vi.fn(), downloadReplay: vi.fn(), getReplayRadio: vi.fn() }))
const toast = { error: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
const auth = { canSeeAllReplays: true }
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
import { downloadReplay, getReplay, getReplayRadio } from '@/api/replays'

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
    vi.mocked(getReplayRadio).mockResolvedValue({ tracks: [], reason: 'La radio de ce serveur n’est pas enregistrée.' })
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

  it('says which download carries the radio, and how to open it in Tacview', async () => {
    vi.mocked(getReplayRadio).mockImplementation(async (_id, flight) =>
      flight === undefined
        ? { tracks: [], reason: 'Ce fichier dure plus de 6 heures, la limite de la radio enregistrée : prends un vol seul.' }
        : {
            tracks: [
              { side: 'blue', transmissions: 12 },
              { side: 'red', transmissions: 3 },
            ],
            reason: null,
          },
    )
    const wrapper = await mountWith(detail([aircraft(1025, 'Viper', false), aircraft(2049, 'Zip', true)]))

    expect(getReplayRadio).toHaveBeenCalledWith(46, undefined)
    expect(getReplayRadio).toHaveBeenCalledWith(46, 2049)
    expect(wrapper.find('[data-test="radio-all"]').text()).toContain('sans radio. Ce fichier dure plus de 6 heures')
    const mine = wrapper.find('[data-test="radio-2049"]').text()
    expect(mine).toContain('Mon vol seul')
    expect(mine).toContain('bleus (12 émissions), rouges (3 émissions)')
    expect(mine).toContain('zip')
    expect(wrapper.find('[data-test="radio-help"]').text()).toContain('Media 1')
  })

  it('a member asks only for the radio of their own flights, and no help without radio', async () => {
    auth.canSeeAllReplays = false
    const wrapper = await mountWith(detail([aircraft(2049, 'Zip', true), aircraft(3073, 'Zip', true)]))

    expect(vi.mocked(getReplayRadio).mock.calls).toEqual([
      [46, 2049],
      [46, 3073],
    ])
    expect(wrapper.find('[data-test="radio-2049"]').text()).toContain('Ton vol de 0:10')
    expect(wrapper.find('[data-test="radio-2049"]').text()).toContain('n’est pas enregistrée')
    expect(wrapper.find('[data-test="radio-help"]').exists()).toBe(false)
  })

  it('says a recording past its retention is gone, without a figure the bot sets (FIX-SITE-DOC-REVIEW-6-44 04)', async () => {
    const wrapper = await mountWith({ response: { status: 404 } })

    expect(wrapper.find('[data-test="error"]').text()).toContain("n'existe plus")
    expect(wrapper.find('[data-test="error"]').text()).not.toMatch(/\d+ jours/)
  })
})

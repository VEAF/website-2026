// @vitest-environment happy-dom
// The VEAF flights list in the admin: list, add, rename, remove, order.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import VeafFlightsView from '@/views/admin/VeafFlightsView.vue'

vi.mock('@/api/campaignControl', () => ({
  getAdminVeafFlights: vi.fn(),
  createVeafFlight: vi.fn(),
  updateVeafFlight: vi.fn(),
  deleteVeafFlight: vi.fn(),
  reorderVeafFlights: vi.fn(),
}))
const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
vi.mock('@/composables/useToast', () => ({ useToast: () => toast }))
vi.mock('@/composables/useConfirm', () => ({ useConfirm: () => ({ confirm: async () => true }) }))
import {
  createVeafFlight,
  deleteVeafFlight,
  getAdminVeafFlights,
  reorderVeafFlights,
  updateVeafFlight,
} from '@/api/campaignControl'

const ARCHER = { id: 1, name: 'Archer', position: 1, aircraft_types: ['F-16C_50'] }
const VIPER = { id: 2, name: 'Viper', position: 2, aircraft_types: [] }

async function mountView() {
  const wrapper = mount(VeafFlightsView, { global: { stubs: { AppBreadcrumb: true } } })
  await flushPromises()
  return wrapper
}

/** Types in the list's search, and takes the first aircraft found. */
async function pick(wrapper: VueWrapper, field: string, text: string) {
  await wrapper.find(field).setValue(text)
  await wrapper.find(field).trigger('keydown', { key: 'Enter' })
}

/** Types a name the list does not know, and goes down to the line that adds it. */
async function addTyped(wrapper: VueWrapper, field: string, text: string) {
  await wrapper.find(field).setValue(text)
  await wrapper.find(field).trigger('keydown', { key: 'ArrowDown' })
  await wrapper.find(field).trigger('keydown', { key: 'Enter' })
}

describe('VeafFlightsView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getAdminVeafFlights).mockResolvedValue([ARCHER, VIPER])
  })

  it('lists the flights with their types', async () => {
    // WHEN
    const wrapper = await mountView()

    // THEN
    const rows = wrapper.findAll('[data-test="flight-row"]')
    expect(rows.map((r) => r.text())).toEqual([expect.stringContaining('Archer'), expect.stringContaining('Viper')])
    expect(rows[0].text()).toContain('F-16CM bl.50')
  })

  it('adds a flight with the DCS types of the aircraft picked, one of them typed', async () => {
    // GIVEN
    const wrapper = await mountView()

    // WHEN
    await wrapper.find('[data-test="new-name"]').setValue(' Arrow ')
    await pick(wrapper, '#new-types', 'f16')
    await wrapper.find('#new-types').trigger('keydown', { key: 'Enter' }) // a second Enter adds nothing
    await pick(wrapper, '#new-types', 'apache') // finds nothing, and Enter adds nothing
    await addTyped(wrapper, '#new-types', 'A-4E-C')
    await wrapper.find('[data-test="add-form"]').trigger('submit')
    await flushPromises()

    // THEN
    expect(createVeafFlight).toHaveBeenCalledWith({ name: 'Arrow', aircraft_types: ['F-16C_50', 'A-4E-C'] })
    expect(getAdminVeafFlights).toHaveBeenCalledTimes(2)
  })

  it('renames a flight', async () => {
    // GIVEN
    const wrapper = await mountView()

    // WHEN
    await wrapper.findAll('[data-test="edit"]')[1].trigger('click')
    await wrapper.find('[data-test="edit-name"]').setValue('Cobra')
    await wrapper.find('[data-test="save"]').trigger('click')
    await flushPromises()

    // THEN
    expect(updateVeafFlight).toHaveBeenCalledWith(2, { name: 'Cobra', aircraft_types: [] })
  })

  it('does not save over an aircraft typed and not added', async () => {
    // GIVEN
    const wrapper = await mountView()
    await wrapper.find('[data-test="new-name"]').setValue('Arrow')
    await wrapper.find('#new-types').setValue('A-4E-C')

    // WHEN
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await wrapper.find('[data-test="add-form"]').trigger('submit')
    await flushPromises()

    // THEN
    expect(createVeafFlight).not.toHaveBeenCalled()
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('A-4E-C'))
  })

  it('keeps a type that is not in the list when the flight is edited', async () => {
    // GIVEN
    vi.mocked(getAdminVeafFlights).mockResolvedValue([{ ...ARCHER, aircraft_types: ['F-16C_50', 'Hercules'] }])
    const wrapper = await mountView()

    // WHEN
    await wrapper.find('[data-test="edit"]').trigger('click')
    await pick(wrapper, '#edit-types', 'hornet')
    await wrapper.find('[data-test="save"]').trigger('click')
    await flushPromises()

    // THEN
    expect(updateVeafFlight).toHaveBeenCalledWith(1, {
      name: 'Archer',
      aircraft_types: ['F-16C_50', 'Hercules', 'FA-18C_hornet'],
    })
  })

  it('removes a flight once confirmed', async () => {
    // GIVEN
    const wrapper = await mountView()

    // WHEN
    await wrapper.findAll('[data-test="remove"]')[0].trigger('click')
    await flushPromises()

    // THEN
    expect(deleteVeafFlight).toHaveBeenCalledWith(1)
  })

  it('moves a flight down the list', async () => {
    // GIVEN
    vi.mocked(reorderVeafFlights).mockResolvedValue([VIPER, ARCHER])
    const wrapper = await mountView()

    // WHEN
    await wrapper.findAll('[data-test="down"]')[0].trigger('click')
    await flushPromises()

    // THEN
    expect(reorderVeafFlights).toHaveBeenCalledWith([2, 1])
    expect(wrapper.findAll('[data-test="flight-row"]')[0].text()).toContain('Viper')
  })
})

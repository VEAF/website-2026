// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import RosterPilotsList from '@/components/roster/RosterPilotsList.vue'
import type { RosterUser } from '@/api/roster'

vi.mock('@/api/roster', () => ({ getRosterPilots: vi.fn(), getRosterBmsPlayers: vi.fn() }))
import { getRosterBmsPlayers, getRosterPilots } from '@/api/roster'

const pilot = (id: number, nickname: string) => ({ id, nickname, status: 2, active_module_count: id }) as RosterUser

async function open(props: { group: string; bms?: boolean }) {
  const wrapper = mount(RosterPilotsList, {
    props,
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  })
  await flushPromises()
  return wrapper
}

describe('RosterPilotsList', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    vi.mocked(getRosterPilots).mockResolvedValue([pilot(1, 'Bravo'), pilot(2, 'Alpha')])
    vi.mocked(getRosterBmsPlayers).mockResolvedValue([pilot(3, 'Falcon')])
  })

  it('lists the pilots of the group, sorted by name, and asks again for another group', async () => {
    const wrapper = await open({ group: 'cadets' })
    expect(getRosterPilots).toHaveBeenCalledWith('cadets')
    expect(wrapper.findAll('tbody a').map((a) => a.text())).toEqual(['Alpha', 'Bravo'])

    await wrapper.setProps({ group: 'members' })
    await flushPromises()
    expect(getRosterPilots).toHaveBeenLastCalledWith('members')
    expect(getRosterBmsPlayers).not.toHaveBeenCalled()
  })

  it('lists the pilots who have Falcon BMS', async () => {
    const wrapper = await open({ group: 'all', bms: true })
    expect(getRosterBmsPlayers).toHaveBeenCalledWith('all')
    expect(getRosterPilots).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('Falcon')
  })
})

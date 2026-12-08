// @vitest-environment happy-dom
// The pilots panel's ranking: a pilot in flight now has a small plane, and a click on him centres the map on his
// aircraft as well as opening his sheet.
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import PilotsPanel from '@/components/campaign/panels/PilotsPanel.vue'
import type { CampaignSitac } from '@/types/campaign'
import type { MapModel } from '@/utils/campaign'

const SITAC = { playerStats: { Zip: { Points: 30, Deaths: 1 }, Ivan: { Points: 10 } } } as unknown as CampaignSitac
const ZIP = { name: 'Zip', unit: 'F-16C_50', color: '#00f', pos: [36.5, 36.9] as [number, number], side: 'blue', unitName: null }

function panel(players: (typeof ZIP)[]) {
  return mount(PilotsPanel, { props: { sitac: SITAC, model: { players } as unknown as MapModel } })
}

function rankedRow(wrapper: ReturnType<typeof panel>, name: string) {
  const row = wrapper.findAll('tbody tr').find((tr) => tr.text().includes(name))
  if (!row) throw new Error(`no ranked row for ${name}`)
  return row
}

describe('PilotsPanel ranking', () => {
  it('marks the ranked pilots in flight now', () => {
    // GIVEN Zip in flight, Ivan not
    const wrapper = panel([ZIP])

    // THEN only Zip's line has the plane
    expect(rankedRow(wrapper, 'Zip').find('[data-testid="ranked-in-flight"]').exists()).toBe(true)
    expect(rankedRow(wrapper, 'Ivan').find('[data-testid="ranked-in-flight"]').exists()).toBe(false)
  })

  it('centres the map on a pilot in flight clicked in the ranking, and opens his sheet', async () => {
    // GIVEN
    const wrapper = panel([ZIP])

    // WHEN Zip, then Ivan, are clicked
    await rankedRow(wrapper, 'Zip').trigger('click')
    expect(wrapper.find('[data-testid="pilot-sheet"]').text()).toContain('Zip')
    await rankedRow(wrapper, 'Ivan').trigger('click')

    // THEN the map is asked for Zip's aircraft only; Ivan's sheet opens all the same
    expect(wrapper.emitted('focus')).toEqual([[[36.5, 36.9]]])
    expect(wrapper.find('[data-testid="pilot-sheet"]').text()).toContain('Ivan')
  })

  it('centres the map on the first aircraft of a name, as the sheet does', async () => {
    // GIVEN two aircraft flown under the name Zip
    const wrapper = panel([ZIP, { ...ZIP, pos: [40, 40] as [number, number] }])

    // WHEN Zip is clicked in the ranking, then the aircraft button of his sheet
    await rankedRow(wrapper, 'Zip').trigger('click')
    await wrapper.find('[data-testid="pilot-sheet"] button').trigger('click')

    // THEN both centre on the first one
    expect(wrapper.emitted('focus')).toEqual([[[36.5, 36.9]], [[36.5, 36.9]]])
  })
})

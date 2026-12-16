// @vitest-environment happy-dom
// A visitor gets a game master's free task without its order, its target nor its title: the missions panel and the
// missions table call it by its kind.
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import MissionsPanel from '@/components/campaign/panels/MissionsPanel.vue'
import TablesPanel from '@/components/campaign/panels/TablesPanel.vue'
import type { CampaignSitac } from '@/types/campaign'
import type { MapModel } from '@/utils/campaign'

const MODEL = { zones: [], players: [] } as unknown as MapModel
const UNTITLED = { missions: [{ id: 3, description: '', kind: 'free', reward: 80, by: 'gm' }] } as unknown as CampaignSitac
const TITLED = {
  missions: [{ id: 3, kind: 'free', title: 'Escort Colt 1 (80 cr.)', text: 'Escort Colt 1', target: [36.4, 37], reward: 80 }],
} as unknown as CampaignSitac

describe('a free task without its title', () => {
  it('is called by its kind, once, in the missions panel', () => {
    const item = mount(MissionsPanel, { props: { sitac: UNTITLED, model: MODEL } }).find('[data-testid="mission-item"]')

    expect(item.find('[data-testid="mission-title"]').text()).toBe('Tâche libre')
    expect(item.text().match(/Tâche libre/g)).toHaveLength(1)
    expect(item.text()).toContain('Tâche du game master')
    expect(item.attributes('disabled')).toBeDefined()
  })

  it('is called by its kind in the missions table', async () => {
    const wrapper = mount(TablesPanel, { props: { sitac: UNTITLED, model: MODEL } })
    await wrapper.find('[data-testid="tables-tab-missions"]').trigger('click')

    expect(wrapper.find('tbody tr td').text()).toBe('Tâche libre')
  })

  it('keeps its title, its kind and its order when they are sent', () => {
    const item = mount(MissionsPanel, { props: { sitac: TITLED, model: MODEL } }).find('[data-testid="mission-item"]')

    expect(item.find('[data-testid="mission-title"]').text()).toBe('Escort Colt 1 (80 cr.)')
    expect(item.text()).toContain('Tâche libre')
    expect(item.find('[data-testid="mission-text"]').text()).toBe('Escort Colt 1')
  })
})

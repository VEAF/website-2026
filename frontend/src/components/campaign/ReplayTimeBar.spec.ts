// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ReplayTimeBar from '@/components/campaign/ReplayTimeBar.vue'
import { groupTransmissions } from '@/utils/radioTimeline'

const MIN = 60_000
const T0 = Date.parse('2026-12-19T12:00:00Z')
// 10 min of flight, a pause, 5 min more
const spans = [
  { since: T0, until: T0 + 10 * MIN },
  { since: T0 + 30 * MIN, until: T0 + 35 * MIN },
]

function bar(extra: Record<string, unknown> = {}) {
  return mount(ReplayTimeBar, {
    props: { spans, time: T0 + 5 * MIN, offset: 5 * MIN, total: 15 * MIN, playing: false, speed: 1, ...extra },
  })
}

describe('ReplayTimeBar', () => {
  it('draws one bar per stretch of flight, as wide as it lasted', () => {
    const segments = bar().findAll('[data-testid="replay-segment"]')
    expect(segments).toHaveLength(2)
    expect(segments[0].attributes('style')).toContain(`flex-grow: ${10 * MIN}`)
    expect(segments[1].attributes('style')).toContain(`flex-grow: ${5 * MIN}`)
  })

  it('goes to the moment under the pointer on a stretch', async () => {
    const wrapper = bar()
    const second = wrapper.findAll('[data-testid="replay-segment"]')[1]
    second.element.getBoundingClientRect = () => ({ left: 100, width: 200, top: 0, height: 10 }) as DOMRect
    await second.trigger('click', { clientX: 150 })
    expect(wrapper.emitted('seek')?.[0]).toEqual([T0 + 30 * MIN + 1.25 * MIN])
  })

  it('plays, jumps 30 s, changes speed and moves along the slider', async () => {
    const wrapper = bar()
    await wrapper.get('[data-testid="replay-toggle"]').trigger('click')
    await wrapper.get('[data-testid="replay-back"]').trigger('click')
    await wrapper.get('[data-testid="replay-forward"]').trigger('click')
    await wrapper.get('[data-testid="replay-speed-4"]').trigger('click')
    await wrapper.get('[data-testid="replay-slider"]').setValue(String(12 * MIN))
    expect(wrapper.emitted('toggle')).toHaveLength(1)
    expect(wrapper.emitted('jump')).toEqual([[-30], [30]])
    expect(wrapper.emitted('speed')).toEqual([[4]])
    expect(wrapper.emitted('seekOffset')).toEqual([[12 * MIN]])
  })

  it('offers the next stretch until the last one is reached', async () => {
    const wrapper = bar()
    await wrapper.get('[data-testid="replay-next"]').trigger('click')
    expect(wrapper.emitted('next')).toHaveLength(1)
    await wrapper.setProps({ time: T0 + 31 * MIN })
    expect(wrapper.get('[data-testid="replay-next"]').attributes('disabled')).toBeDefined()
  })

  it('shows the selection of the buffer on the stretches it covers', () => {
    const wrapper = bar({ marks: { since: T0 + 8 * MIN, until: T0 + 32 * MIN } })
    expect(wrapper.findAll('[data-testid="replay-selection"]')).toHaveLength(2)
  })
  it('draws the marks on their stretch, and a click goes 30 s before', async () => {
    // GIVEN a mark in each stretch, and one in the pause
    const timelineMarks = [
      { time: T0 + 5 * MIN, text: 'merge', by: 'Zip' },
      { time: T0 + 20 * MIN, text: 'lost', by: null },
      { time: T0 + 32 * MIN, text: 'RTB', by: 'Rex' },
    ]
    const wrapper = bar({ timelineMarks })
    // THEN only the two in the flight are drawn, named by text and author
    const marks = wrapper.findAll('[data-testid="replay-mark"]')
    expect(marks).toHaveLength(2)
    expect(marks[0].attributes('title')).toBe('merge — Zip')
    // WHEN one is clicked
    await marks[1].trigger('click')
    // THEN the player goes 30 s before it
    expect(wrapper.emitted('seek')?.[0]).toEqual([T0 + 32 * MIN - 30_000])
  })

  it('draws the radio traffic under the bar, apart from the marks, and a click goes 2 s before it', async () => {
    // GIVEN a lone call in the first stretch, and two close calls in the second, by two pilots on two frequencies
    const radioGroups = groupTransmissions([
      { id: 1, since: T0 + 2 * MIN, until: T0 + 2 * MIN + 3000, sender: 'Zip', frequency: 251, modulation: 'AM', web: false },
      { id: 2, since: T0 + 31 * MIN, until: T0 + 31 * MIN + 4000, sender: 'Zip', frequency: 251, modulation: 'AM', web: false },
      { id: 3, since: T0 + 31 * MIN + 10_000, until: T0 + 31 * MIN + 12_000, sender: 'Rex', frequency: 305, modulation: 'AM', web: false },
    ])
    const wrapper = bar({ radioGroups, timelineMarks: [{ time: T0 + 2 * MIN, text: 'merge', by: 'Zip' }] })
    // THEN a tick and a band, outside the bar where the marks are
    const tick = wrapper.get('[data-testid="radio-tick"]')
    const band = wrapper.get('[data-testid="radio-band"]')
    expect(wrapper.get('[data-testid="replay-mark"]').element.contains(tick.element)).toBe(false)
    expect(tick.attributes('title')).toBe('1 message radio — Zip — 251.000 MHz')
    expect(band.attributes('title')).toBe('2 messages radio — Zip, Rex — 251.000 / 305.000 MHz')
    // WHEN the band is clicked
    await band.trigger('click')
    // THEN the player goes 2 s before its start, and not where the stretch under it was clicked
    expect(wrapper.emitted('seek')).toEqual([[T0 + 31 * MIN - 2000]])
  })

  it('draws no radio lane without radio traffic', () => {
    expect(bar().find('[data-testid="radio-lane"]').exists()).toBe(false)
  })

  it('lists the marks, a pick going 30 s before', async () => {
    const wrapper = bar({ timelineMarks: [{ time: T0 + 5 * MIN, text: 'merge', by: 'Zip' }] })
    await wrapper.get('[data-testid="replay-marks-toggle"]').trigger('click')
    const list = wrapper.get('[data-testid="replay-marks-list"]')
    expect(list.text()).toContain('merge')
    await list.get('button').trigger('click')
    expect(wrapper.emitted('seek')?.[0]).toEqual([T0 + 5 * MIN - 30_000])
  })

  it('shows no list of marks when there is none', () => {
    expect(bar().find('[data-testid="replay-marks"]').exists()).toBe(false)
  })
})

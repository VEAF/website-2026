// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import SortableTh from './SortableTh.vue'

describe('SortableTh', () => {
  it('asks for its column, then for the reverse, and says so to a screen reader', async () => {
    const wrapper = mount(SortableTh, { props: { modelValue: 'other', column: 'name' }, slots: { default: 'Nom' } })
    expect(wrapper.attributes('aria-sort')).toBe('none')

    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['name']])

    await wrapper.setProps({ modelValue: 'name' })
    expect(wrapper.attributes('aria-sort')).toBe('ascending')
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual(['-name'])
  })
})

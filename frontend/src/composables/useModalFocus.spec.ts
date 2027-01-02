// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick, ref } from 'vue'
import { useModalFocus } from '@/composables/useModalFocus'

const Page = defineComponent({
  setup() {
    const open = ref(false)
    const panel = ref<HTMLElement | null>(null)
    useModalFocus(panel)
    return { open, panel }
  },
  template: `<div>
    <button id="opener" @click="open = true">Ouvrir</button>
    <div v-if="open" ref="panel"><button id="close" @click="open = false">x</button><input id="field" /><button id="ok">ok</button></div>
  </div>`,
})

const focused = () => document.activeElement?.id

describe('the keyboard in a dialog', () => {
  const page = mount(Page, { attachTo: document.body })
  afterEach(() => page.unmount())

  it('goes in, stays in, and comes back to the button that opened it', async () => {
    const opener = page.get<HTMLElement>('#opener')
    opener.element.focus()
    await opener.trigger('click')
    expect(focused()).toBe('field')

    page.get<HTMLElement>('#ok').element.focus()
    await page.get('#ok').trigger('keydown', { key: 'Tab' })
    expect(focused()).toBe('close')
    await page.get('#close').trigger('keydown', { key: 'Tab', shiftKey: true })
    expect(focused()).toBe('ok')

    await page.get('#close').trigger('click')
    await nextTick()
    expect(focused()).toBe('opener')
  })
})

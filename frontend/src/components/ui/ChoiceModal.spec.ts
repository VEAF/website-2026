// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import ChoiceModal from '@/components/ui/ChoiceModal.vue'

vi.mock('@/api/modules', () => ({
  getModules: async () => [{ id: 1, name: 'F-16C', long_name: 'F-16C Viper', code: 'f16', type: 2, type_as_string: 'Avion' }],
}))
vi.mock('@/api/calendar', () => ({ getTasks: async () => [] }))

it('keeps the keyboard in the window once an aircraft is chosen', async () => {
  const props = { visible: false, eventModuleIds: [], choice: null, priority: 1 }
  const modal = mount(ChoiceModal, { props, attachTo: document.body, global: { plugins: [createPinia()] } } as never)
  await modal.setProps({ visible: true } as never)
  await flushPromises()
  const field = document.getElementById('choice-module')!
  expect(document.activeElement).toBe(field)

  const press = (key: string) => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  press('ArrowDown')
  await flushPromises()
  const option = document.getElementById(field.getAttribute('aria-activedescendant')!)
  expect(option?.textContent).toContain('F-16C')
  press('Enter')
  await flushPromises()

  expect(document.activeElement?.getAttribute('aria-label')).toBe('Choisir un autre module')
  modal.unmount()
})

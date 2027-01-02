// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, ref } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { useTable } from '@/composables/useTable'
import type { TableLocale } from '@/utils/tableTexts'
import TableHead from './TableHead.vue'

interface Row {
  name: string
  team?: string
  status: number
  size: number
  at: string
}
const row = (name: string, status: number, size: number, at: string): Row => ({ name, status, size, at })
const ROWS = [
  { ...row('Alpha', 1, 60, '2026-12-01T12:00:00Z'), team: '735th' },
  row('Bravo', 2, 120, '2026-12-05T12:00:00Z'),
  row('Charlie', 2, 180, '2026-12-09T12:00:00Z'),
]

let wrapper: VueWrapper
const locale = ref<TableLocale>('fr')
function open(pageSize?: number) {
  const Table = defineComponent({
    components: { TableHead },
    setup: () =>
      useTable(
        () => ROWS,
        {
          name: { label: 'Nom' },
          team: { label: 'Escadre', empty: 'Sans escadre' },
          status: { label: 'Statut', format: (v) => (v === 1 ? 'Cadet' : 'Membre') },
          size: { label: 'Durée', kind: 'number', unit: { label: 'min', factor: 60 } },
          at: { label: 'Date', kind: 'date' },
          actions: { label: 'Actions', kind: 'actions' },
        },
        { sort: 'name', pageSize, locale: () => locale.value },
      ),
    template: `<table><TableHead :table="table" /><tbody><tr v-for="r in shown" :key="r.name">{{ r.name }}</tr></tbody></table>
      <button class="next" @click="page++">{{ page }}/{{ pages }}</button>`,
  })
  wrapper = mount(Table, { attachTo: document.body })
}
afterEach(() => {
  wrapper.unmount()
  locale.value = 'fr'
})

const names = () => wrapper.findAll('tbody tr').map((r) => r.text())
const menu = () => document.querySelector<HTMLElement>('[data-test="column-menu"]')
const inMenu = <T extends HTMLElement = HTMLElement>(what: string) => menu()!.querySelector<T>(what)!
async function openMenu(column: string) {
  await wrapper.find(`[data-filter="${column}"]`).trigger('click')
  await flushPromises()
}
async function click(what: string) {
  inMenu(what).click()
  await flushPromises()
}
async function type(what: string, text: string) {
  const input = inMenu<HTMLInputElement>(what)
  input.value = text
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}
async function ok() {
  menu()!.dispatchEvent(new Event('submit', { cancelable: true }))
  await flushPromises()
}

describe('TableHead', () => {
  it('offers a sort and a filter on every column but the buttons', () => {
    open()
    const columns = (attribute: string) => wrapper.findAll(`[${attribute}]`).map((b) => b.attributes(attribute))
    expect(columns('data-sort')).toEqual(['name', 'team', 'status', 'size', 'at'])
    expect(columns('data-filter')).toEqual(['name', 'team', 'status', 'size', 'at'])
  })

  it('sorts on a click of the name, the largest first for a number, and says so to a screen reader', async () => {
    open()
    expect(wrapper.find('th').attributes('aria-sort')).toBe('ascending')
    await wrapper.find('[data-sort="name"]').trigger('click')
    expect(names()).toEqual(['Charlie', 'Bravo', 'Alpha'])
    expect(wrapper.find('th').attributes('aria-sort')).toBe('descending')
    await wrapper.find('[data-sort="size"]').trigger('click')
    expect(names()).toEqual(['Charlie', 'Bravo', 'Alpha'])
    await openMenu('size')
    await click('[data-test="sort-asc"]')
    expect(names()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(menu()).toBeNull()
  })

  it('unticks a value, says the filter above the columns, and takes it off', async () => {
    open()
    await openMenu('status')
    expect(menu()!.textContent).toContain('Cadet')
    await click('[data-value="1"]')
    expect(names()).toHaveLength(3) // nothing changes before OK
    await ok()
    expect(names()).toEqual(['Bravo', 'Charlie'])
    expect(wrapper.find('[data-test="active-filters"]').text()).toContain('2 sur 3 lignes')
    expect(wrapper.find('[data-clear="status"]').text()).toContain('sauf Cadet')
    await wrapper.find('[data-clear="status"]').trigger('click')
    expect(names()).toHaveLength(3)
    expect(wrapper.find('[data-test="active-filters"]').exists()).toBe(false)
  })

  it('keeps one value: untick all, tick it; nothing ticked cannot be applied', async () => {
    open()
    await openMenu('name')
    await click('[data-test="all"]')
    expect(inMenu<HTMLButtonElement>('[data-test="apply"]').disabled).toBe(true)
    await click('[data-value="Bravo"]')
    await ok()
    expect(names()).toEqual(['Bravo'])
  })

  it('keeps what was typed, by name for a coded value', async () => {
    open()
    await openMenu('name')
    await type('[data-test="search"]', 'AL')
    await ok()
    expect(names()).toEqual(['Alpha'])
    await wrapper.find('[data-test="clear-filters"]').trigger('click')
    await openMenu('status')
    await type('[data-test="search"]', 'memb')
    await ok()
    expect(names()).toEqual(['Bravo', 'Charlie'])
  })

  it('takes a search typed over the values already kept, and forgets it once erased', async () => {
    open()
    await openMenu('name')
    await click('[data-test="all"]')
    await click('[data-value="Alpha"]')
    await ok()
    await openMenu('name')
    await type('[data-test="search"]', 'bra')
    await type('[data-test="search"]', '')
    await ok()
    expect(names()).toEqual(['Alpha'])
    await openMenu('name')
    await type('[data-test="search"]', 'bra')
    await ok()
    expect(names()).toEqual(['Bravo'])
  })

  it('finds the empty cells by the name the table gives them', async () => {
    open()
    await openMenu('team')
    await type('[data-test="search"]', 'sans')
    await ok()
    expect(names()).toEqual(['Bravo', 'Charlie'])
  })

  it('takes a range of numbers in the unit shown, and a range of days; the filters combine', async () => {
    open()
    await openMenu('size')
    await type('[data-test="from"]', '2')
    await ok()
    expect(names()).toEqual(['Bravo', 'Charlie'])
    await openMenu('at')
    await type('[data-test="to"]', '2026-12-05')
    await ok()
    expect(names()).toEqual(['Bravo'])
    await openMenu('size')
    expect(inMenu<HTMLInputElement>('[data-test="from"]').value).toBe('2')
    await click('[data-test="clear"]')
    expect(names()).toEqual(['Alpha', 'Bravo'])
  })

  it('offers only the values the other filters leave', async () => {
    open()
    await openMenu('name')
    await click('[data-value="Alpha"]')
    await ok()
    await openMenu('status')
    expect(menu()!.querySelector('[data-value="1"]')).toBeNull()
    expect(menu()!.querySelector('[data-value="2"]')).not.toBeNull()
  })

  it('closes on Escape without a change, and gives the focus back to the funnel', async () => {
    open()
    const funnel = wrapper.find<HTMLElement>('[data-filter="name"]')
    funnel.element.focus()
    await openMenu('name')
    expect(menu()!.contains(document.activeElement)).toBe(true)
    menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(funnel.element)
  })

  it('goes back to the first page on a new sort or filter, and filters every page', async () => {
    open(1)
    await wrapper.find('.next').trigger('click')
    expect(wrapper.find('.next').text()).toBe('2/3')
    await openMenu('status')
    await click('[data-value="1"]')
    await ok()
    expect(wrapper.find('.next').text()).toBe('1/2')
    expect(names()).toEqual(['Bravo'])
  })

  it('speaks the language of the page', async () => {
    locale.value = 'en'
    open()
    await openMenu('name')
    expect(menu()!.textContent).toContain('A to Z')
  })
})

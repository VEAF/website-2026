// @vitest-environment happy-dom
// The menu's item form: the place is picked among the siblings, never typed as a number.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MenuListView from '@/components/admin/MenuListView.vue'
import type { AdminMenuItemTree } from '@/types/api'

vi.mock('@/api/menu', () => ({
  getAdminMenuItems: vi.fn(),
  getAdminMenuTree: vi.fn(),
  getAdminMenuTypes: vi.fn(async () => [{ value: 1, label: 'Menu' }, { value: 2, label: 'Url personnalisée' }]),
  createAdminMenuItem: vi.fn(),
  updateAdminMenuItem: vi.fn(),
  deleteAdminMenuItem: vi.fn(),
}))
vi.mock('@/api/urls', () => ({ getAdminUrls: vi.fn(async () => ({ items: [], total: 0 })) }))
vi.mock('@/api/pages', () => ({ getAdminPages: vi.fn(async () => ({ items: [], total: 0 })) }))
vi.mock('@/composables/useToast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
import { createAdminMenuItem, getAdminMenuItems, getAdminMenuTree, updateAdminMenuItem } from '@/api/menu'

function item(id: number, label: string, position: number, over: Partial<AdminMenuItemTree> = {}): AdminMenuItemTree {
  return {
    id,
    label,
    type: 2,
    type_as_string: null,
    icon: null,
    theme_classes: null,
    enabled: true,
    position,
    link: 'https://test.com',
    restriction: 0,
    menu_id: null,
    url_id: null,
    url_slug: null,
    page_id: null,
    page_title: null,
    items: [],
    ...over,
  }
}

// The root holds Menu, B and C; their numbers have a gap, as an old menu's may. Menu holds D.
const child = item(4, 'D', 1, { menu_id: 1 })
const root = [item(1, 'Menu', 1, { type: 1, items: [child] }), item(2, 'B', 5), item(3, 'C', 9)]

async function mountView() {
  const wrapper = mount(MenuListView)
  await flushPromises()
  return wrapper
}

type Wrapper = Awaited<ReturnType<typeof mountView>>
const place = (w: Wrapper) => w.find<HTMLSelectElement>('[data-test="menu-place"]')
const labels = (w: Wrapper) => place(w).findAll('option').map((o) => o.text())

describe('MenuListView: the place of an item', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getAdminMenuTree).mockResolvedValue(root)
    vi.mocked(getAdminMenuItems).mockImplementation(async (params) => {
      const all = [...root, child].map((i) => ({ ...i, menu_label: null }))
      const types = params?.filters ? JSON.parse(params.filters).type.in : null
      const items = types ? all.filter((i) => types.includes(i.type)) : all
      return { items, total: items.length }
    })
  })

  it('offers a new item every place, the end by default, and sends the one picked', async () => {
    // GIVEN
    const wrapper = await mountView()

    // WHEN
    await wrapper.find('.btn-primary').trigger('click')

    // THEN
    expect(labels(wrapper)).toEqual(['Au début', 'Après « Menu »', 'Après « B »', 'À la fin, après « C »'])
    expect(place(wrapper).element.value).toBe('4')

    // WHEN
    await place(wrapper).setValue('1')
    await wrapper.find('form').trigger('submit')

    // THEN
    expect(vi.mocked(createAdminMenuItem).mock.calls[0][0].position).toBe(1)
  })

  it('keeps the place of an item edited without moving it, whatever its number', async () => {
    // GIVEN
    const wrapper = await mountView()

    // WHEN B, second but numbered 5, is edited and saved
    await wrapper.findAll('[title="Modifier"]')[1].trigger('click')

    // THEN
    expect(labels(wrapper)).toEqual(['Au début', 'Après « Menu »', 'À la fin, après « C »'])
    await wrapper.find('form').trigger('submit')
    expect(vi.mocked(updateAdminMenuItem).mock.calls[0][1].position).toBe(2)
  })

  it('goes to the end of another parent when the parent changes', async () => {
    // GIVEN
    const wrapper = await mountView()
    await wrapper.findAll('[title="Modifier"]')[1].trigger('click')

    // WHEN
    await wrapper.find('[data-test="menu-parent"]').setValue('1')

    // THEN
    expect(labels(wrapper)).toEqual(['Au début', 'À la fin, après « D »'])
    expect(place(wrapper).element.value).toBe('2')
  })
})

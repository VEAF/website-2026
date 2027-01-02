<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import {
  getAdminMenuItems,
  getAdminMenuTree,
  getAdminMenuTypes,
  createAdminMenuItem,
  updateAdminMenuItem,
  deleteAdminMenuItem,
} from '@/api/menu'
import { getAdminUrls } from '@/api/urls'
import { getAdminPages } from '@/api/pages'
import type { AdminMenuItem, AdminMenuItemTree, MenuItemCreate, Url, Page } from '@/types/api'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'

const { confirm } = useConfirm()
const toast = useToast()

// Type constants (loaded from backend)
const typeOptions = ref<{ value: number; label: string }[]>([])

const typeLabels = computed(() => Object.fromEntries(typeOptions.value.map((t) => [t.value, t.label])))

const restrictionOptions = [
  { value: 0, label: 'Tout le monde' },
  { value: 1, label: 'Au moins invité' },
  { value: 2, label: 'Au moins cadet' },
  { value: 3, label: 'Membre' },
]

const restrictionLabels: Record<number, string> = Object.fromEntries(
  restrictionOptions.map((r) => [r.value, r.label]),
)

// Data
const items = ref<AdminMenuItem[]>([])
const total = ref(0)
const loading = ref(false)

// Reference data for selects
const parentMenuItems = ref<AdminMenuItem[]>([])
const menuTree = ref<AdminMenuItemTree[]>([])
const availableUrls = ref<Url[]>([])
const availablePages = ref<Page[]>([])

// Search & filters
const searchInput = ref('')
const search = ref('')
const typeFilter = ref<number | null>(null)
const enabledFilter = ref<boolean | null>(null)
let searchTimeout: ReturnType<typeof setTimeout> | null = null

const restrictionFilter = ref<number | null>(null)
const sort = ref('')

// Pagination
const currentPage = ref(1)
const pageSize = 50
const totalPages = ref(1)

// Form
const showForm = ref(false)
const editingItemId = ref<number | null>(null)
const itemForm = ref<MenuItemCreate>({
  label: '',
  type: 2,
  icon: null,
  theme_classes: null,
  enabled: false,
  position: null,
  link: null,
  restriction: 0,
  menu_id: null,
  url_id: null,
  page_id: null,
})

// The items of a menu (the root when null), in the order they are shown
function childrenOf(menuId: number | null, items = menuTree.value): AdminMenuItemTree[] {
  if (menuId === null) return items
  for (const item of items) {
    if (item.id === menuId) return item.items
    const found = childrenOf(menuId, item.items)
    if (found.length) return found
  }
  return []
}

// The places the item can take among its siblings; the server shifts the others
const placeOptions = computed(() => {
  const siblings = childrenOf(itemForm.value.menu_id).filter((i) => i.id !== editingItemId.value)
  return [
    { value: 1, label: 'Au début' },
    ...siblings.map((sibling, index) => {
      const after = `après « ${sibling.label || `#${sibling.id}`} »`
      const last = index === siblings.length - 1
      return { value: index + 2, label: last ? `À la fin, ${after}` : `A${after.slice(1)}` }
    }),
  ]
})

function onParentChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  itemForm.value.menu_id = value === '' ? null : Number(value)
  itemForm.value.position = placeOptions.value.length
}

function onSearchInput(event: Event) {
  const value = (event.target as HTMLInputElement).value
  searchInput.value = value
  if (searchTimeout) clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    search.value = value
  }, 300)
}

let lastRequest = 0

async function loadItems() {
  const request = ++lastRequest
  loading.value = true
  try {
    const params: Record<string, unknown> = {
      skip: (currentPage.value - 1) * pageSize,
      limit: pageSize,
    }
    if (search.value) params.search = search.value
    if (typeFilter.value !== null) params.type = typeFilter.value
    if (enabledFilter.value !== null) params.enabled = enabledFilter.value
    if (restrictionFilter.value !== null) params.restriction = restrictionFilter.value
    if (sort.value) params.sort = sort.value

    const result = await getAdminMenuItems(params as Parameters<typeof getAdminMenuItems>[0])
    if (request !== lastRequest) return // a later choice was asked meanwhile
    items.value = result.items
    total.value = result.total
    totalPages.value = Math.max(1, Math.ceil(result.total / pageSize))
  } catch (e) {
    if (request !== lastRequest) return
    toast.error(e)
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

async function loadReferenceData() {
  try {
    const [menuResult, tree, urlResult, pageResult, types] = await Promise.all([
      getAdminMenuItems({ type: 1, limit: 100 }),
      getAdminMenuTree(),
      getAdminUrls({ limit: 100 }),
      getAdminPages({ limit: 100 }),
      getAdminMenuTypes(),
    ])
    parentMenuItems.value = menuResult.items
    menuTree.value = tree
    availableUrls.value = urlResult.items
    availablePages.value = pageResult.items
    typeOptions.value = types
  } catch (e) {
    toast.error(e)
  }
}

watch([restrictionFilter, sort, search, typeFilter, enabledFilter], () => {
  currentPage.value = 1
  loadItems()
})

function goToPage(page: number) {
  currentPage.value = page
  loadItems()
}

function openNew() {
  editingItemId.value = null
  itemForm.value = {
    label: '',
    type: 2,
    icon: null,
    theme_classes: null,
    enabled: false,
    position: null,
    link: null,
    restriction: 0,
    menu_id: null,
    url_id: null,
    page_id: null,
  }
  itemForm.value.position = placeOptions.value.length
  showForm.value = true
}

function openEdit(item: AdminMenuItem) {
  editingItemId.value = item.id
  itemForm.value = {
    label: item.label,
    type: item.type,
    icon: item.icon,
    theme_classes: item.theme_classes,
    enabled: item.enabled,
    // Its place, not its number: the numbers of an old menu may have gaps or duplicates
    position: childrenOf(item.menu_id).findIndex((i) => i.id === item.id) + 1 || null,
    link: item.link,
    restriction: item.restriction,
    menu_id: item.menu_id,
    url_id: item.url_id,
    page_id: item.page_id,
  }
  showForm.value = true
}

async function handleSubmit() {
  loading.value = true
  try {
    if (editingItemId.value) {
      await updateAdminMenuItem(editingItemId.value, itemForm.value)
      toast.success('Élément modifié avec succès')
    } else {
      await createAdminMenuItem(itemForm.value)
      toast.success('Élément créé avec succès')
    }
    showForm.value = false
    await loadItems()
    await loadReferenceData()
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

async function handleDelete(item: AdminMenuItem) {
  const label = item.label || `#${item.id}`
  if (!(await confirm(`Supprimer l'élément "${label}" ?`))) return
  loading.value = true
  try {
    await deleteAdminMenuItem(item.id)
    toast.success('Élément supprimé avec succès')
    await loadItems()
    await loadReferenceData()
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  await Promise.all([loadItems(), loadReferenceData()])
})
</script>

<template>
  <div>
    <!-- Search & Filters -->
    <div class="flex flex-wrap gap-4 mb-4">
      <div class="relative flex-1 min-w-[200px]">
        <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"></i>
        <input
          :value="searchInput"
          @input="onSearchInput"
          type="text"
          placeholder="Rechercher par libellé..."
          class="input pl-9 w-full"
        />
      </div>
      <select
        aria-label="Type"
        :value="typeFilter ?? ''"
        @change="
          typeFilter =
            ($event.target as HTMLSelectElement).value === ''
              ? null
              : Number(($event.target as HTMLSelectElement).value)
        "
        class="input w-48"
      >
        <option value="">Tous les types</option>
        <option v-for="opt in typeOptions" :key="opt.value" :value="opt.value">
          {{ opt.label }}
        </option>
      </select>
      <select
        aria-label="Statut"
        :value="enabledFilter ?? ''"
        @change="
          enabledFilter =
            ($event.target as HTMLSelectElement).value === ''
              ? null
              : ($event.target as HTMLSelectElement).value === 'true'
        "
        class="input w-40"
      >
        <option value="">Tous les statuts</option>
        <option value="true">Activé</option>
        <option value="false">Désactivé</option>
      </select>
      <select v-model="restrictionFilter" class="input w-48" aria-label="Restriction" data-test="filter-restriction">
        <option :value="null">Toutes les restrictions</option>
        <option v-for="opt in restrictionOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
      </select>
      <button class="btn-primary" @click="openNew">
        <i class="fa-solid fa-plus mr-1"></i>Ajouter un élément
      </button>
    </div>

    <!-- Form -->
    <div v-if="showForm" class="card mb-6">
      <h3 class="text-lg font-semibold mb-4">
        {{ editingItemId ? "Modifier l'élément" : 'Ajouter un élément' }}
      </h3>
      <form class="space-y-4" @submit.prevent="handleSubmit">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label for="item-form-label" class="label">Libellé</label>
            <input id="item-form-label" v-model="itemForm.label" type="text" class="input" maxlength="64" />
          </div>
          <div>
            <label for="item-form-type" class="label">Type</label>
            <select id="item-form-type" v-model.number="itemForm.type" class="input" required>
              <option v-for="opt in typeOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label for="item-form-icon" class="label">Icône (classe FA)</label>
            <input id="item-form-icon" v-model="itemForm.icon" type="text" class="input" maxlength="64" placeholder="ex: fa-solid fa-home" />
          </div>
          <div>
            <label for="item-form-theme-classes" class="label">Classes CSS</label>
            <input id="item-form-theme-classes" v-model="itemForm.theme_classes" type="text" class="input" maxlength="255" />
          </div>
          <div>
            <label class="label" for="menu-item-place">Place</label>
            <select id="menu-item-place" v-model="itemForm.position" class="input" data-test="menu-place">
              <option v-for="opt in placeOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
            </select>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label for="item-form-restriction" class="label">Restriction d'accès</label>
            <select id="item-form-restriction" v-model.number="itemForm.restriction" class="input">
              <option v-for="opt in restrictionOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
          </div>
          <div>
            <label class="label" for="menu-parent">Menu parent</label>
            <select
              id="menu-parent"
              :value="itemForm.menu_id ?? ''"
              @change="onParentChange"
              class="input"
              data-test="menu-parent"
            >
              <option value="">Aucun (racine)</option>
              <option
                v-for="parent in parentMenuItems"
                :key="parent.id"
                :value="parent.id"
                :disabled="editingItemId === parent.id"
              >
                {{ parent.label || `Menu #${parent.id}` }}
              </option>
            </select>
          </div>
          <div class="flex items-end">
            <label class="flex items-center space-x-2 pb-2">
              <input v-model="itemForm.enabled" type="checkbox" class="rounded-sm" />
              <span class="text-sm">Activé</span>
            </label>
          </div>
        </div>

        <!-- Type-specific fields -->
        <div v-if="itemForm.type === 2">
          <label for="item-form-link" class="label">URL personnalisée</label>
          <input id="item-form-link" v-model="itemForm.link" type="url" class="input" placeholder="https://..." />
        </div>

        <div v-if="itemForm.type === 3">
          <label class="label" for="menu-url">URL (redirection)</label>
          <select
            id="menu-url"
            :value="itemForm.url_id ?? ''"
            @change="
              itemForm.url_id =
                ($event.target as HTMLSelectElement).value === ''
                  ? null
                  : Number(($event.target as HTMLSelectElement).value)
            "
            class="input"
          >
            <option value="">-- Sélectionner une URL --</option>
            <option v-for="u in availableUrls" :key="u.id" :value="u.id">
              {{ u.slug }} → {{ u.target }}
            </option>
          </select>
        </div>

        <div v-if="itemForm.type === 4">
          <label class="label" for="menu-page">Page</label>
          <select
            id="menu-page"
            :value="itemForm.page_id ?? ''"
            @change="
              itemForm.page_id =
                ($event.target as HTMLSelectElement).value === ''
                  ? null
                  : Number(($event.target as HTMLSelectElement).value)
            "
            class="input"
          >
            <option value="">-- Sélectionner une page --</option>
            <option v-for="p in availablePages" :key="p.id" :value="p.id">
              {{ p.title }} ({{ p.path }})
            </option>
          </select>
        </div>

        <p v-if="itemForm.type === 14" class="text-sm text-gray-500" data-test="radio-type-hint">
          <i class="fa-solid fa-circle-info mr-1"></i>Pointe vers la page « Message radio » (/radio). Visible seulement
          par les utilisateurs qui peuvent envoyer (rôle Radio ou administrateur, et non bannis), quelle que soit la
          restriction choisie.
        </p>
        <p v-if="itemForm.type === 15" class="text-sm text-gray-500" data-test="replays-type-hint">
          <i class="fa-solid fa-circle-info mr-1"></i>Pointe vers la page « Replays » (/replays), les enregistrements
          Tacview des serveurs. Visible par les membres (qui n'y voient que leurs vols) et par le rôle « Replays : voir tous
          les vols », quelle que soit la restriction choisie.
        </p>

        <div class="flex justify-end space-x-3">
          <button type="button" class="btn-secondary" @click="showForm = false">
            <i class="fa-solid fa-xmark mr-1"></i>Annuler
          </button>
          <button type="submit" class="btn-primary" :disabled="loading">
            <i class="fa-solid fa-floppy-disk mr-1"></i>{{ loading ? 'Enregistrement...' : editingItemId ? 'Modifier' : 'Créer' }}
          </button>
        </div>
      </form>
    </div>

    <!-- Table -->
    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <SortableTh v-model="sort" column="position" class="p-2">Position</SortableTh>
            <th class="p-2">Parent</th>
            <SortableTh v-model="sort" column="label" class="p-2">Libellé</SortableTh>
            <SortableTh v-model="sort" column="type" class="p-2">Type</SortableTh>
            <SortableTh v-model="sort" column="enabled" desc-first class="p-2">Activé</SortableTh>
            <SortableTh v-model="sort" column="restriction" class="p-2">Restriction</SortableTh>
            <th class="p-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!items.length">
            <td colspan="7" class="p-4 text-center text-gray-500">Aucun élément de menu</td>
          </tr>
          <tr v-for="item in items" :key="item.id" class="border-b hover:bg-gray-50">
            <td class="p-2 text-center">{{ item.position ?? '-' }}</td>
            <td class="p-2 text-xs text-gray-600">{{ item.menu_label || '-' }}</td>
            <td class="p-2">
              <div class="flex items-center gap-2">
                <i v-if="item.icon" :class="item.icon" class="text-gray-500"></i>
                <span class="font-medium">{{ item.label || '-' }}</span>
              </div>
            </td>
            <td class="p-2">
              <span class="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium bg-veaf-100 text-veaf-800">
                {{ typeLabels[item.type] ?? 'Inconnu' }}
              </span>
            </td>
            <td class="p-2">
              <span
                class="inline-flex items-center px-2 py-0.5 rounded-sm text-xs font-medium"
                :class="item.enabled ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'"
              >
                {{ item.enabled ? 'Oui' : 'Non' }}
              </span>
            </td>
            <td class="p-2 text-xs">{{ restrictionLabels[item.restriction] ?? '-' }}</td>
            <td class="p-2 space-x-3">
              <button class="text-veaf-600 hover:text-veaf-800 text-sm" title="Modifier" @click="openEdit(item)">
                <i class="fa-solid fa-edit"></i>
              </button>
              <button class="text-red-600 hover:text-red-800 text-sm" title="Supprimer" @click="handleDelete(item)">
                <i class="fa-solid fa-trash"></i>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Pagination -->
    <div v-if="totalPages > 1" class="flex items-center justify-between mt-4">
      <span class="text-sm text-gray-600">{{ total }} élément(s) au total</span>
      <div class="flex items-center space-x-2">
        <button class="btn-secondary text-sm" :disabled="currentPage <= 1" @click="goToPage(currentPage - 1)">
          <i class="fa-solid fa-chevron-left mr-1"></i>Précédent
        </button>
        <span class="text-sm text-gray-600">Page {{ currentPage }} sur {{ totalPages }}</span>
        <button class="btn-secondary text-sm" :disabled="currentPage >= totalPages" @click="goToPage(currentPage + 1)">
          Suivant<i class="fa-solid fa-chevron-right ml-1"></i>
        </button>
      </div>
    </div>
  </div>
</template>

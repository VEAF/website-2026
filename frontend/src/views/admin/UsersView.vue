<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { getAdminUsers, updateAdminUser, disableAdminUser } from '@/api/users'
import { getAdminStats } from '@/api/admin'
import { getDiscordStatusRoles } from '@/api/campaign'
import MergeAccounts from '@/components/admin/MergeAccounts.vue'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import type { AdminUser, AdminUserUpdate } from '@/types/user'
import { useToast } from '@/composables/useToast'
import { useConfirm } from '@/composables/useConfirm'

const toast = useToast()
const { confirm } = useConfirm()
const route = useRoute()

// localStorage persistence helpers
const STORAGE_PREFIX = 'admin.users.'

function loadStorage<T>(key: string, defaultValue: T): T {
  const raw = localStorage.getItem(STORAGE_PREFIX + key)
  if (raw === null) return defaultValue
  try { return JSON.parse(raw) } catch { return defaultValue }
}

function saveStorage(key: string, value: unknown): void {
  localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value))
}

// Data
const users = ref<AdminUser[]>([])
const total = ref(0)
const loading = ref(false)
const cadetsReadyCount = ref(0)

// Search and filters
const searchInput = ref('')
const search = ref('')
const statusFilter = ref<number | null>(
  route.query.status !== undefined ? Number(route.query.status) : null,
)
const roleFilter = ref<string | null>(null)
const simFilter = ref<'dcs' | 'bms' | null>(null)
const linkedFilter = ref<boolean | null>(null)
const disabledFilter = ref<boolean | null>(null)
const sort = ref(loadStorage<string>('sort', 'nickname'))
const currentPage = ref(loadStorage<number>('currentPage', 1))
const pageSize = ref(loadStorage<number>('pageSize', 50))
const pageSizeOptions = [10, 20, 50, 100]

let searchTimeout: ReturnType<typeof setTimeout> | null = null

function onSearchInput() {
  if (searchTimeout) clearTimeout(searchTimeout)
  searchTimeout = setTimeout(() => {
    search.value = searchInput.value
  }, 300)
}

const statusOptions = [
  { value: 0, label: 'Inconnu' },
  { value: 1, label: 'Cadet' },
  { value: 2, label: 'Membre' },
  { value: 3, label: 'Secrétaire adjoint' },
  { value: 4, label: 'Secrétaire' },
  { value: 5, label: 'Trésorier adjoint' },
  { value: 6, label: 'Trésorier' },
  { value: 7, label: 'Président adjoint' },
  { value: 8, label: 'Président' },
  { value: 9, label: 'Invité' },
]

const availableRoles = [
  { value: 'ROLE_USER', label: 'Utilisateur' },
  { value: 'ROLE_RECRUITER', label: 'Recruteur' },
  { value: 'ROLE_CAMPAIGN_MAP', label: 'Carte de campagne : visiteur (obsolète, sans effet)' },
  { value: 'ROLE_CAMPAIGN_ADVANCED', label: 'Carte de campagne : pilote avancé (obsolète, sans effet)' },
  { value: 'ROLE_CAMPAIGN_CONTROLLER', label: 'Carte de campagne : contrôleur (GCI, contrôle aérien)' },
  { value: 'ROLE_CAMPAIGN_GAMEMASTER', label: 'Carte de campagne : maître de jeu' },
  { value: 'ROLE_CAMPAIGN_ADMIN', label: 'Campagne : administrateur (restaure même avec des joueurs)' },
  { value: 'ROLE_RADIO', label: 'Radio : parler sur tous les serveurs (pour un invité ; membres et cadets le peuvent déjà)' },
  { value: 'ROLE_RADIO_LISTEN', label: 'Radio : écouter tous les serveurs, sans émettre (pour un invité)' },
  { value: 'ROLE_REPLAYS_ALL', label: 'Replays : voir tous les vols et télécharger les fichiers entiers (un membre ne voit que les siens)' },
  { value: 'ROLE_SITAC_RECORDER', label: 'SITAC : enregistrer (garder la mémoire, magnétoscope, programmations, désactiver)' },
  { value: 'ROLE_SITAC_BUFFER', label: 'SITAC : regarder la mémoire des deux dernières heures' },
  { value: 'ROLE_SITAC_RECORDINGS_ADMIN', label: 'SITAC : administrer les enregistrements (exporter, importer, supprimer)' },
  { value: 'ROLE_MISSION_UPLOAD', label: 'Missions : déposer un .miz sur un serveur (une mission peut lancer du code sur la machine)' },
  { value: 'ROLE_CADETS', label: 'Cadets : donner ou retirer le rôle Discord des cadets (pour le coordinateur)' },
  { value: 'ROLE_ADMIN', label: 'Administrateur' },
]

// every account is a ROLE_USER, most without it being written
const filterableRoles = availableRoles.filter((r) => r.value !== 'ROLE_USER')

const totalPages = computed(() => Math.ceil(total.value / pageSize.value))

// Edit form
const showEditForm = ref(false)
const editingUserId = ref<number | null>(null)
const editForm = ref<AdminUserUpdate>({
  email: '',
  nickname: '',
  roles: [],
  status: 0,
  discord: null,
  forum: null,
  sim_dcs: false,
  sim_bms: false,
  need_presentation: false,
  admin_comment: null,
})

let lastRequest = 0

async function loadUsers() {
  const request = ++lastRequest
  loading.value = true
  try {
    const params: Record<string, string | number | boolean> = {
      skip: (currentPage.value - 1) * pageSize.value,
      limit: pageSize.value,
    }
    if (search.value) params.search = search.value
    if (statusFilter.value !== null) params.status = statusFilter.value
    if (roleFilter.value !== null) params.role = roleFilter.value
    if (simFilter.value !== null) params.sim = simFilter.value
    if (linkedFilter.value !== null) params.discord_linked = linkedFilter.value
    if (disabledFilter.value !== null) params.disabled = disabledFilter.value
    params.sort = sort.value

    const result = await getAdminUsers(params)
    if (request !== lastRequest) return // a later choice was asked meanwhile
    users.value = result.items
    total.value = result.total
    // Auto-correct if current page is beyond results
    const maxPage = Math.max(1, Math.ceil(result.total / pageSize.value))
    if (currentPage.value > maxPage) {
      currentPage.value = maxPage
      await loadUsers()
      return
    }
  } catch (e) {
    if (request !== lastRequest) return
    toast.error(e)
  } finally {
    if (request === lastRequest) loading.value = false
  }
}

// Two accounts of the same person: this one is kept, the other is picked in the block
const mergingUser = ref<AdminUser | null>(null)
function openMerge(u: AdminUser) {
  showEditForm.value = false
  mergingUser.value = u
  window.scrollTo({ top: 0 })
}
function onMerged() {
  mergingUser.value = null
  loadUsers()
}

function openEditUser(u: AdminUser) {
  mergingUser.value = null
  editingUserId.value = u.id
  editForm.value = {
    email: u.email,
    nickname: u.nickname,
    roles: [...u.roles],
    status: u.status,
    discord: u.discord,
    forum: u.forum, // no longer shown (VEAF has no forum), sent back so that saving does not erase it
    sim_dcs: u.sim_dcs,
    sim_bms: u.sim_bms,
    need_presentation: u.need_presentation,
    admin_comment: u.admin_comment,
  }
  showEditForm.value = true
}

async function handleEditSubmit() {
  if (!editingUserId.value) return
  loading.value = true
  try {
    await updateAdminUser(editingUserId.value, editForm.value)
    toast.success('Utilisateur modifié avec succès')
    showEditForm.value = false
    await loadUsers()
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

async function handleDisableUser(u: AdminUser) {
  const confirmed = await confirm(
    `Êtes-vous sûr de vouloir désactiver le compte de "${u.nickname}" (${u.email}) ? Cette action est irréversible.`,
    { button: { label: 'Désactiver', icon: 'fa-solid fa-ban' } },
  )
  if (!confirmed) return

  loading.value = true
  try {
    await disableAdminUser(u.id)
    toast.success(`Le compte de "${u.nickname}" a été désactivé`)
    showEditForm.value = false
    await loadUsers()
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return '-'
  const d = new Date(dateStr)
  return d.toLocaleDateString('fr-FR')
}

function statusClass(status: number): string {
  if (status >= 3 && status <= 8) return 'bg-veaf-100 text-veaf-800'
  if (status === 2) return 'bg-green-100 text-green-800'
  if (status === 1) return 'bg-yellow-100 text-yellow-800'
  return 'bg-gray-100 text-gray-800'
}

function goToPage(page: number) {
  if (page < 1 || page > totalPages.value) return
  currentPage.value = page
  loadUsers()
}

watch([roleFilter, simFilter, linkedFilter, disabledFilter, sort, search, statusFilter, pageSize], () => {
  currentPage.value = 1
  loadUsers()
})

// Persist filter/pagination state to localStorage
watch([roleFilter, simFilter, linkedFilter, disabledFilter, sort, search, statusFilter, currentPage, pageSize], () => {
  saveStorage('search', search.value)
  saveStorage('statusFilter', statusFilter.value)
  saveStorage('sort', sort.value)
  saveStorage('currentPage', currentPage.value)
  saveStorage('pageSize', pageSize.value)
})

// The status follows Discord (page Rôles Discord): one given here to a linked account lasts until the next sync
const statusFollowsDiscord = ref(false)
async function loadStatusSource() {
  try {
    statusFollowsDiscord.value = (await getDiscordStatusRoles()) !== null
  } catch {
    // the form works without the hint
  }
}

onMounted(async () => {
  loadUsers()
  loadStatusSource()
  try {
    const stats = await getAdminStats()
    cadetsReadyCount.value = stats.cadets_ready_to_promote
  } catch {
    // silently fail
  }
})
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <!-- Cadet readiness notification -->
    <div
      v-if="cadetsReadyCount > 0"
      class="bg-green-50 border border-green-200 rounded-lg p-3 mb-4 flex items-center justify-between"
    >
      <div class="flex items-center text-green-800 text-sm">
        <i class="fa-solid fa-circle-check text-green-600 mr-2"></i>
        <span class="font-medium">
          {{ cadetsReadyCount }} cadet{{ cadetsReadyCount > 1 ? 's' : '' }}
          prêt{{ cadetsReadyCount > 1 ? 's' : '' }} à rejoindre l'association
        </span>
      </div>
      <button
        class="text-green-700 hover:text-green-900 text-sm font-medium underline"
        @click="statusFilter = 1"
      >
        Voir les cadets
      </button>
    </div>

    <!-- Search & Filter -->
    <div class="flex flex-col sm:flex-row gap-3 mb-4">
      <div class="relative flex-1">
        <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 text-sm"></i>
        <input
          :value="searchInput"
          type="text"
          class="input pl-9 w-full"
          placeholder="Rechercher par pseudo ou email..."
          @input="searchInput = ($event.target as HTMLInputElement).value; onSearchInput()"
        />
      </div>
      <select
        aria-label="Statut"
        :value="statusFilter ?? ''"
        class="input w-full sm:w-48"
        @change="statusFilter = ($event.target as HTMLSelectElement).value === '' ? null : Number(($event.target as HTMLSelectElement).value)"
      >
        <option value="">Tous les statuts</option>
        <option v-for="opt in statusOptions" :key="opt.value" :value="opt.value">
          {{ opt.label }}
        </option>
      </select>
    </div>
    <div class="flex flex-col sm:flex-row sm:flex-wrap gap-3 mb-4">
      <select v-model="roleFilter" class="input w-full sm:w-72" aria-label="Rôle" data-test="filter-role">
        <option :value="null">Tous les rôles</option>
        <option v-for="r in filterableRoles" :key="r.value" :value="r.value">{{ r.label }}</option>
      </select>
      <select v-model="simFilter" class="input w-full sm:w-56" aria-label="Simulateur" data-test="filter-sim">
        <option :value="null">Tous les simulateurs</option>
        <option value="dcs">DCS</option>
        <option value="bms">BMS</option>
      </select>
      <select v-model="linkedFilter" class="input w-full sm:w-56" aria-label="Discord lié ou non" data-test="filter-linked">
        <option :value="null">Discord lié ou non</option>
        <option :value="true">Discord lié</option>
        <option :value="false">Discord non lié</option>
      </select>
      <select v-model="disabledFilter" class="input w-full sm:w-56" aria-label="Comptes actifs ou non" data-test="filter-disabled">
        <option :value="null">Comptes actifs ou non</option>
        <option :value="false">Actifs</option>
        <option :value="true">Désactivés</option>
      </select>
    </div>

    <!-- Edit form -->
    <div v-if="showEditForm" class="card mb-6">
      <h3 class="text-lg font-semibold mb-4">Modifier l'utilisateur</h3>
      <form class="space-y-4" @submit.prevent="handleEditSubmit">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label for="edit-form-email" class="label">Email</label>
            <input id="edit-form-email" v-model="editForm.email" type="email" class="input" required />
          </div>
          <div>
            <label for="edit-form-nickname" class="label">Pseudo</label>
            <input id="edit-form-nickname" v-model="editForm.nickname" type="text" class="input" required />
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label for="edit-form-status" class="label">Statut</label>
            <select id="edit-form-status" v-model.number="editForm.status" class="input">
              <option v-for="opt in statusOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
            <p v-if="statusFollowsDiscord" class="mt-1 text-xs text-gray-600">
              Invité, cadet et membre suivent les rôles Discord si le compte est lié à Discord : donnez le rôle sur
              Discord. Les fonctions du bureau se choisissent ici.
            </p>
          </div>
          <div>
            <label class="label">Rôles</label>
            <div class="flex flex-wrap gap-3 mt-1">
              <label
                v-for="role in availableRoles"
                :key="role.value"
                class="flex items-center space-x-2"
              >
                <input
                  v-model="editForm.roles"
                  type="checkbox"
                  :value="role.value"
                  class="rounded-sm"
                />
                <span class="text-sm">{{ role.label }}</span>
              </label>
            </div>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label for="edit-form-discord" class="label">Discord</label>
            <input id="edit-form-discord" v-model="editForm.discord" type="text" class="input" />
          </div>
        </div>

        <div class="flex items-center space-x-6">
          <label class="flex items-center space-x-2">
            <input v-model="editForm.sim_dcs" type="checkbox" class="rounded-sm" />
            <span class="text-sm">DCS</span>
          </label>
          <label class="flex items-center space-x-2">
            <input v-model="editForm.sim_bms" type="checkbox" class="rounded-sm" />
            <span class="text-sm">BMS</span>
          </label>
          <label class="flex items-center space-x-2">
            <input v-model="editForm.need_presentation" type="checkbox" class="rounded-sm" />
            <span class="text-sm">Besoin de présentation</span>
          </label>
        </div>

        <div>
          <label for="edit-form-admin-comment" class="label">Commentaire admin</label>
          <textarea id="edit-form-admin-comment" v-model="editForm.admin_comment" class="input w-full" rows="3"></textarea>
        </div>

        <div class="flex justify-end space-x-3">
          <button type="button" class="btn-secondary" @click="showEditForm = false">
            <i class="fa-solid fa-xmark mr-1"></i>Annuler
          </button>
          <button type="submit" class="btn-primary" :disabled="loading">
            <i class="fa-solid fa-floppy-disk mr-1"></i>{{ loading ? 'Enregistrement...' : 'Modifier' }}
          </button>
        </div>
      </form>
    </div>

    <MergeAccounts
      v-if="mergingUser"
      :key="mergingUser.id"
      :keep="mergingUser"
      :roles="availableRoles"
      @done="onMerged"
      @close="mergingUser = null"
    />

    <!-- Users table -->
    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <SortableTh v-model="sort" column="id" class="p-2">N°</SortableTh>
            <SortableTh v-model="sort" column="nickname" class="p-2">Pseudo</SortableTh>
            <SortableTh v-model="sort" column="email" class="p-2">Email</SortableTh>
            <SortableTh v-model="sort" column="status" class="p-2">Statut</SortableTh>
            <SortableTh v-model="sort" column="discord" class="p-2">Discord</SortableTh>
            <SortableTh v-model="sort" column="sim_dcs" desc-first class="p-2">DCS</SortableTh>
            <SortableTh v-model="sort" column="sim_bms" desc-first class="p-2">BMS</SortableTh>
            <SortableTh v-model="sort" column="created_at" desc-first class="p-2">Inscription</SortableTh>
            <th class="p-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loading && !users.length">
            <td colspan="9" class="p-4 text-center text-gray-500">Chargement...</td>
          </tr>
          <tr v-else-if="!users.length">
            <td colspan="9" class="p-4 text-center text-gray-500">Aucun utilisateur</td>
          </tr>
          <tr
            v-for="u in users"
            :key="u.id"
            class="border-b hover:bg-gray-50"
          >
            <td class="p-2 text-gray-500">{{ u.id }}</td>
            <td class="p-2 font-medium">
              <i
                v-if="u.is_ready_to_promote"
                class="fa-solid fa-circle-check text-green-600 mr-1"
                title="Prêt à rejoindre l'association"
              ></i>{{ u.nickname }}
            </td>
            <td class="p-2">
              <span v-if="u.disabled" class="inline-block px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800">
                <i class="fa-solid fa-ban mr-1"></i>désactivé
              </span>
              <span v-else>{{ u.email }}</span>
            </td>
            <td class="p-2">
              <span
                class="inline-block px-2 py-0.5 rounded-full text-xs font-medium"
                :class="statusClass(u.status)"
              >
                {{ u.status_as_string }}
              </span>
            </td>
            <td class="p-2">
              {{ u.discord ?? '-' }}
              <i v-if="u.discord_linked" class="fa-solid fa-link text-green-600 ml-1" title="Discord lié"></i>
            </td>
            <td class="p-2">{{ u.sim_dcs ? 'oui' : 'non' }}</td>
            <td class="p-2">{{ u.sim_bms ? 'oui' : 'non' }}</td>
            <td class="p-2">{{ formatDate(u.created_at) }}</td>
            <td class="p-2 whitespace-nowrap">
              <router-link
                :to="{ name: 'admin-activities', query: { search: u.nickname } }"
                class="text-veaf-600 hover:text-veaf-800 text-sm"
                title="Voir les activités"
              >
                <i class="fa-solid fa-list-check"></i>
              </router-link>
              <button
                class="text-veaf-600 hover:text-veaf-800 text-sm ml-2"
                title="Modifier"
                @click="openEditUser(u)"
              >
                <i class="fa-solid fa-edit"></i>
              </button>
              <button
                v-if="!u.disabled"
                class="text-veaf-600 hover:text-veaf-800 text-sm ml-2"
                title="Regrouper : garder ce compte et fermer un doublon"
                @click="openMerge(u)"
              >
                <i class="fa-solid fa-code-merge"></i>
              </button>
              <button
                v-if="!u.disabled"
                class="text-red-600 hover:text-red-800 text-sm ml-2"
                title="Désactiver"
                @click="handleDisableUser(u)"
              >
                <i class="fa-solid fa-ban"></i>
              </button>
              <span
                v-else
                class="text-gray-300 text-sm ml-2"
                title="Déjà désactivé"
              >
                <i class="fa-solid fa-ban"></i>
              </span>
            </td>
          </tr>
        </tbody>
      </table>

      <!-- Pagination -->
      <div class="flex items-center justify-between p-3 border-t">
        <div class="flex items-center gap-3">
          <span class="text-sm text-gray-600">
            {{ total }} utilisateur{{ total > 1 ? 's' : '' }}
          </span>
          <select
            aria-label="Nombre de lignes par page"
            :value="pageSize"
            class="input text-sm py-1 w-auto"
            @change="pageSize = Number(($event.target as HTMLSelectElement).value)"
          >
            <option v-for="size in pageSizeOptions" :key="size" :value="size">
              {{ size }} / page
            </option>
          </select>
        </div>
        <div v-if="totalPages > 1" class="flex items-center space-x-2">
          <button
            class="btn-secondary text-sm"
            :disabled="currentPage <= 1"
            @click="goToPage(currentPage - 1)"
          >
            <i class="fa-solid fa-chevron-left mr-1"></i>Précédent
          </button>
          <span class="text-sm text-gray-600">
            Page {{ currentPage }} sur {{ totalPages }}
          </span>
          <button
            class="btn-secondary text-sm"
            :disabled="currentPage >= totalPages"
            @click="goToPage(currentPage + 1)"
          >
            Suivant<i class="fa-solid fa-chevron-right ml-1"></i>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

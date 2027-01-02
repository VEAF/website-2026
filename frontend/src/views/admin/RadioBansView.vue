<script setup lang="ts">
import { ref } from 'vue'
import { getRadioBans, liftRadioBan } from '@/api/radio'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import ListPagination from '@/components/ui/ListPagination.vue'
import SortableTh from '@/components/ui/SortableTh.vue'
import { useConfirm } from '@/composables/useConfirm'
import { usePaginatedList } from '@/composables/usePaginatedList'
import { useToast } from '@/composables/useToast'
import type { RadioBan } from '@/types/radio'

const toast = useToast()
const { confirm } = useConfirm()

// Active bans by default; past ones (expired or lifted) on demand
const show = ref<'active' | 'past'>('active')

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('fr-FR')
}

function pastLabel(b: RadioBan): string {
  if (b.lifted_at) return `Levé le ${formatDate(b.lifted_at)}${b.lifted_by_nickname ? ` par ${b.lifted_by_nickname}` : ''}`
  return 'Expiré'
}

const {
  items: bans, total, loading, searchInput, onSearchInput, sort,
  currentPage, totalPages, goToPage, load,
} = usePaginatedList({
  fetch: (page) => getRadioBans({ ...page, active: show.value === 'active' }),
  filters: [show],
  sort: '-created_at',
})

async function lift(b: RadioBan) {
  const ok = await confirm(`Lever le ban radio de ${b.user_nickname} ?`, {
    button: { label: 'Lever', icon: 'fa-solid fa-unlock' },
  })
  if (!ok) return
  try {
    await liftRadioBan(b.id)
    toast.success(`${b.user_nickname} peut de nouveau utiliser la radio (s'il a le rôle Radio)`)
    await load()
  } catch (e) {
    toast.error(e)
  }
}
</script>

<template>
  <div>
    <AppBreadcrumb own-title />
    <div class="card mb-6">
      <h1 class="text-2xl font-bold mb-2">Bannis radio</h1>
      <p class="text-gray-600 text-sm">
        Une personne bannie ne peut plus envoyer de message radio, même si elle a le rôle Radio (donné à la main ou par
        Discord). Elle voit seulement qu'elle n'a pas accès à la radio, sans le motif. On bannit depuis le journal
        <RouterLink :to="{ name: 'admin-radio-messages' }" class="text-veaf-600 hover:underline">Messages radio</RouterLink>.
        Un administrateur ne peut pas être banni.
      </p>
    </div>

    <div class="flex flex-wrap gap-2 mb-4">
      <button
        type="button"
        :class="show === 'active' ? 'btn-primary' : 'btn-secondary'"
        data-test="show-active"
        @click="show = 'active'"
      >
        En cours
      </button>
      <button
        type="button"
        :class="show === 'past' ? 'btn-primary' : 'btn-secondary'"
        data-test="show-past"
        @click="show = 'past'"
      >
        Passés
      </button>
      <div class="relative flex-1 min-w-[200px]">
        <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-gray-400"></i>
        <input
          :value="searchInput"
          type="text"
          placeholder="Rechercher par personne ou motif..."
          class="input pl-9 w-full"
          data-test="search"
          @input="onSearchInput"
        />
      </div>
    </div>

    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <SortableTh v-model="sort" column="user" class="p-2">Personne</SortableTh>
            <th class="p-2">Motif</th>
            <SortableTh v-model="sort" column="created_at" desc-first class="p-2">Banni le</SortableTh>
            <SortableTh v-model="sort" column="created_by" class="p-2">Par</SortableTh>
            <SortableTh v-model="sort" column="ends_at" class="p-2">Jusqu'au</SortableTh>
            <th class="p-2"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!bans.length && !loading">
            <td colspan="6" class="p-4 text-center text-gray-500">
              {{ show === 'active' ? 'Aucun ban en cours' : 'Aucun ban passé' }}
            </td>
          </tr>
          <tr v-for="b in bans" :key="b.id" class="border-b hover:bg-gray-50 align-top" data-test="ban-row">
            <td class="p-2">{{ b.user_nickname }}</td>
            <td class="p-2 max-w-md wrap-break-word">{{ b.reason }}</td>
            <td class="p-2 whitespace-nowrap">{{ formatDate(b.created_at) }}</td>
            <td class="p-2">{{ b.created_by_nickname }}</td>
            <td class="p-2 whitespace-nowrap">{{ b.ends_at ? formatDate(b.ends_at) : 'Définitif' }}</td>
            <td class="p-2 text-right whitespace-nowrap">
              <button v-if="b.active" type="button" class="btn-secondary text-sm" data-test="lift" @click="lift(b)">
                <i class="fa-solid fa-unlock mr-1"></i>Lever
              </button>
              <span v-else class="text-xs text-gray-500">{{ pastLabel(b) }}</span>
            </td>
          </tr>
        </tbody>
      </table>

      <ListPagination
        :page="currentPage"
        :pages="totalPages"
        class="p-3 border-t"
        @go="goToPage"
      >
        {{ total }} ban(s) au total
      </ListPagination>
    </div>
  </div>
</template>

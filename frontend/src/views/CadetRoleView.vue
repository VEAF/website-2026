<script setup lang="ts">
import { onMounted, ref } from 'vue'
import axios from 'axios'
import { getCadetsReady, searchDiscordMembers, setCadetRole, type DiscordMember } from '@/api/cadets'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'

// The Discord role « Cadet VEAF », and no other: the backend picks the role and checks the right again.

const { confirm } = useConfirm()
const toast = useToast()

const ready = ref<boolean | null>(null)
const pageError = ref<string | null>(null)
const query = ref('')
const searched = ref('')
const found = ref<DiscordMember[] | null>(null)
const searching = ref(false)
const changing = ref<string | null>(null) // the discord_id of the change that runs

function failure(e: unknown, fallback: string): string {
  const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
  return detail?.message ?? fallback
}

onMounted(async () => {
  try {
    ready.value = await getCadetsReady()
  } catch (e) {
    pageError.value = failure(e, 'Impossible de charger la page.')
  }
})

async function search() {
  const q = query.value.trim()
  if (q.length < 2) return
  searching.value = true
  try {
    found.value = await searchDiscordMembers(q)
    searched.value = q
  } catch (e) {
    toast.error(failure(e, "La recherche n'a pas abouti."))
  } finally {
    searching.value = false
  }
}

async function change(member: DiscordMember) {
  const given = !member.is_cadet
  const question = given
    ? `Donner le rôle cadet à ${member.name} (${member.username}) ?`
    : `Retirer le rôle cadet à ${member.name} (${member.username}) ?`
  const button = given
    ? { label: 'Donner le rôle', icon: 'fa-solid fa-user-graduate' }
    : { label: 'Retirer le rôle', icon: 'fa-solid fa-user-minus' }
  if (!(await confirm(question, { button }))) return
  changing.value = member.discord_id
  try {
    const now = await setCadetRole(member.discord_id, given)
    found.value = found.value?.map((m) => (m.discord_id === now.discord_id ? now : m)) ?? null
    toast.success(given ? `${now.name} est maintenant cadet` : `${now.name} n'est plus cadet`)
  } catch (e) {
    toast.error(failure(e, "Le rôle n'a pas pu être changé."))
  } finally {
    changing.value = null
  }
}
</script>

<template>
  <div>
    <AppBreadcrumb :show-title="false" />

    <div v-if="pageError" class="card py-8 text-center text-red-600" data-test="page-error">
      <i class="fa-solid fa-triangle-exclamation mr-2"></i>{{ pageError }}
    </div>
    <div v-else-if="ready === null" class="text-center py-8 text-gray-500">Chargement...</div>

    <div v-else class="card">
      <h1 class="text-xl font-bold mb-1">Rôle cadet</h1>
      <p class="text-sm text-gray-600 mb-4">
        Donne ou retire le rôle des cadets sur le Discord VEAF. Le statut du compte du site suit tout de suite, si la
        personne a lié son compte Discord.
      </p>

      <p v-if="!ready" class="text-warning-700" data-test="not-ready">
        <i class="fa-solid fa-triangle-exclamation mr-1"></i>Un administrateur doit d'abord choisir le rôle des cadets
        dans Administration &gt; Rôles Discord, bloc « Statut du site ».
      </p>

      <template v-else>
        <form class="flex items-end gap-2 mb-4" @submit.prevent="search">
          <div class="flex-1">
            <label class="label" for="cadet-search">Début du nom sur Discord</label>
            <input id="cadet-search" v-model="query" class="input" minlength="2" maxlength="32" required autocomplete="off" />
          </div>
          <button type="submit" class="btn-primary" :disabled="searching">
            <i class="fa-solid fa-magnifying-glass mr-1"></i>Chercher
          </button>
        </form>

        <p v-if="found && !found.length" class="text-gray-500" data-test="nobody">
          Personne sur le Discord VEAF n'a un nom qui commence par « {{ searched }} ».
        </p>

        <ul v-if="found?.length" class="divide-y">
          <li
            v-for="m in found"
            :key="m.discord_id"
            class="flex flex-wrap items-center justify-between gap-2 py-3"
            data-test="person"
          >
            <div class="min-w-0">
              <p class="font-medium break-words">
                {{ m.name }}
                <span v-if="m.is_member" class="ml-1 text-sm text-gray-600">(membre)</span>
                <span v-else-if="m.is_cadet" class="ml-1 text-sm text-gray-600">(cadet)</span>
              </p>
              <p class="text-sm text-gray-500 break-words">
                {{ m.username }} ·
                <RouterLink
                  v-if="m.site_nickname"
                  :to="{ name: 'user-profile', params: { nickname: m.site_nickname } }"
                  class="text-veaf-600 hover:underline"
                  >{{ m.site_nickname }} sur le site</RouterLink
                >
                <span v-else>pas de compte du site lié</span>
              </p>
            </div>
            <button
              v-if="m.is_cadet || !m.is_member"
              type="button"
              class="text-sm"
              :class="m.is_cadet ? 'btn-secondary' : 'btn-primary'"
              :disabled="changing !== null"
              @click="change(m)"
            >
              <i class="mr-1" :class="m.is_cadet ? 'fa-solid fa-user-minus' : 'fa-solid fa-user-graduate'"></i
              >{{ m.is_cadet ? 'Retirer le rôle cadet' : 'Donner le rôle cadet' }}
            </button>
          </li>
        </ul>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
// The two Discord roles the site status follows: preview who would change, then turn it on. The pair is saved whole:
// one role alone would demote the holders of the other.
import { computed, onMounted, ref } from 'vue'
import axios from 'axios'
import {
  clearDiscordStatusRoles,
  getDiscordStatusRoles,
  previewDiscordStatusRoles,
  setDiscordStatusRoles,
} from '@/api/campaign'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import type { DiscordGuildRole, DiscordStatusPreview, DiscordStatusRoles } from '@/types/campaign'

const props = defineProps<{
  // null while loading or when Discord did not answer: the roles can then not be chosen
  guildRoles: DiscordGuildRole[] | null
}>()

const { confirm } = useConfirm()
const toast = useToast()

const active = ref<DiscordStatusRoles | null>(null)
const loaded = ref(false)
const form = ref<DiscordStatusRoles>({ cadet_role_id: '', member_role_id: '' })
const preview = ref<DiscordStatusPreview | null>(null)
const busy = ref(false)
// Accounts still to read, while the preview goes on by itself; null before the first answer
const remaining = ref<number | null>(null)

const choices = computed(() => (props.guildRoles ?? []).filter((r) => !r.managed))
const ready = computed(
  () =>
    props.guildRoles !== null &&
    form.value.cadet_role_id !== '' &&
    form.value.member_role_id !== '' &&
    form.value.cadet_role_id !== form.value.member_role_id,
)

function roleName(id: string): string {
  return props.guildRoles?.find((r) => r.id === id)?.name ?? id
}

function errorText(e: unknown, fallback: string): string {
  if (!axios.isAxiosError(e)) return fallback
  if (e.response?.status === 503) return 'Discord ne répond pas : réessayez plus tard'
  const detail = e.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

async function load() {
  try {
    active.value = await getDiscordStatusRoles()
    if (active.value) form.value = { ...active.value }
    loaded.value = true
  } catch {
    toast.error('Impossible de charger les rôles Discord du statut')
  }
}

async function runPreview() {
  busy.value = true
  preview.value = null
  remaining.value = null
  const pair = { ...form.value }
  try {
    // Discord limits the site's requests: each call goes on from the last one, so ask until every account is read,
    // and stop when a call reads none
    let result = await previewDiscordStatusRoles(pair)
    while (result.unread > 0) {
      remaining.value = result.unread
      const next = await previewDiscordStatusRoles(pair)
      const stuck = next.unread >= result.unread
      result = next
      if (stuck) break
    }
    preview.value = result
  } catch (e) {
    toast.error(errorText(e, 'Impossible de calculer les changements'))
  } finally {
    busy.value = false
  }
}

async function activate() {
  const count = preview.value?.changes.length ?? 0
  if (!(await confirm(`Le statut du site va suivre ces deux rôles Discord. Comptes qui changent : ${count}. Continuer ?`, {
    button: { label: 'Suivre Discord', icon: 'fa-brands fa-discord', tone: 'primary' },
  })))
    return
  busy.value = true
  try {
    active.value = await setDiscordStatusRoles(form.value)
    preview.value = null
    toast.success("Le statut suit Discord : les comptes changent dans l'heure")
  } catch (e) {
    toast.error(errorText(e, "Impossible d'enregistrer les rôles"))
  } finally {
    busy.value = false
  }
}

async function deactivate() {
  if (!(await confirm('Revenir au statut donné à la main ? Chaque compte garde son statut actuel.', {
    button: { label: 'Ne plus suivre', icon: 'fa-solid fa-stop' },
  }))) return
  busy.value = true
  try {
    await clearDiscordStatusRoles()
    active.value = null
    toast.success('Le statut se donne de nouveau à la main')
  } catch {
    toast.error("Impossible d'arrêter le suivi")
  } finally {
    busy.value = false
  }
}

onMounted(load)
</script>

<template>
  <section class="card mb-6">
    <h2 class="text-lg font-semibold mb-2">Statut du site : invité, cadet, membre</h2>
    <p class="text-gray-600 mb-3 text-sm">
      Le statut suit deux rôles Discord, à la connexion puis toutes les heures. Sans aucun des deux rôles, un cadet ou un
      membre redevient invité. Les fonctions du bureau se donnent à la main, et un compte sans Discord lié garde son
      statut. Si Discord ne répond pas, rien ne change.
    </p>

    <p v-if="active" class="mb-3 text-sm text-success-700" data-test="status-active">
      <i class="fa-solid fa-check mr-1"></i>
      Actif : cadet = {{ roleName(active.cadet_role_id) }}, membre = {{ roleName(active.member_role_id) }}.
    </p>
    <p v-else-if="loaded" class="mb-3 text-sm text-gray-600" data-test="status-inactive">
      Inactif : le statut se donne à la main.
    </p>

    <form class="grid gap-3 md:grid-cols-4 items-end" @submit.prevent="runPreview">
      <div>
        <label class="block text-sm font-medium mb-1" for="status-cadet">Rôle Discord des cadets</label>
        <select
          id="status-cadet"
          v-model="form.cadet_role_id"
          class="input"
          :disabled="!guildRoles || busy"
          data-test="status-cadet"
          @change="preview = null"
        >
          <option value="" disabled>Choisir un rôle…</option>
          <option v-for="r in choices" :key="r.id" :value="r.id">{{ r.name }}</option>
        </select>
      </div>
      <div>
        <label class="block text-sm font-medium mb-1" for="status-member">Rôle Discord des membres</label>
        <select
          id="status-member"
          v-model="form.member_role_id"
          class="input"
          :disabled="!guildRoles || busy"
          data-test="status-member"
          @change="preview = null"
        >
          <option value="" disabled>Choisir un rôle…</option>
          <option v-for="r in choices" :key="r.id" :value="r.id">{{ r.name }}</option>
        </select>
      </div>
      <button type="submit" class="btn-primary" :disabled="!ready || busy" data-test="status-preview">
        <i class="fa-solid fa-eye mr-1"></i>Voir ce qui change
      </button>
      <button v-if="active" type="button" class="btn-secondary" :disabled="busy" data-test="status-clear" @click="deactivate">
        <i class="fa-solid fa-stop mr-1"></i>Ne plus suivre Discord
      </button>
    </form>

    <p v-if="busy && remaining !== null" class="mt-3 text-sm text-gray-600" data-test="status-remaining">
      <i class="fa-solid fa-spinner fa-spin mr-1"></i>Lecture des rôles Discord : encore {{ remaining }} compte(s).
    </p>

    <div v-if="preview" class="mt-4 text-sm" data-test="status-result">
      <p class="font-medium mb-1">Comptes qui changent de statut : {{ preview.changes.length }}</p>
      <ul v-if="preview.changes.length" class="mb-3 max-h-80 list-disc overflow-y-auto pl-5">
        <li v-for="c in preview.changes" :key="c.user_id">{{ c.nickname }} : {{ c.from_status }} → {{ c.to_status }}</li>
      </ul>
      <template v-if="preview.unlinked.length">
        <p class="font-medium mb-1">Sans Discord lié, statut gardé : {{ preview.unlinked.length }}</p>
        <ul class="mb-3 max-h-80 list-disc overflow-y-auto pl-5">
          <li v-for="u in preview.unlinked" :key="u.user_id">{{ u.nickname }} : {{ u.status }}</li>
        </ul>
      </template>
      <p v-if="preview.unread" class="mb-3 text-warning-800" data-test="status-unread">
        <i class="fa-solid fa-triangle-exclamation mr-1"></i>
        Discord n'a pas répondu pour {{ preview.unread }} compte(s) : la liste est incomplète. Relancez-la pour pouvoir activer le suivi.
      </p>
      <button type="button" class="btn-primary" :disabled="busy || preview.unread > 0" data-test="status-activate" @click="activate">
        <i class="fa-brands fa-discord mr-1"></i>Suivre ces deux rôles
      </button>
    </div>
  </section>
</template>

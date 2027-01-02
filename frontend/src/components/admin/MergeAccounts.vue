<script setup lang="ts">
// Merge two accounts of the same person: pick the duplicate, read what changes, then confirm.
import { computed, ref } from 'vue'
import { getAdminUsers, mergeUsers, previewMergeUsers } from '@/api/users'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import type { AdminUser, UserMergeResult } from '@/types/user'

const props = defineProps<{ keep: AdminUser; roles: { value: string; label: string }[] }>()
const emit = defineEmits<{ done: []; close: [] }>()

const toast = useToast()
const { confirm } = useConfirm()

const searchInput = ref('')
const found = ref<AdminUser[] | null>(null)
const plan = ref<UserMergeResult | null>(null)
const busy = ref(false)

const TABLES: Record<string, string> = {
  user_module: 'appareils et cartes',
  calendar_event: 'événements créés',
  slot: 'places dans des vols',
  event_choice: "choix d'appareil",
  event_vote: 'réponses aux événements',
  notification: 'événements lus',
  recruitment_event: 'activités de recrutement',
  file: 'fichiers',
  mission_upload: 'missions déposées',
  radio_message: 'messages radio',
  radio_ban: 'bannissements radio',
  sitac_recording: 'enregistrements SITAC',
  sitac_recording_log: 'journal des enregistrements SITAC',
  campaign_contact_note: 'notes de la SITAC',
}

const lines = (rows: Record<string, number>) =>
  Object.entries(rows).map(([table, count]) => `${TABLES[table] ?? table} : ${count}`).join(', ')
const roleNames = (roles: string[]) =>
  roles.map((role) => props.roles.find((r) => r.value === role)?.label ?? role).join(' ; ')

/** What tells two accounts of the same name apart. */
function describe(u: AdminUser): string {
  const since = u.created_at ? `, inscrit le ${new Date(u.created_at).toLocaleDateString('fr-FR')}` : ''
  const discord = u.discord_linked ? `Discord lié (${u.discord ?? '?'})` : 'aucun Discord lié'
  return `n° ${u.id}${since}, ${u.status_as_string}, ${u.email}, ${discord}`
}

const moved = computed(() => lines(plan.value?.moved ?? {}))
const left = computed(() => lines(plan.value?.left ?? {}))

async function run(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  try {
    await task()
  } catch (e) {
    toast.error(e)
  } finally {
    busy.value = false
  }
}

const search = () =>
  run(async () => {
    const result = await getAdminUsers({ search: searchInput.value.trim(), limit: 20 })
    found.value = result.items.filter((u) => u.id !== props.keep.id && !u.disabled)
  })

const preview = (other: AdminUser) =>
  run(async () => {
    plan.value = await previewMergeUsers(props.keep.id, other.id)
  })

async function merge() {
  const close = plan.value?.close
  if (!close) return
  const ok = await confirm(
    `Garder « ${props.keep.nickname} » (n° ${props.keep.id}) et fermer « ${close.nickname} » (n° ${close.id}) ? `
      + 'Le site ne sait pas annuler un regroupement.',
    { button: { label: 'Regrouper', icon: 'fa-solid fa-code-merge', tone: 'primary' } },
  )
  if (!ok) return
  await run(async () => {
    await mergeUsers(props.keep.id, close.id)
    toast.success(`« ${close.nickname} » est regroupé avec « ${props.keep.nickname} »`)
    emit('done')
  })
}
</script>

<template>
  <div class="card mb-6" data-test="merge">
    <h3 class="text-lg font-semibold mb-2">Regrouper un doublon avec « {{ keep.nickname }} »</h3>
    <p class="text-sm mb-2"><strong>{{ keep.nickname }}</strong> : {{ describe(keep) }}</p>
    <p class="text-sm text-gray-600 mb-4">
      Ce compte est gardé : choisissez celui qui a l'historique. L'autre lui donne son Discord et son contenu, puis il est
      désactivé, pas supprimé.
    </p>

    <template v-if="!plan">
      <form class="flex gap-3 mb-3" @submit.prevent="search">
        <input
          v-model="searchInput"
          type="text"
          class="input flex-1"
          placeholder="Pseudo ou e-mail du compte à fermer"
          aria-label="Compte à fermer"
          required
        />
        <button type="submit" class="btn-primary" :disabled="busy">
          <i class="fa-solid fa-magnifying-glass mr-1"></i>Chercher
        </button>
      </form>
      <p v-if="found && !found.length" class="text-sm text-gray-600">Aucun autre compte actif trouvé.</p>
      <ul v-else-if="found" class="divide-y text-sm">
        <li v-for="u in found" :key="u.id" class="flex items-center justify-between gap-3 py-2">
          <span>
            <strong>{{ u.nickname }}</strong> : {{ describe(u) }}
          </span>
          <button type="button" class="btn-secondary text-sm" data-test="merge-pick" :disabled="busy" @click="preview(u)">
            Voir ce qui change
          </button>
        </li>
      </ul>
    </template>

    <div v-else class="text-sm space-y-4" data-test="merge-plan">
      <div>
        <h4 class="font-semibold mb-1">
          <i class="fa-solid fa-circle-check text-green-600 mr-1"></i>Gardé : {{ plan.keep.nickname }}
          ({{ describe(plan.keep) }})
        </h4>
        <ul class="list-disc pl-6 space-y-1">
          <li>Statut : {{ plan.keep.status_as_string }} → {{ plan.status_after }}. L'e-mail et le mot de passe restent.</li>
          <li v-if="plan.discord_moves">Reçoit le Discord {{ plan.close.discord }}.</li>
          <li v-if="plan.player_moves">Reçoit le joueur DCS lié, avec ses statistiques.</li>
          <li v-if="plan.roles_added.length">Reçoit les rôles donnés à la main : {{ roleNames(plan.roles_added) }}.</li>
          <li v-if="plan.roles_gained.length">Reçoit de Discord : {{ roleNames(plan.roles_gained) }}.</li>
          <li v-if="plan.roles_lost.length" class="text-red-700">
            Perd, car ses rôles Discord ne les donnent pas : {{ roleNames(plan.roles_lost) }}.
          </li>
          <li v-if="plan.discord_unread" class="text-red-700">
            Discord n'a pas répondu : le statut et les rôles reliés à Discord peuvent encore changer. Revenez à la liste
            et redemandez dans une minute pour les voir.
          </li>
          <li v-else-if="!plan.roles_added.length && !plan.roles_gained.length && !plan.roles_lost.length">
            Ses rôles du site ne changent pas.
          </li>
          <li v-if="moved">Reçoit : {{ moved }}.</li>
          <li v-if="plan.modules_raised">
            Appareils ou cartes en commun où le meilleur niveau est gardé : {{ plan.modules_raised }}.
          </li>
        </ul>
      </div>
      <div>
        <h4 class="font-semibold mb-1">
          <i class="fa-solid fa-ban text-red-600 mr-1"></i>Désactivé : {{ plan.close.nickname }}
          ({{ describe(plan.close) }})
        </h4>
        <ul class="list-disc pl-6 space-y-1">
          <li>Perd ses rôles, son Discord, son e-mail et son mot de passe. Ses sessions ouvertes se ferment.</li>
          <li v-if="left">Y restent, car le compte gardé a déjà les siens : {{ left }}.</li>
        </ul>
      </div>
      <p class="bg-yellow-50 border border-yellow-200 rounded-lg p-3">
        <i class="fa-solid fa-triangle-exclamation mr-1"></i>Le site ne sait pas annuler un regroupement : il faut une
        sauvegarde récente de la base avant.
      </p>
    </div>

    <div class="flex justify-end gap-3 mt-4">
      <button type="button" class="btn-secondary" :disabled="busy" @click="emit('close')">
        <i class="fa-solid fa-xmark mr-1"></i>Annuler
      </button>
      <template v-if="plan">
        <button type="button" class="btn-secondary" :disabled="busy" @click="plan = null">
          <i class="fa-solid fa-arrow-left mr-1"></i>Autre compte
        </button>
        <button type="button" class="btn-primary" data-test="merge-confirm" :disabled="busy" @click="merge">
          <i class="fa-solid fa-code-merge mr-1"></i>Regrouper
        </button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import axios from 'axios'
import {
  createDiscordRoleMapping,
  deleteDiscordRoleMapping,
  getDiscordRoleMappings,
} from '@/api/campaign'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import type { DiscordRoleMapping } from '@/types/campaign'

const { confirm } = useConfirm()
const toast = useToast()

// Only roles a Discord role may grant: the backend refuses any other (never ROLE_ADMIN)
const roleOptions = [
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
]

const mappings = ref<DiscordRoleMapping[]>([])
// « Invité »: a virtual Discord role every user holds, Discord role or not (backend `GUEST_ROLE_ID`). A fixed entry:
// its website roles come and go, the entry stays
const GUEST = 'guest'
const guestMappings = computed(() => mappings.value.filter((m) => m.discord_role_id === GUEST))
const discordMappings = computed(() => mappings.value.filter((m) => m.discord_role_id !== GUEST))
const toGuest = ref(false)
const loading = ref(false)
const form = ref({ discord_role_id: '', label: '', role: 'ROLE_CAMPAIGN_CONTROLLER' })

async function load() {
  loading.value = true
  try {
    mappings.value = await getDiscordRoleMappings()
  } catch {
    toast.error('Impossible de charger les correspondances')
  } finally {
    loading.value = false
  }
}

async function add() {
  try {
    await createDiscordRoleMapping(
      toGuest.value
        ? { discord_role_id: GUEST, label: 'Invité', role: form.value.role }
        : { ...form.value, discord_role_id: form.value.discord_role_id.trim() },
    )
    // the id stays: a second website role for the same Discord role is one click away
    form.value.label = ''
    await load()
    toast.success('Correspondance ajoutée')
  } catch (e) {
    toast.error(axios.isAxiosError(e) && e.response?.status === 409 ? 'Ce rôle Discord donne déjà ce rôle' : "Impossible d'ajouter la correspondance")
  }
}

async function remove(mapping: DiscordRoleMapping) {
  if (!(await confirm(`Supprimer la correspondance « ${mapping.label || mapping.discord_role_id} » ?`))) return
  try {
    await deleteDiscordRoleMapping(mapping.id)
    await load()
  } catch {
    toast.error('Impossible de supprimer la correspondance')
  }
}

onMounted(load)
</script>

<template>
  <div>
    <AppBreadcrumb />
    <h1 class="text-2xl font-bold mb-2">Rôles Discord</h1>
    <p class="text-gray-600 mb-4 text-sm">
      Un membre qui porte un de ces rôles sur le Discord VEAF reçoit le rôle du site correspondant, à sa connexion puis
      toutes les heures. Un rôle du site listé ici est géré par Discord : il est retiré à celui qui perd le rôle Discord,
      même s'il a été donné à la main. Il faut que le membre ait lié son compte Discord.
      « Invité » est un rôle Discord virtuel que tout le monde porte, même sans rôle Discord : ses rôles du site sont
      donnés à tous, en plus de ceux des vrais rôles Discord. Un utilisateur sans compte Discord lié les reçoit aussi, et
      les perd quand on les retire ici ; un rôle qui lui a été donné à la main lui reste.
    </p>

    <form class="card mb-6 grid gap-3 md:grid-cols-4 items-end" @submit.prevent="add">
      <div>
        <label class="block text-sm font-medium mb-1">Identifiant du rôle Discord</label>
        <input
          v-model="form.discord_role_id"
          class="input"
          :required="!toGuest"
          :disabled="toGuest"
          pattern="\d{15,25}"
          placeholder="123456789012345678"
        />
        <label class="mt-1 inline-flex items-center gap-1 text-sm">
          <input v-model="toGuest" type="checkbox" data-test="guest-toggle" />
          Invité (tout utilisateur)
        </label>
      </div>
      <div>
        <label class="block text-sm font-medium mb-1">Nom (pour s'y retrouver)</label>
        <input v-model="form.label" class="input" maxlength="100" placeholder="Pilote" />
      </div>
      <div>
        <label class="block text-sm font-medium mb-1">Rôle du site</label>
        <select v-model="form.role" class="input">
          <option v-for="r in roleOptions" :key="r.value" :value="r.value">{{ r.label }}</option>
        </select>
      </div>
      <button type="submit" class="btn-primary"><i class="fa-solid fa-plus mr-1"></i>Ajouter</button>
    </form>

    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <th class="py-2 px-3">Rôle Discord</th>
            <th class="py-2 px-3">Nom</th>
            <th class="py-2 px-3">Rôle du site</th>
            <th class="py-2 px-3"></th>
          </tr>
        </thead>
        <tbody>
          <tr class="border-b bg-gray-50" data-test="guest-row">
            <td class="py-2 px-3 font-semibold">Invité</td>
            <td class="py-2 px-3 text-gray-600">Tout utilisateur, même sans rôle Discord</td>
            <td class="py-2 px-3">
              <span v-if="guestMappings.length === 0" class="italic text-gray-500">aucun</span>
              <span v-for="m in guestMappings" :key="m.id" class="mr-2 inline-flex items-center gap-1">
                {{ m.role }}
                <button
                  class="text-red-600 hover:text-red-800"
                  :title="`Retirer ${m.role} à Invité`"
                  :data-test="`guest-remove-${m.id}`"
                  @click="remove(m)"
                >
                  <i class="fa-solid fa-xmark"></i>
                </button>
              </span>
            </td>
            <td class="py-2 px-3"></td>
          </tr>
          <tr v-if="!loading && discordMappings.length === 0">
            <td colspan="4" class="py-4 px-3 text-center text-gray-500 italic">Aucune correspondance</td>
          </tr>
          <tr v-for="m in discordMappings" :key="m.id" class="border-b" data-test="mapping-row">
            <td class="py-2 px-3 font-mono">{{ m.discord_role_id }}</td>
            <td class="py-2 px-3">{{ m.label }}</td>
            <td class="py-2 px-3">{{ m.role }}</td>
            <td class="py-2 px-3 text-right">
              <button class="text-red-600 hover:text-red-800" title="Supprimer" @click="remove(m)">
                <i class="fa-solid fa-trash"></i>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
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
  { value: 'ROLE_CAMPAIGN_MAP', label: 'Carte de campagne : visiteur' },
  { value: 'ROLE_CAMPAIGN_ADVANCED', label: 'Carte de campagne : pilote avancé' },
  { value: 'ROLE_CAMPAIGN_GAMEMASTER', label: 'Carte de campagne : maître de jeu' },
  { value: 'ROLE_RADIO', label: 'Radio : envoyer des messages sur SRS' },
  { value: 'ROLE_RADIO_LISTEN', label: 'Radio : écouter la radio en direct, sans émettre' },
]

const mappings = ref<DiscordRoleMapping[]>([])
const loading = ref(false)
const form = ref({ discord_role_id: '', label: '', role: 'ROLE_CAMPAIGN_MAP' })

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
    await createDiscordRoleMapping({ ...form.value, discord_role_id: form.value.discord_role_id.trim() })
    // the id stays: a second website role for the same Discord role is one click away
    form.value.label = ''
    await load()
    toast.success('Correspondance ajoutée')
  } catch (e: any) {
    toast.error(e?.response?.status === 409 ? 'Ce rôle Discord donne déjà ce rôle' : "Impossible d'ajouter la correspondance")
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
    </p>

    <form class="card mb-6 grid gap-3 md:grid-cols-4 items-end" @submit.prevent="add">
      <div>
        <label class="block text-sm font-medium mb-1">Identifiant du rôle Discord</label>
        <input v-model="form.discord_role_id" class="input" required pattern="\d{15,25}" placeholder="123456789012345678" />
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
          <tr v-if="!loading && mappings.length === 0">
            <td colspan="4" class="py-4 px-3 text-center text-gray-500 italic">Aucune correspondance</td>
          </tr>
          <tr v-for="m in mappings" :key="m.id" class="border-b">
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

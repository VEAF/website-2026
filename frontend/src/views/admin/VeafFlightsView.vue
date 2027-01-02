<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  createVeafFlight,
  deleteVeafFlight,
  getAdminVeafFlights,
  reorderVeafFlights,
  updateVeafFlight,
} from '@/api/campaignControl'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import type { VeafFlight } from '@/types/campaignControl'

const toast = useToast()
const { confirm } = useConfirm()

const flights = ref<VeafFlight[]>([])
const loading = ref(false)

// The add form, and the row being edited (its id, name and types as typed)
const newName = ref('')
const newTypes = ref('')
const editing = ref<{ id: number; name: string; types: string } | null>(null)

/** « F-16C_50, FA-18C_hornet » → ['F-16C_50', 'FA-18C_hornet'] */
function parseTypes(text: string): string[] {
  return text
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t)
}

async function load() {
  loading.value = true
  try {
    flights.value = await getAdminVeafFlights()
  } catch (e) {
    toast.error(e)
  } finally {
    loading.value = false
  }
}

async function add() {
  const name = newName.value.trim()
  if (!name) return
  try {
    await createVeafFlight({ name, aircraft_types: parseTypes(newTypes.value) })
    newName.value = ''
    newTypes.value = ''
    await load()
  } catch (e) {
    toast.error(e)
  }
}

function startEdit(f: VeafFlight) {
  editing.value = { id: f.id, name: f.name, types: f.aircraft_types.join(', ') }
}

async function saveEdit() {
  const row = editing.value
  if (!row || !row.name.trim()) return
  try {
    await updateVeafFlight(row.id, { name: row.name.trim(), aircraft_types: parseTypes(row.types) })
    editing.value = null
    await load()
  } catch (e) {
    toast.error(e)
  }
}

async function remove(f: VeafFlight) {
  const ok = await confirm(`Retirer le vol ${f.name} de la liste ?`, {
    button: { label: 'Retirer', icon: 'fa-solid fa-trash' },
  })
  if (!ok) return
  try {
    await deleteVeafFlight(f.id)
    await load()
  } catch (e) {
    toast.error(e)
  }
}

async function move(index: number, delta: number) {
  const target = index + delta
  if (target < 0 || target >= flights.value.length) return
  const ids = flights.value.map((f) => f.id)
  ;[ids[index], ids[target]] = [ids[target], ids[index]]
  try {
    flights.value = await reorderVeafFlights(ids)
  } catch (e) {
    toast.error(e)
  }
}

onMounted(load)
</script>

<template>
  <div>
    <AppBreadcrumb own-title />
    <div class="card mb-6">
      <h1 class="text-2xl font-bold mb-2">Vols VEAF</h1>
      <p class="text-gray-600 text-sm">
        Les indicatifs de vol standard de la VEAF (Archer…), ceux des missions. La fiche de contact de la carte de campagne
        les propose pour l'indicatif d'un pilote, dans cet ordre ; les vols qui citent le type de l'appareil viennent en
        premier. Les types sont les noms DCS (« F-16C_50 », « FA-18C_hornet », « A-10C_2 »…), séparés par des virgules.
      </p>
    </div>

    <form class="card flex flex-wrap items-end gap-2 mb-4" data-test="add-form" @submit.prevent="add">
      <label class="flex flex-col text-sm">
        Nom
        <input v-model="newName" class="input" maxlength="64" placeholder="Archer" data-test="new-name" />
      </label>
      <label class="flex flex-col text-sm flex-1 min-w-[16rem]">
        Types d'appareil (facultatif)
        <input v-model="newTypes" class="input" placeholder="F-16C_50, FA-18C_hornet" data-test="new-types" />
      </label>
      <button type="submit" class="btn-primary" :disabled="!newName.trim()" data-test="add">
        <i class="fa-solid fa-plus mr-1"></i>Ajouter
      </button>
    </form>

    <div class="card overflow-x-auto">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b text-left">
            <th class="p-2 w-20">Ordre</th>
            <th class="p-2">Nom</th>
            <th class="p-2">Types d'appareil</th>
            <th class="p-2"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!flights.length && !loading">
            <td colspan="4" class="p-4 text-center text-gray-500">Aucun vol</td>
          </tr>
          <tr v-for="(f, i) in flights" :key="f.id" class="border-b hover:bg-gray-50" data-test="flight-row">
            <td class="p-2 whitespace-nowrap">
              <button type="button" class="px-1" title="Monter" :disabled="i === 0" data-test="up" @click="move(i, -1)">
                <i class="fa-solid fa-arrow-up"></i>
              </button>
              <button
                type="button"
                class="px-1"
                title="Descendre"
                :disabled="i === flights.length - 1"
                data-test="down"
                @click="move(i, 1)"
              >
                <i class="fa-solid fa-arrow-down"></i>
              </button>
            </td>
            <template v-if="editing?.id === f.id">
              <td class="p-2"><input v-model="editing.name" aria-label="Nom" class="input" maxlength="64" data-test="edit-name" /></td>
              <td class="p-2"><input v-model="editing.types" aria-label="Types d'appareil" class="input w-full" data-test="edit-types" /></td>
              <td class="p-2 text-right whitespace-nowrap">
                <button type="button" class="btn-primary text-sm mr-1" data-test="save" @click="saveEdit">
                  Enregistrer
                </button>
                <button type="button" class="btn-secondary text-sm" @click="editing = null">Annuler</button>
              </td>
            </template>
            <template v-else>
              <td class="p-2 font-medium">{{ f.name }}</td>
              <td class="p-2 text-gray-600">{{ f.aircraft_types.join(', ') || '—' }}</td>
              <td class="p-2 text-right whitespace-nowrap">
                <button type="button" class="px-2" title="Modifier" data-test="edit" @click="startEdit(f)">
                  <i class="fa-solid fa-pen"></i>
                </button>
                <button type="button" class="px-2 text-red-600" title="Retirer" data-test="remove" @click="remove(f)">
                  <i class="fa-solid fa-trash"></i>
                </button>
              </td>
            </template>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

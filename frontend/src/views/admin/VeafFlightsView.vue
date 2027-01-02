<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  createVeafFlight,
  deleteVeafFlight,
  getAdminVeafFlights,
  reorderVeafFlights,
  updateVeafFlight,
} from '@/api/campaignControl'
import AircraftTypeSelect from '@/components/admin/AircraftTypeSelect.vue'
import AppBreadcrumb from '@/components/ui/AppBreadcrumb.vue'
import TableHead from '@/components/ui/TableHead.vue'
import { aircraftName } from '@/constants/aircraftTypes'
import { useConfirm } from '@/composables/useConfirm'
import { useTable } from '@/composables/useTable'
import { useToast } from '@/composables/useToast'
import type { VeafFlight } from '@/types/campaignControl'

const toast = useToast()
const { confirm } = useConfirm()

const flights = ref<VeafFlight[]>([])
const loading = ref(false)

const { table, shown, sort, filters } = useTable(
  () => flights.value,
  {
    order: { label: 'Ordre', kind: 'number', value: (f) => flights.value.indexOf(f) + 1, descFirst: false, class: 'w-28' },
    name: { label: 'Nom' },
    types: { label: "Types d'appareil", value: (f) => f.aircraft_types.map(aircraftName) },
    actions: { label: '', kind: 'actions' },
  },
  { sort: 'order' },
)
// « up » and « down » speak of the whole list in its order, not of what a sort or a filter shows
const movable = computed(() => sort.value === 'order' && !Object.keys(filters.value).length)
const moveTitle = (text: string) => (movable.value ? text : "Pour changer l'ordre, triez par ordre et enlevez les filtres")

// The add form, and the row being edited (its id, name and types)
const newName = ref('')
const newTypes = ref<string[]>([])
const newSearch = ref('')
const editSearch = ref('')
const editing = ref<{ id: number; name: string; types: string[] } | null>(null)

/** Says so when an aircraft was typed and not added: saving would drop it without a word. */
function notAdded(search: string): boolean {
  const text = search.trim()
  if (text) toast.warning(`« ${text} » n'est pas ajouté : choisissez une ligne de la liste, ou effacez ce texte.`)
  return !!text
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
  if (!name || notAdded(newSearch.value)) return
  try {
    await createVeafFlight({ name, aircraft_types: newTypes.value })
    newName.value = ''
    newTypes.value = []
    await load()
  } catch (e) {
    toast.error(e)
  }
}

function startEdit(f: VeafFlight) {
  editSearch.value = ''
  editing.value = { id: f.id, name: f.name, types: [...f.aircraft_types] }
}

async function saveEdit() {
  const row = editing.value
  if (!row || !row.name.trim() || notAdded(editSearch.value)) return
  try {
    await updateVeafFlight(row.id, { name: row.name.trim(), aircraft_types: row.types })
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
        premier. Un appareil absent de la liste (un mod) s'ajoute en tapant son nom DCS.
      </p>
    </div>

    <form class="card flex flex-wrap items-end gap-2 mb-4" data-test="add-form" @submit.prevent="add">
      <label class="flex flex-col text-sm">
        Nom
        <input v-model="newName" class="input" maxlength="64" placeholder="Archer" data-test="new-name" />
      </label>
      <div class="text-sm flex-1 min-w-[16rem]">
        <label for="new-types">Types d'appareil (facultatif)</label>
        <AircraftTypeSelect v-model="newTypes" v-model:search="newSearch" input-id="new-types" />
      </div>
      <button type="submit" class="btn-primary" :disabled="!newName.trim()" data-test="add">
        <i class="fa-solid fa-plus mr-1"></i>Ajouter
      </button>
    </form>

    <!-- while a row is edited, its list of aircraft must be able to leave the card -->
    <div class="card" :class="{ 'overflow-x-auto': !editing }">
      <table class="w-full text-sm">
        <TableHead :table="table" />
        <tbody>
          <tr v-if="!shown.length && !loading">
            <td colspan="4" class="p-4 text-center text-gray-500">Aucun vol</td>
          </tr>
          <tr v-for="(f, i) in shown" :key="f.id" class="border-b hover:bg-gray-50" data-test="flight-row">
            <td class="p-2 whitespace-nowrap">
              <span class="mr-1 inline-block w-5 text-right text-gray-500">{{ flights.indexOf(f) + 1 }}</span>
              <button type="button" class="px-1 disabled:opacity-40" :title="moveTitle('Monter')" aria-label="Monter" :disabled="!movable || i === 0" data-test="up" @click="move(i, -1)">
                <i class="fa-solid fa-arrow-up"></i>
              </button>
              <button
                type="button"
                class="px-1 disabled:opacity-40"
                :title="moveTitle('Descendre')"
                aria-label="Descendre"
                :disabled="!movable || i === flights.length - 1"
                data-test="down"
                @click="move(i, 1)"
              >
                <i class="fa-solid fa-arrow-down"></i>
              </button>
            </td>
            <template v-if="editing?.id === f.id">
              <td class="p-2" colspan="3">
                <div class="flex flex-wrap items-end gap-2">
                  <label class="flex flex-col">
                    Nom
                    <input v-model="editing.name" class="input" maxlength="64" data-test="edit-name" />
                  </label>
                  <div class="flex-1 min-w-[12rem]">
                    <label for="edit-types">Types d'appareil</label>
                    <AircraftTypeSelect v-model="editing.types" v-model:search="editSearch" input-id="edit-types" />
                  </div>
                  <button type="button" class="btn-primary text-sm" data-test="save" @click="saveEdit">Enregistrer</button>
                  <button type="button" class="btn-secondary text-sm" @click="editing = null">Annuler</button>
                </div>
              </td>
            </template>
            <template v-else>
              <td class="p-2 font-medium">{{ f.name }}</td>
              <td class="p-2 text-gray-600" :title="f.aircraft_types.join(', ') || undefined">
                {{ f.aircraft_types.map(aircraftName).join(', ') || '—' }}
              </td>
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

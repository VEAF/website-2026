<script setup lang="ts">
// The DCS aircraft types of something, picked by name in a list that searches; the value is the DCS types. A type
// the list does not know (a mod, an aircraft newer than the list) stays, and can be typed.
import { computed } from 'vue'
import MultiSelect, { type MultiSelectOption } from '@/components/ui/MultiSelect.vue'
import { AIRCRAFT_TYPES } from '@/constants/aircraftTypes'

defineProps<{ inputId: string }>()
const types = defineModel<string[]>({ required: true })
// a text typed and not added yet: the form refuses to save over it
const search = defineModel<string>('search', { required: true })

const KNOWN: MultiSelectOption<string>[] = AIRCRAFT_TYPES.map((a) => ({
  id: a.type,
  label: a.name,
  hint: a.type === a.name ? undefined : a.type,
  group: a.helicopter ? 'Hélicoptères' : 'Avions',
  colorClass: a.helicopter ? 'module-helicopter' : 'module-aircraft',
})).sort((a, b) => a.group.localeCompare(b.group))

const options = computed(() => [
  ...KNOWN,
  ...types.value.filter((t) => !KNOWN.some((o) => o.id === t)).map(other),
])

function other(type: string): MultiSelectOption<string> {
  return { id: type, label: type, group: 'Autres' }
}

function typed(text: string): MultiSelectOption<string> | null {
  const same = text.toLowerCase()
  const known = options.value.some((o) => o.id.toLowerCase() === same || o.label.toLowerCase() === same)
  return known ? null : { ...other(text), hint: 'pas dans la liste : ajouter ce nom DCS' }
}
</script>

<template>
  <MultiSelect
    v-model="types"
    v-model:search="search"
    :input-id="inputId"
    :options="options"
    :custom-option="typed"
    placeholder="Chercher un appareil..."
    no-results-text="Aucun appareil"
  />
</template>

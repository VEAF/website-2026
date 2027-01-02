<script setup lang="ts">
// The foot of a list made with `usePaginatedList`: the count in the slot, then the page buttons.
// With `v-model:page-size`, it also offers the number of rows, and stays when everything fits in one page.
defineProps<{
  page: number
  pages: number
}>()
const emit = defineEmits<{ go: [page: number] }>()

const pageSize = defineModel<number>('pageSize')
const pageSizeOptions = [10, 20, 50, 100]
</script>

<template>
  <div v-if="pages > 1 || pageSize !== undefined" class="flex items-center justify-between">
    <div class="flex items-center gap-3">
      <span class="text-sm text-gray-600"><slot /></span>
      <select
        v-if="pageSize !== undefined"
        v-model="pageSize"
        aria-label="Nombre de lignes par page"
        class="input text-sm py-1 w-auto"
      >
        <option v-for="size in pageSizeOptions" :key="size" :value="size">{{ size }} / page</option>
      </select>
    </div>
    <div v-if="pages > 1" class="flex items-center space-x-2">
      <button class="btn-secondary text-sm" :disabled="page <= 1" @click="emit('go', page - 1)">
        <i class="fa-solid fa-chevron-left mr-1"></i>Précédent
      </button>
      <span class="text-sm text-gray-600">Page {{ page }} sur {{ pages }}</span>
      <button class="btn-secondary text-sm" :disabled="page >= pages" @click="emit('go', page + 1)">
        Suivant<i class="fa-solid fa-chevron-right ml-1"></i>
      </button>
    </div>
  </div>
</template>

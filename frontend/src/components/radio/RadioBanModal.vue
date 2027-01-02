<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useModalFocus } from '@/composables/useModalFocus'

const props = defineProps<{
  visible: boolean
  nickname: string
  saving?: boolean
}>()

const emit = defineEmits<{
  // endsAt: ISO date-time (UTC), or null for good
  submit: [reason: string, endsAt: string | null]
  close: []
}>()

const panelRef = ref<HTMLElement | null>(null)
useModalFocus(panelRef)

const reason = ref('')
const forGood = ref(true)
// Value of <input type="datetime-local">, in the admin's local time
const endsAt = ref('')

watch(
  () => props.visible,
  (isVisible) => {
    if (isVisible) {
      reason.value = ''
      forGood.value = true
      endsAt.value = ''
    }
  },
)

const endsAtIso = computed(() => {
  if (forGood.value || !endsAt.value) return null
  const date = new Date(endsAt.value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
})

const endsInFuture = computed(() => forGood.value || (endsAtIso.value !== null && new Date(endsAtIso.value) > new Date()))
const canSubmit = computed(() => !props.saving && reason.value.trim().length > 0 && endsInFuture.value)

function onSubmit() {
  if (canSubmit.value) emit('submit', reason.value.trim(), forGood.value ? null : endsAtIso.value)
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="fixed inset-0 z-50 flex items-center justify-center" @keydown="onKeydown">
      <div class="absolute inset-0 bg-black/50" @click="emit('close')" />
      <form
        ref="panelRef"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ban-title"
        class="relative bg-white rounded-lg shadow-lg border border-gray-200 p-6 max-w-md w-full mx-4 space-y-4"
        data-test="ban-form"
        @submit.prevent="onSubmit"
      >
        <h3 id="ban-title" class="text-lg font-semibold text-gray-900">
          <i class="fa-solid fa-ban mr-1"></i>Bannir {{ nickname }} de la radio
        </h3>
        <p class="text-sm text-gray-600">
          {{ nickname }} ne pourra plus envoyer de message radio, même avec le rôle Radio donné par Discord. Le motif
          reste entre administrateurs : la personne voit seulement qu'elle n'a pas accès à la radio.
        </p>

        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1" for="ban-reason">Motif</label>
          <textarea id="ban-reason" v-model="reason" class="input w-full" rows="3" maxlength="1000" required></textarea>
        </div>

        <div class="space-y-2 text-sm">
          <label class="flex items-center gap-2">
            <input v-model="forGood" type="radio" name="ban-duration" :value="true" data-test="for-good" />
            Définitif (jusqu'à ce qu'un administrateur le lève)
          </label>
          <label class="flex items-center gap-2">
            <input v-model="forGood" type="radio" name="ban-duration" :value="false" data-test="until" />
            Jusqu'au
            <input
              v-model="endsAt"
              type="datetime-local"
              class="input w-auto"
              :disabled="forGood"
              aria-label="Date de fin du ban"
              data-test="ends-at"
            />
          </label>
          <p v-if="!forGood && endsAt && !endsInFuture" class="text-xs text-red-700">La date de fin doit être à venir.</p>
        </div>

        <div class="flex justify-end space-x-3">
          <button type="button" class="btn-secondary" @click="emit('close')">
            <i class="fa-solid fa-xmark mr-1"></i>Annuler
          </button>
          <button type="submit" class="btn-danger" :disabled="!canSubmit" data-test="ban-submit">
            <i class="fa-solid fa-ban mr-1"></i>Bannir
          </button>
        </div>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
// The tactical notes of a server's map (VMCT FEAT-SITAC-LIVE-FEEDBACK), for the human players of a side: read by its
// pilots, changed and deleted by any of its controllers and by the game master. They are added from the map's menu.
import { ref } from 'vue'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import { MISSION_ICONS } from '@/utils/campaign'
import { actionErrorNotice, refusalReason } from '@/utils/campaignActions'
import { NOTE_KINDS, type MapNote, type NoteKind } from '@/types/campaignControl'
import type { LatLon } from '@/types/campaign'

defineProps<{ highlight: number | null }>()
const emit = defineEmits<{ focus: [pos: LatLon] }>()
const { t } = useCampaignMessages()
const { confirm } = useConfirm()
const toast = useToast()
const control = useCampaignControl()

const editing = ref<number | null>(null)
const kind = ref<NoteKind>('free')
const text = ref('')

function edit(note: MapNote) {
  editing.value = note.id
  kind.value = note.kind
  text.value = note.text
}
async function attempt(write: () => Promise<unknown>) {
  try {
    await write()
    editing.value = null
  } catch (e) {
    toast.warning(actionErrorNotice(refusalReason(e), t))
  }
}
async function save(note: MapNote) {
  if (!text.value.trim()) return
  await attempt(() => control.saveMapNote({ kind: kind.value, text: text.value, lat: note.lat, lon: note.lon }, note.id))
}
async function remove(note: MapNote) {
  const ok = await confirm(t('note.deleteConfirm', { text: note.text }), {
    button: { label: t('note.delete'), icon: 'fa-solid fa-trash' },
  })
  if (ok) await attempt(() => control.removeMapNote(note.id))
}
</script>

<template>
  <div class="text-sm" data-testid="notes-panel">
    <p v-if="control.notes.value.length === 0" class="text-gray-500">
      {{ t(control.binding.value?.theatre ? 'note.none' : 'note.noTheatre') }}
    </p>
    <ul class="divide-y divide-gray-100">
      <li
        v-for="n in control.notes.value"
        :key="n.id"
        class="py-2"
        :class="{ 'bg-veaf-50': n.id === highlight }"
        :data-testid="`note-${n.id}`"
      >
        <form v-if="editing === n.id" class="space-y-1" @submit.prevent="save(n)">
          <select v-model="kind" :aria-label="t('note.kind')" class="input w-full py-1 text-sm" autocomplete="off" data-1p-ignore data-testid="note-kind">
            <option v-for="k in NOTE_KINDS" :key="k" :value="k">{{ t(`note.${k}`) }}</option>
          </select>
          <textarea v-model="text" :aria-label="t('note.text')" rows="2" maxlength="200" class="input w-full py-1 text-sm" autocomplete="off" data-1p-ignore data-testid="note-text"></textarea>
          <div class="flex justify-end gap-1">
            <button type="button" class="btn-secondary px-2 py-0.5 text-xs" @click="editing = null">{{ t('action.cancel') }}</button>
            <button type="submit" class="btn-primary px-2 py-0.5 text-xs" :disabled="!text.trim()">{{ t('note.save') }}</button>
          </div>
        </form>
        <div v-else class="flex items-start gap-2">
          <button class="flex min-w-0 flex-1 items-start gap-2 text-left hover:text-veaf-700" data-testid="note-focus" @click="emit('focus', [n.lat, n.lon])">
            <i :class="['fa-solid mt-0.5 w-4 text-center text-teal-700', MISSION_ICONS[n.kind]]"></i>
            <span class="min-w-0">
              <span class="block font-semibold">{{ t(`note.${n.kind}`) }}</span>
              <span class="block wrap-break-word">{{ n.text }}</span>
              <span class="block text-xs text-gray-500">{{ t('note.by', { name: n.author_nickname }) }}</span>
            </span>
          </button>
          <template v-if="control.binding.value?.controller">
            <button class="text-gray-400 hover:text-veaf-700" :title="t('note.edit')" :aria-label="t('note.edit')" data-testid="note-edit" @click="edit(n)">
              <i class="fa-solid fa-pen"></i>
            </button>
            <button class="text-gray-400 hover:text-red-600" :title="t('note.delete')" :aria-label="t('note.delete')" data-testid="note-delete" @click="remove(n)">
              <i class="fa-solid fa-trash"></i>
            </button>
          </template>
        </div>
      </li>
    </ul>
    <p v-if="control.binding.value?.controller && control.binding.value.theatre" class="mt-3 text-xs text-gray-500">{{ t('note.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
// The selection of a buffer (VMCT FEAT-SITAC-FLIGHT-RECORDING D4), from the player and from the timeshift of the live
// map (ticket 08): ROLE_SITAC_RECORDER marks a start and an end while watching, and keeps that part as a recording.
import { computed, ref } from 'vue'
import axios from 'axios'
import { saveRecordingBuffer } from '@/api/sitacRecording'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useToast } from '@/composables/useToast'
import { lengthLabel, offsetOf, type Span } from '@/utils/bufferTimeline'
import { clockLabel } from '@/utils/sitacReplay'

const props = defineProps<{
  // the map's key of the buffer's server: the selection is saved with it
  campaignKey: string
  spans: Span[]
  time: number
}>()
const selected = defineModel<{ since: number | null; until: number | null }>({ required: true })

const { t, locale } = useCampaignMessages()
const toast = useToast()
const savedId = ref<number | null>(null)
const saving = ref(false)

function markStart() {
  selected.value = { since: props.time, until: selected.value.until !== null && selected.value.until > props.time ? selected.value.until : null }
}
function markEnd() {
  selected.value = { since: selected.value.since !== null && selected.value.since < props.time ? selected.value.since : null, until: props.time }
}
const selection = computed(() => {
  const { since, until } = selected.value
  if (since === null || until === null || until <= since) return null
  return { since, until, flight: offsetOf(props.spans, until) - offsetOf(props.spans, since) }
})

async function save() {
  if (!selection.value || saving.value) return
  saving.value = true
  try {
    savedId.value = await saveRecordingBuffer(props.campaignKey, {
      since: new Date(selection.value.since).toISOString(),
      until: new Date(selection.value.until).toISOString(),
    })
    toast.success(t('play.saved'))
    selected.value = { since: null, until: null }
  } catch (e) {
    const detail = axios.isAxiosError(e) ? e.response?.data?.detail : null
    const key = typeof detail === 'object' && detail ? detail.reason : null
    toast.warning(typeof key === 'string' ? t(key, {}, t('play.error')) : t('play.error'))
  } finally {
    saving.value = false
  }
}

const timeLabel = (time: number) => clockLabel(time, locale.value)
</script>

<template>
  <div class="flex flex-wrap items-center gap-1 text-xs" data-testid="replay-selection-tools">
    <button class="btn-secondary px-2 py-1 text-xs" data-testid="replay-mark-start" @click="markStart">
      <i class="fa-solid fa-flag mr-1"></i>{{ t('play.markStart') }}
    </button>
    <button class="btn-secondary px-2 py-1 text-xs" data-testid="replay-mark-end" @click="markEnd">
      <i class="fa-solid fa-flag-checkered mr-1"></i>{{ t('play.markEnd') }}
    </button>
    <template v-if="selection">
      <span class="text-gray-600" data-testid="replay-selection-text">{{
        t('play.selection', { since: timeLabel(selection.since), until: timeLabel(selection.until), flight: lengthLabel(selection.flight) })
      }}</span>
      <button class="btn-primary px-2 py-1 text-xs" :disabled="saving" data-testid="replay-save" @click="save">
        <i class="fa-solid fa-floppy-disk mr-1"></i>{{ t('play.save') }}
      </button>
      <button class="text-gray-500 hover:text-gray-800" :title="t('play.clearMarks')" @click="selected = { since: null, until: null }">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </template>
    <RouterLink
      v-if="savedId !== null"
      :to="{ name: 'sitac-replay', params: { id: savedId } }"
      class="text-veaf-700 underline"
      data-testid="replay-saved-link"
    >{{ t('play.open') }}</RouterLink>
  </div>
</template>

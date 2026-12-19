<script setup lang="ts">
// « Marquer » (VMCT FEAT-SITAC-FLIGHT-RECORDING 07, 09): a mark on the timeline, under the visitor's name, its text typed
// in a small form under the button. Live, it goes now; while looking back (the live map shifted, the player of a buffer
// or of a saved recording) it goes at the moment shown when the form opened, and the form says which. What it is sent
// to is the caller's (`send`): the backend checks the role (ROLE_SITAC_RECORDER) and the text again.
import { computed, nextTick, ref, watch } from 'vue'
import axios from 'axios'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useToast } from '@/composables/useToast'
import { clockLabel } from '@/utils/sitacReplay'

const props = defineProps<{
  // the moment shown (ms), null: now, live
  shownAt: number | null
  send: (text: string, at: number | null) => Promise<unknown>
}>()
const emit = defineEmits<{ marked: [] }>()

/** `sitac_store.MARK_TEXT_MAX` */
const MARK_MAX = 80

const { t, locale } = useCampaignMessages()
const toast = useToast()

const open = ref(false)
const text = ref('')
const sending = ref(false)
const input = ref<HTMLInputElement | null>(null)
// the moment the mark goes at, taken when the form opens: what the visitor saw when he clicked
const at = ref<number | null>(null)
watch(open, (on) => {
  if (!on) return
  at.value = props.shownAt === null ? null : Math.round(props.shownAt)
  void nextTick(() => input.value?.focus())
})
const when = computed(() =>
  at.value === null ? t('mark.now') : t('mark.at', { time: clockLabel(at.value, locale.value) }),
)

function reasonOf(e: unknown): string {
  const reason = axios.isAxiosError(e) ? e.response?.data?.detail?.reason : null
  return t(typeof reason === 'string' ? reason : 'bot_error', {}, t('bot_error'))
}

async function submit() {
  const typed = text.value.trim()
  if (!typed || sending.value) return
  sending.value = true
  try {
    await props.send(typed, at.value)
    toast.success(t('mark.done'))
    text.value = ''
    open.value = false
    emit('marked')
  } catch (e) {
    toast.error(reasonOf(e))
  } finally {
    sending.value = false
  }
}

defineExpose({ close: () => (open.value = false) })
</script>

<template>
  <div class="relative flex items-center">
    <button
      :class="[
        'ml-1 flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm',
        open ? 'bg-white text-veaf-900' : 'bg-black/20 text-white/80 hover:bg-white/15 hover:text-white',
      ]"
      :title="shownAt === null ? t('mark.hint') : t('mark.hintAt')"
      :aria-label="t('mark.button')"
      :aria-expanded="open"
      data-testid="mark-toggle"
      @click="open = !open"
    >
      <i class="fa-solid fa-bookmark"></i>
      <span class="bar-label">{{ t('mark.button') }}</span>
    </button>
    <form
      v-if="open"
      class="absolute right-0 top-9 z-[1100] w-80 space-y-2 rounded-md bg-white p-2 text-sm text-gray-800 shadow-lg"
      data-testid="mark-form"
      @submit.prevent="submit"
    >
      <p class="text-xs text-gray-600" data-testid="mark-when">
        <i class="fa-regular fa-clock mr-1"></i>{{ when }}
      </p>
      <div class="flex gap-2">
        <input
          ref="input"
          v-model="text"
          class="input min-w-0 flex-1 py-1 text-sm"
          :maxlength="MARK_MAX"
          :placeholder="t('mark.placeholder')"
          :aria-label="t('mark.placeholder')"
          autocomplete="off"
          data-1p-ignore
          data-testid="mark-text"
        />
        <button type="submit" class="btn-primary btn-sm" :disabled="sending || !text.trim()" data-testid="mark-send">
          {{ t('mark.send') }}
        </button>
      </div>
    </form>
  </div>
</template>

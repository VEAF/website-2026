<script setup lang="ts">
// The buffer of the SITAC's recording as a timeline (VMCT FEAT-SITAC-FLIGHT-RECORDING D2, D4): one bar per stretch of
// flight, as wide as it lasted, a small space for each pause (nobody on the server, a restart). Two handles pick the
// start and the end of the part to keep; they move over the flight only, never into a pause. A handle at an edge
// follows it: the end at the right edge goes on with the flight being recorded.
import { computed } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { flightOf, offsetOf, spansOf, timeAt } from '@/utils/bufferTimeline'

const props = defineProps<{
  segments: { since: string; until: string }[]
  // the part picked, in ms; null = the buffer's edge
  since: number | null
  until: number | null
  readonly?: boolean
}>()
const emit = defineEmits<{ 'update:since': [number | null]; 'update:until': [number | null] }>()

const { t, locale } = useCampaignMessages()

const spans = computed(() => spansOf(props.segments))
const total = computed(() => flightOf(spans.value))
const low = computed(() => (props.since === null ? 0 : offsetOf(spans.value, props.since)))
const high = computed(() => (props.until === null ? total.value : offsetOf(spans.value, props.until)))
// one second of flight per step of the handles
const STEP = 1000

function when(time: number): string {
  const date = new Date(time)
  const today = new Date().toDateString() === date.toDateString()
  return date.toLocaleString(
    locale.value,
    today ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
  )
}

// the part of a stretch inside the pick, as left and width in % of the stretch
function picked(span: { since: number; until: number }) {
  const a = timeAt(spans.value, low.value)
  const b = timeAt(spans.value, high.value)
  const from = Math.max(a, span.since)
  const to = Math.min(b, span.until)
  const length = span.until - span.since || 1
  if (to <= from) return null
  return { left: `${((from - span.since) / length) * 100}%`, width: `${((to - from) / length) * 100}%` }
}

function moveStart(event: Event) {
  const offset = Math.min(Number((event.target as HTMLInputElement).value), high.value - STEP)
  emit('update:since', offset <= 0 ? null : timeAt(spans.value, offset))
}

function moveEnd(event: Event) {
  const offset = Math.max(Number((event.target as HTMLInputElement).value), low.value + STEP)
  // the range snaps to whole steps: its last one is the edge
  emit('update:until', offset > total.value - STEP ? null : timeAt(spans.value, offset))
}
</script>

<template>
  <div class="space-y-1" data-testid="recording-timeline">
    <div class="flex h-4 gap-1" :aria-label="t('rec.timeline')">
      <div
        v-for="(span, index) in spans"
        :key="index"
        class="relative min-w-[3px] rounded-sm bg-veaf-200"
        :style="{ flexGrow: Math.max(1, span.until - span.since) }"
        :title="`${when(span.since)} – ${when(span.until)}`"
        data-testid="recording-segment"
      >
        <div
          v-if="!readonly && picked(span)"
          class="absolute inset-y-0 rounded-sm bg-veaf-600"
          :style="picked(span) ?? {}"
          data-testid="recording-picked"
        ></div>
      </div>
    </div>
    <div class="flex justify-between text-xs text-gray-500">
      <span>{{ spans.length ? when(spans[0].since) : '' }}</span>
      <span v-if="spans.length > 1">{{ t('rec.pauses', { count: spans.length - 1 }) }}</span>
      <span>{{ spans.length ? when(spans[spans.length - 1].until) : '' }}</span>
    </div>
    <template v-if="!readonly && total > 0">
      <label class="flex items-center gap-2 text-xs">
        <span class="w-10 shrink-0">{{ t('rec.pickStart') }}</span>
        <input
          type="range"
          class="w-full accent-veaf-600"
          min="0"
          :max="total"
          :step="STEP"
          :value="low"
          autocomplete="off"
          data-1p-ignore
          data-testid="recording-pick-start"
          @input="moveStart"
        />
      </label>
      <label class="flex items-center gap-2 text-xs">
        <span class="w-10 shrink-0">{{ t('rec.pickEnd') }}</span>
        <input
          type="range"
          class="w-full accent-veaf-600"
          min="0"
          :max="total"
          :step="STEP"
          :value="high"
          autocomplete="off"
          data-1p-ignore
          data-testid="recording-pick-end"
          @input="moveEnd"
        />
      </label>
    </template>
  </div>
</template>

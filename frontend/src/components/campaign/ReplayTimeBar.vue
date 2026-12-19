<script setup lang="ts">
// The time bar of the SITAC's player (VMCT FEAT-SITAC-FLIGHT-RECORDING 03): one bar per stretch of flight, as wide as
// it lasted, a small space for each pause (nobody on the server, a restart), as the buffer's timeline of the recording
// panel. A click or the slider goes to a moment; play and pause, the speeds, a jump of 30 s, the next stretch. A
// selection of the buffer (D4) shows on it, and the marks pilots dropped (ticket 07): a click on one, or on its line in
// the list, goes 30 s before it, to see what led to it. Under the bar, the radio traffic of the side heard (ticket 11):
// a click goes 2 s before it.
import { computed, ref } from 'vue'
import ReplayRadioLane from '@/components/campaign/ReplayRadioLane.vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { Span } from '@/utils/bufferTimeline'
import type { RadioGroup } from '@/utils/radioTimeline'
import { clockLabel, SPEEDS } from '@/utils/sitacReplay'

const props = defineProps<{
  spans: Span[]
  time: number // ms
  offset: number // ms of flight from the start
  total: number // ms of flight
  playing: boolean
  speed: number
  // a selection of the buffer, ms; null: not marked
  marks?: { since: number | null; until: number | null } | null
  // ticket 07: the marks of the timeline, `time` in ms
  timelineMarks?: { time: number; text: string; by: string | null }[]
  // ticket 11: the radio traffic heard
  radioGroups?: RadioGroup[]
}>()
const emit = defineEmits<{
  toggle: []
  seek: [number]
  seekOffset: [number]
  jump: [number]
  speed: [number]
  next: []
}>()

const { t, locale } = useCampaignMessages()

/** How far before a mark a click on it goes: what led to it */
const BEFORE_MARK_MS = 30_000
const marksOpen = ref(false)
const markList = computed(() => props.timelineMarks ?? [])
function marksIn(span: Span) {
  const length = span.until - span.since || 1
  return markList.value
    .filter((m) => m.time >= span.since && m.time <= span.until)
    .map((m) => ({ ...m, left: `${((m.time - span.since) / length) * 100}%` }))
}
function markTitle(mark: { text: string; by: string | null }): string {
  return mark.by ? `${mark.text} — ${mark.by}` : mark.text
}
function goToMark(mark: { time: number }) {
  marksOpen.value = false
  emit('seek', mark.time - BEFORE_MARK_MS)
}

// the part of a stretch played, and the part selected, as left and width in % of the stretch
function part(span: Span, from: number | null, to: number | null) {
  if (from === null || to === null) return null
  const a = Math.max(from, span.since)
  const b = Math.min(to, span.until)
  const length = span.until - span.since || 1
  if (b <= a) return null
  return { left: `${((a - span.since) / length) * 100}%`, width: `${((b - a) / length) * 100}%` }
}
const start = computed(() => props.spans[0]?.since ?? 0)
const hasNext = computed(() => props.spans.findIndex((s) => props.time < s.since) >= 0)

/** A click on a stretch: the moment under the pointer. */
function clickSpan(span: Span, event: MouseEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const ratio = box.width ? Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) : 0
  emit('seek', span.since + ratio * (span.until - span.since))
}

function when(time: number): string {
  return clockLabel(time, locale.value)
}
</script>

<template>
  <div class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-gray-200 bg-white px-3 py-2 text-sm" data-testid="replay-timebar">
    <div class="flex items-center gap-1">
      <button class="replay-button" :title="t('play.back')" :aria-label="t('play.back')" data-testid="replay-back" @click="emit('jump', -30)">
        <i class="fa-solid fa-backward"></i>
      </button>
      <button
        class="replay-button w-10 bg-veaf-600 text-white hover:bg-veaf-700"
        :title="t(playing ? 'play.pause' : 'play.play')"
        :aria-label="t(playing ? 'play.pause' : 'play.play')"
        :aria-pressed="playing"
        data-testid="replay-toggle"
        @click="emit('toggle')"
      >
        <i :class="['fa-solid', playing ? 'fa-pause' : 'fa-play']"></i>
      </button>
      <button class="replay-button" :title="t('play.forward')" :aria-label="t('play.forward')" data-testid="replay-forward" @click="emit('jump', 30)">
        <i class="fa-solid fa-forward"></i>
      </button>
      <button
        v-if="spans.length > 1"
        class="replay-button"
        :disabled="!hasNext"
        :title="t('play.next')"
        :aria-label="t('play.next')"
        data-testid="replay-next"
        @click="emit('next')"
      >
        <i class="fa-solid fa-forward-step"></i>
      </button>
    </div>
    <div class="flex items-center gap-0.5 rounded-md bg-gray-100 p-0.5" role="group" :aria-label="t('play.speed')">
      <button
        v-for="s in SPEEDS"
        :key="s"
        :class="['rounded px-1.5 py-0.5 text-xs', s === speed ? 'bg-white font-semibold text-veaf-800 shadow-sm' : 'text-gray-600 hover:text-gray-900']"
        :aria-pressed="s === speed"
        :data-testid="`replay-speed-${s}`"
        @click="emit('speed', s)"
      >
        ×{{ s }}
      </button>
    </div>
    <span class="w-20 shrink-0 font-mono text-xs tabular-nums text-gray-700" data-testid="replay-clock">{{ when(time) }}</span>

    <div class="min-w-48 flex-1">
      <div class="flex h-4 gap-1">
        <div
          v-for="(span, index) in spans"
          :key="index"
          class="relative min-w-[3px] cursor-pointer overflow-hidden rounded-sm bg-veaf-100"
          :style="{ flexGrow: Math.max(1, span.until - span.since) }"
          :title="`${when(span.since)} – ${when(span.until)}`"
          data-testid="replay-segment"
          @click="clickSpan(span, $event)"
        >
          <div v-if="part(span, start, time)" class="absolute inset-y-0 bg-veaf-400" :style="part(span, start, time) ?? {}"></div>
          <div
            v-if="marks && part(span, marks.since, marks.until)"
            class="absolute inset-y-0 border-x-2 border-amber-600 bg-amber-400/50"
            :style="part(span, marks.since, marks.until) ?? {}"
            data-testid="replay-selection"
          ></div>
          <button
            v-for="(mark, m) in marksIn(span)"
            :key="`mark-${m}`"
            type="button"
            class="absolute inset-y-0 z-10 w-1.5 -translate-x-1/2 bg-red-600 hover:w-2.5"
            :style="{ left: mark.left }"
            :title="markTitle(mark)"
            :aria-label="t('mark.jump', { text: markTitle(mark) })"
            data-testid="replay-mark"
            @click.stop="goToMark(mark)"
          ></button>
        </div>
      </div>
      <ReplayRadioLane v-if="radioGroups?.length" class="mt-0.5" :spans="spans" :groups="radioGroups" @seek="emit('seek', $event)" />
      <input
        type="range"
        class="mt-1 block h-1.5 w-full accent-veaf-600"
        min="0"
        :max="total"
        step="1000"
        :value="offset"
        :aria-label="t('play.bar')"
        autocomplete="off"
        data-1p-ignore
        data-testid="replay-slider"
        @input="emit('seekOffset', Number(($event.target as HTMLInputElement).value))"
      />
    </div>
    <div v-if="markList.length" class="relative" data-testid="replay-marks">
      <button
        type="button"
        class="flex h-8 items-center gap-1 rounded-md px-2 text-xs text-gray-700 hover:bg-gray-100"
        :aria-expanded="marksOpen"
        data-testid="replay-marks-toggle"
        @click="marksOpen = !marksOpen"
      >
        <i class="fa-solid fa-bookmark text-red-600"></i>{{ t('mark.list', { count: markList.length }) }}
      </button>
      <ul
        v-if="marksOpen"
        class="absolute bottom-full right-0 z-1200 mb-1 max-h-64 w-80 overflow-y-auto rounded-md bg-white py-1 text-xs shadow-lg ring-1 ring-black/10"
        data-testid="replay-marks-list"
      >
        <li v-for="(mark, m) in markList" :key="m">
          <button type="button" class="flex w-full gap-2 px-3 py-1.5 text-left hover:bg-veaf-50" @click="goToMark(mark)">
            <span class="font-mono tabular-nums text-gray-500">{{ when(mark.time) }}</span>
            <span class="min-w-0 flex-1 break-words text-gray-900">{{ mark.text }}</span>
            <span v-if="mark.by" class="text-gray-500">{{ mark.by }}</span>
          </button>
        </li>
      </ul>
    </div>
    <slot />
  </div>
</template>

<style scoped>
@reference '../../assets/css/main.css';
.replay-button {
  @apply flex h-8 w-8 items-center justify-center rounded-md text-gray-600 hover:bg-gray-100 hover:text-gray-900 disabled:opacity-40;
}
</style>

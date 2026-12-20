<script setup lang="ts">
// The time bar of the live campaign map (VMCT FEAT-SITAC-FLIGHT-RECORDING 08), for ROLE_SITAC_BUFFER. Live: a slim bar
// of the buffer, its right end on « DIRECT », ⏪ to step back; a click on it, or on a mark (ticket 07), goes back there.
// Shifted: the player's own time bar, « DIRECT » always at hand, and the selection to keep (D4) for ROLE_SITAC_RECORDER.
// Under either bar, the radio traffic of the side heard (ticket 11): a click goes back to 2 s before it. The game master
// chooses that side, as in the recording player (FIX-SITE-DOC-REVIEW-6-44 02); a side's view hears its own.
import { computed, ref } from 'vue'
import ReplayRadioLane from '@/components/campaign/ReplayRadioLane.vue'
import ReplaySelectionTools from '@/components/campaign/ReplaySelectionTools.vue'
import ReplayTimeBar from '@/components/campaign/ReplayTimeBar.vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { Timeshift } from '@/composables/useTimeshift'
import type { Span } from '@/utils/bufferTimeline'
import { clockLabel, delayLabel } from '@/utils/sitacReplay'

const props = defineProps<{
  timeshift: Timeshift
  // the map's key of the buffer's server, to keep a selection; null: the visitor may not record
  saveKey: string | null
}>()

const { t, locale } = useCampaignMessages()
const shift = props.timeshift
const { clock, spans, marks, radioGroups, radioSide, side, hasRadio } = shift.playback
const choosesRadio = computed(() => side.value === null && hasRadio.value)
const selected = ref<{ since: number | null; until: number | null }>({ since: null, until: null })

/** How far before a mark a click on it goes (as on the player's bar) */
const BEFORE_MARK_MS = 30_000
function marksIn(span: Span) {
  const length = span.until - span.since || 1
  return marks.value
    .filter((m) => m.time >= span.since && m.time <= span.until)
    .map((m) => ({ ...m, left: `${((m.time - span.since) / length) * 100}%` }))
}
function markTitle(mark: { text: string; by: string | null }): string {
  return mark.by ? `${mark.text} — ${mark.by}` : mark.text
}

/** A click on a stretch of the slim bar: back to the moment under the pointer. */
function clickSpan(span: Span, event: MouseEvent) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const ratio = box.width ? Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) : 0
  shift.shiftTo(span.since + ratio * (span.until - span.since))
}

const when = (time: number) => clockLabel(time, locale.value)
const delay = computed(() => delayLabel(shift.delayMs.value))
</script>

<template>
  <div v-if="shift.enabled.value && spans.length" data-testid="timeshift">
    <!-- live: the slim bar -->
    <div
      v-if="!shift.shifted.value"
      class="flex h-8 shrink-0 items-center gap-2 border-t border-gray-200 bg-white px-3 text-xs"
      data-testid="timeshift-live"
    >
      <button
        type="button"
        class="flex h-6 shrink-0 items-center gap-1 rounded-md border border-gray-300 px-2 font-semibold text-gray-700 hover:bg-gray-100 hover:text-gray-900"
        :title="t('shift.back')"
        :aria-label="t('shift.back')"
        data-testid="timeshift-back"
        @click="shift.stepBack"
      >
        <i class="fa-solid fa-backward"></i>{{ t('shift.backShort') }}
      </button>
      <div class="flex min-w-24 flex-1 flex-col gap-0.5">
        <div class="flex h-2 gap-1" :title="t('shift.bar')">
          <div
            v-for="(span, index) in spans"
            :key="index"
            class="relative min-w-[3px] cursor-pointer rounded-sm bg-veaf-200 hover:bg-veaf-300"
            :style="{ flexGrow: Math.max(1, span.until - span.since) }"
            :title="`${when(span.since)} – ${when(span.until)}`"
            data-testid="timeshift-segment"
            @click="clickSpan(span, $event)"
          >
            <button
              v-for="(mark, m) in marksIn(span)"
              :key="`mark-${m}`"
              type="button"
              class="absolute -inset-y-1 z-10 w-1.5 -translate-x-1/2 rounded-sm bg-red-600 hover:w-2.5"
              :style="{ left: mark.left }"
              :title="markTitle(mark)"
              :aria-label="t('mark.jump', { text: markTitle(mark) })"
              data-testid="timeshift-mark"
              @click.stop="shift.shiftTo(mark.time - BEFORE_MARK_MS)"
            ></button>
          </div>
        </div>
        <ReplayRadioLane v-if="radioGroups.length" slim :spans="spans" :groups="radioGroups" @seek="shift.shiftTo" />
      </div>
      <select
        v-if="choosesRadio"
        v-model="radioSide"
        class="h-6 shrink-0 rounded-md border border-gray-300 bg-white px-1 text-xs text-gray-700"
        :aria-label="t('play.radio')"
        :title="t('play.radio')"
        autocomplete="off"
        data-1p-ignore
        data-testid="timeshift-radio-side"
      >
        <option v-for="s in ['blue', 'red']" :key="s" :value="s">{{ t(`play.radio.${s}`) }}</option>
      </select>
      <span class="flex items-center gap-1 font-bold text-red-600" data-testid="timeshift-live-label">
        <i class="fa-solid fa-circle text-[8px]"></i>{{ t('shift.live') }}
      </span>
    </div>
    <!-- shifted: the player's bar -->
    <ReplayTimeBar
      v-else
      :spans="spans"
      :time="clock.time.value"
      :offset="clock.offset.value"
      :total="clock.total.value"
      :playing="clock.playing.value"
      :speed="clock.speed.value"
      :marks="saveKey ? selected : null"
      :timeline-marks="marks"
      :radio-groups="radioGroups"
      @toggle="clock.toggle"
      @seek="clock.seek"
      @seek-offset="clock.seekOffset"
      @jump="clock.jump"
      @speed="clock.setSpeed"
      @next="shift.playback.nextStretch"
    >
      <select
          v-if="choosesRadio"
          v-model="radioSide"
          class="h-8 shrink-0 rounded-md border border-gray-300 bg-white px-1 text-xs text-gray-700"
          :aria-label="t('play.radio')"
          :title="t('play.radio')"
          autocomplete="off"
          data-1p-ignore
          data-testid="timeshift-radio-side"
        >
          <option v-for="s in ['blue', 'red']" :key="s" :value="s">{{ t(`play.radio.${s}`) }}</option>
        </select>
      <span class="font-mono text-xs tabular-nums text-amber-700" data-testid="timeshift-delay">{{ t('shift.delay', { delay }) }}</span>
      <button
        type="button"
        class="flex h-8 items-center gap-1.5 rounded-md bg-red-600 px-3 text-xs font-bold text-white hover:bg-red-700"
        :title="t('shift.liveHint')"
        data-testid="timeshift-go-live"
        @click="shift.goLive"
      >
        <i class="fa-solid fa-forward-fast"></i>{{ t('shift.live') }}
      </button>
      <ReplaySelectionTools v-if="saveKey" v-model="selected" :campaign-key="saveKey" :spans="spans" :time="clock.time.value" />
    </ReplayTimeBar>
  </div>
</template>

<script setup lang="ts">
// The radio traffic under a time bar (VMCT FEAT-SITAC-FLIGHT-RECORDING 11): a lane laid out as the bar above it, one
// stretch of flight each, where a tick is a lone short transmission and a green band a long one or several close
// together. Hovering says how many, who and on which frequencies; a click goes 2 s before it starts. Green and under
// the bar, it is not taken for the red marks of ticket 07, drawn on the bar itself.
import { computed } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { Span } from '@/utils/bufferTimeline'
import { radioPart, radioSeekTime, type RadioGroup } from '@/utils/radioTimeline'

const props = defineProps<{
  spans: Span[]
  groups: RadioGroup[]
  // the slim bar of the live map: a thinner lane
  slim?: boolean
}>()
const emit = defineEmits<{ seek: [number] }>()

const { t } = useCampaignMessages()

const lanes = computed(() =>
  props.spans.map((span) => ({
    span,
    parts: props.groups.flatMap((group) => {
      const part = radioPart(span, group)
      return part ? [{ group, ...part }] : []
    }),
  })),
)

function title(group: RadioGroup): string {
  const parts = [t(group.count > 1 ? 'radioLane.many' : 'radioLane.one', { count: group.count })]
  if (group.senders.length) parts.push(group.senders.join(', '))
  if (group.frequencies.length) parts.push(`${group.frequencies.map((f) => f.toFixed(3)).join(' / ')} MHz`)
  return parts.join(' — ')
}
</script>

<template>
  <div :class="['flex gap-1', slim ? 'h-1.5' : 'h-2']" data-testid="radio-lane">
    <div
      v-for="(lane, index) in lanes"
      :key="index"
      class="relative min-w-[3px]"
      :style="{ flexGrow: Math.max(1, lane.span.until - lane.span.since) }"
    >
      <button
        v-for="(part, p) in lane.parts"
        :key="p"
        type="button"
        :class="[
          'absolute inset-y-0',
          part.width === null
            ? 'w-0.5 -translate-x-1/2 bg-emerald-700 hover:w-1.5'
            : 'min-w-[3px] rounded-sm bg-emerald-500/70 hover:bg-emerald-600',
        ]"
        :style="part.width === null ? { left: part.left } : { left: part.left, width: part.width }"
        :title="title(part.group)"
        :aria-label="t('radioLane.jump', { text: title(part.group) })"
        :data-testid="part.width === null ? 'radio-tick' : 'radio-band'"
        @click.stop="emit('seek', radioSeekTime(part.group))"
      ></button>
    </div>
  </div>
</template>

<script setup lang="ts">
// The colours of the airfields on a server's live map, while their layer is on: the side that holds each, as the mission
// says it, grey for the others. `sides` are those the map may show: the user's alone below the game master's profile.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { sideColor } from '@/utils/campaign'

defineProps<{ sides: string[] }>()
const { t } = useCampaignMessages()
// folded on a phone, where it would cover the map
const roomy = typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 640px)').matches
</script>

<template>
  <details
    v-if="sides.length"
    :open="roomy"
    class="pointer-events-auto rounded-lg bg-white/90 px-2 py-1 text-xs shadow-sm"
    data-testid="airfield-legend"
  >
    <summary class="cursor-pointer font-semibold text-gray-700">{{ t('layer.airfields') }}</summary>
    <div v-for="s in sides" :key="s" class="flex items-center gap-2 py-0.5" :data-airfield-side="s">
      <i class="fa-solid fa-plane-departure w-5 text-center" :style="{ color: sideColor(s) }"></i>
      <span>{{ t(s === 'neutral' ? 'airfield.sideUnknown' : `side.${s}`) }}</span>
    </div>
  </details>
</template>

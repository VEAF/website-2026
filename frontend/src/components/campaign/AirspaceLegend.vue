<script setup lang="ts">
// The hatchings of the airspaces layer (VMCT FEAT-SITAC-LIVE-FEEDBACK), as SVG patterns the map's shapes fill with
// (`airspaceStyle`), and the layer's legend, shown while it is on and drawn with the very styles of the map.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { AIRSPACE_CASING, AIRSPACE_LEGEND, CROSS_HATCH, HAZARD_COLOR, SINGLE_HATCH, airspaceStyle } from '@/utils/airspaces'

defineProps<{ shown: boolean }>()
const { t } = useCampaignMessages()
// folded on a phone, where it would cover the map
const roomy = typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 640px)').matches
const lines = AIRSPACE_LEGEND.map((entry) => ({ ...entry, style: airspaceStyle(entry) }))
</script>

<template>
  <div>
    <!-- not `display: none`: a pattern of a hidden drawing fills nothing in some browsers -->
    <svg class="absolute h-0 w-0" aria-hidden="true">
      <defs>
        <pattern :id="SINGLE_HATCH" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <path d="M0 0V9" :stroke="HAZARD_COLOR" stroke-width="2.5" />
        </pattern>
        <pattern :id="CROSS_HATCH" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <path d="M0 0V9M0 0H9" :stroke="HAZARD_COLOR" stroke-width="2.5" />
        </pattern>
      </defs>
    </svg>
    <details
      v-if="shown"
      :open="roomy"
      class="absolute bottom-3 left-3 z-999 rounded-lg bg-white/90 px-2 py-1 text-xs shadow-sm"
      data-testid="airspace-legend"
    >
      <summary class="cursor-pointer font-semibold text-gray-700">{{ t('airspace.legend') }}</summary>
      <div v-for="l in lines" :key="l.type" class="flex items-center gap-2 py-0.5" :data-legend="l.type">
        <svg width="44" height="24" class="shrink-0 rounded-sm bg-gray-500" aria-hidden="true">
          <rect x="4" y="4" width="36" height="16" fill="none" :stroke="AIRSPACE_CASING" stroke-opacity="0.6" :stroke-width="l.style.weight + 2" />
          <rect
            x="4"
            y="4"
            width="36"
            height="16"
            :fill="l.style.fillColor"
            :fill-opacity="l.style.fillOpacity"
            :stroke="l.style.color"
            :stroke-width="l.style.weight"
            :stroke-dasharray="l.style.dashArray"
          />
        </svg>
        <span>{{ t(l.label) }}</span>
      </div>
    </details>
  </div>
</template>

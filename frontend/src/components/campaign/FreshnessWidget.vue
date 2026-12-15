<script setup lang="ts">
// The freshness of the map in the top bar: a coloured dot and the age of the data, then a ring that empties until
// the next automatic refresh. A click refreshes now.
// Quiet on purpose: the ring is a CSS animation restarted at each refresh, and the age is re-read every 10 s only.
// Rewriting the bar every second kept the page busy and woke the browser's extensions (1Password at ~100 % of a
// core in Firefox, 2026-12-08).
import { computed } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useNow } from '@/composables/useNow'
import { freshnessLevel } from '@/utils/campaign'

const props = defineProps<{
  ageSeconds: number | null // the age of the data when it arrived
  fetchedAt: number // when the data arrived (ms)
  nextRefreshAt: number // when the next automatic refresh runs (ms)
  refreshing?: boolean
}>()
const emit = defineEmits<{ refresh: [] }>()
const { t } = useCampaignMessages()

const AGE_TICK_MS = 10_000
const now = useNow(AGE_TICK_MS)
// `now` lags up to 10 s behind: a fresh load is never older than its own age
const age = computed(() => Math.max(0, (props.ageSeconds ?? 0) + (Math.max(now.value, props.fetchedAt) - props.fetchedAt) / 1000))
const level = computed(() => freshnessLevel(age.value))
function ago(seconds: number): string {
  const s = Math.round(seconds)
  if (s < 60) return t('agoSeconds', { n: s })
  const m = Math.floor(s / 60)
  return m < 60 ? t('agoMinutes', { n: m }) : t('agoHours', { n: Math.floor(m / 60) })
}

// read once per refresh (Date.now() is not reactive): the ring runs from the moment the refresh is planned
const ringMs = computed(() => Math.max(0, props.nextRefreshAt - Date.now()))
</script>

<template>
  <button
    class="ml-1 flex items-center gap-2 whitespace-nowrap rounded-md px-2 py-1 text-xs hover:bg-white/10"
    :title="t('refreshNow')"
    :data-level="level"
    data-testid="freshness-widget"
    @click="emit('refresh')"
  >
    <span :class="['inline-block h-2 w-2 rounded-full', `freshness-${level}`]"></span>
    <span data-testid="freshness-age">{{ ago(age) }}</span>
    <i v-if="refreshing" class="fa-solid fa-rotate fa-spin w-4 text-white/60"></i>
    <svg v-else class="h-4 w-4 -rotate-90 text-white/60" viewBox="0 0 16 16" aria-hidden="true" data-testid="freshness-countdown">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-opacity="0.25" stroke-width="2.5" />
      <!-- a new key restarts the animation at each refresh -->
      <circle
        :key="nextRefreshAt"
        class="refresh-ring"
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        pathLength="100"
        stroke-dasharray="100"
        :style="{ animationDuration: `${ringMs}ms` }"
      />
    </svg>
  </button>
</template>

<style scoped>
@reference '../../assets/css/main.css';
.refresh-ring {
  animation-name: refresh-ring;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}
@keyframes refresh-ring {
  from {
    stroke-dashoffset: 0;
  }
  to {
    stroke-dashoffset: 100;
  }
}
.freshness-fresh {
  @apply bg-green-400;
}
.freshness-ageing {
  @apply bg-amber-400;
}
.freshness-stale {
  @apply bg-red-500;
}
</style>

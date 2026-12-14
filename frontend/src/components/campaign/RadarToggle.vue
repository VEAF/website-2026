<script setup lang="ts">
// The « Radar » switch of the controller's scope (FEAT-CAMPAIGN-SITAC-CONTROLLER): shown while real time is on
// (`available`), off by default, its state kept in the browser.
import { onBeforeUnmount, watch } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignScope } from '@/composables/useCampaignScope'

const props = defineProps<{ available: boolean }>()
const { t } = useCampaignMessages()
const scope = useCampaignScope()

watch(
  () => props.available,
  (on) => (scope.available.value = on),
  { immediate: true },
)
// leaving the page: the next map starts with no selection, no follow and no BRAA line
onBeforeUnmount(() => {
  scope.available.value = false
  scope.clear()
})
</script>

<template>
  <button
    v-if="available"
    :class="[
      'ml-2 flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm',
      scope.settings.value.radar ? 'bg-white text-veaf-900' : 'bg-black/20 text-white/80 hover:bg-white/15 hover:text-white',
    ]"
    :title="t('scope.radarHint')"
    :aria-label="t('scope.radar')"
    :aria-pressed="scope.settings.value.radar"
    data-testid="radar-toggle"
    @click="scope.change({ radar: !scope.settings.value.radar })"
  >
    <i class="fa-solid fa-satellite-dish"></i>
    <span class="hidden xl:inline">{{ t('scope.radar') }}</span>
  </button>
</template>

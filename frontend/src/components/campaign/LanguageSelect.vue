<script setup lang="ts">
// The FR/EN choice of the map, in the top bar. A component of its own so that a render of the bar (the real-time
// map redraws every second) does not rewrite the field: Vue sets `value` again on a <select> and its <option>s at
// each render, and a password manager watching the page's fields wakes up on every such change.
import { CAMPAIGN_LOCALES, setCampaignLocale, useCampaignMessages } from '@/composables/useCampaignMessages'
import type { CampaignLocale } from '@/composables/useCampaignMessages'

const { t, locale } = useCampaignMessages()
</script>

<template>
  <select
    class="bar-select"
    :aria-label="t('language')"
    :value="locale"
    autocomplete="off"
    data-1p-ignore
    data-testid="language-select"
    @change="setCampaignLocale(($event.target as HTMLSelectElement).value as CampaignLocale)"
  >
    <option v-for="l in CAMPAIGN_LOCALES" :key="l" :value="l" class="text-gray-900">{{ l.toUpperCase() }}</option>
  </select>
</template>

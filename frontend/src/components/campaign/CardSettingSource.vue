<script setup lang="ts">
// Where a setting of a contact card comes from (VMCT FEAT-SITAC-CARD-COMMON-SETTINGS): set by hand on this card, which
// one click undoes, the reader's common setting, or the aircraft type.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { SettingSource } from '@/utils/campaignControl'

defineProps<{ from: SettingSource; name: string }>()
defineEmits<{ unset: [] }>()
const { t } = useCampaignMessages()
</script>

<template>
  <span :class="['text-[10px]', from === 'card' ? 'text-amber-700' : 'text-gray-400']" :data-testid="`card-from-${name}`">
    {{ t(`card.from.${from}`) }}
    <button
      v-if="from === 'card'"
      type="button"
      class="ml-0.5 text-gray-400 hover:text-gray-700"
      :title="t('card.unset')"
      :aria-label="t('card.unset')"
      :data-testid="`card-unset-${name}`"
      @click="$emit('unset')"
    >
      <i class="fa-solid fa-rotate-left"></i>
    </button>
  </span>
</template>

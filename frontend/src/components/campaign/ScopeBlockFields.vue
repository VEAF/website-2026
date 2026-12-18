<script setup lang="ts">
// The fields of the label beside each aircraft, at rest and on hover, common to all of them (FEAT-CAMPAIGN-SITAC-
// CONTROLLER): in the Radar panel's « Fiches » tab for who has it, in « Réglages » for the others (FEAT-SITAC-CARD-CONTENT).
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { BLOCK_FIELDS, type BlockField, type BlockLevel } from '@/utils/campaignScope'

const { t } = useCampaignMessages()
const scope = useCampaignScope()

function toggleField(level: BlockLevel, field: BlockField) {
  const block = scope.settings.value.block
  const list = block[level].includes(field) ? block[level].filter((f) => f !== field) : [...block[level], field]
  scope.change({ block: { ...block, [level]: list } })
}
</script>

<template>
  <div class="grid grid-cols-[1fr_auto_auto] gap-x-3 text-xs" data-testid="scope-block-fields">
    <span></span><span class="text-gray-500">{{ t('scope.blockShort') }}</span><span class="text-gray-500">{{ t('scope.blockFull') }}</span>
    <template v-for="f in BLOCK_FIELDS" :key="f">
      <span>{{ t(`scope.field.${f}`) }}</span>
      <input type="checkbox" class="justify-self-center" autocomplete="off" data-1p-ignore :checked="scope.settings.value.block.short.includes(f)" :data-field="`short-${f}`" @change="toggleField('short', f)" />
      <input type="checkbox" class="justify-self-center" autocomplete="off" data-1p-ignore :checked="scope.settings.value.block.full.includes(f)" :data-field="`full-${f}`" @change="toggleField('full', f)" />
    </template>
  </div>
</template>

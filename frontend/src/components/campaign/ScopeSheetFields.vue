<script setup lang="ts">
// The fields of the sheet that opens on a click on an aircraft, common to all of them and kept in this browser
// (VMCT FEAT-SITAC-CARD-CONTENT): one checkbox per field among `fields`, ticked when shown. Hiding never erases.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignScope } from '@/composables/useCampaignScope'
import type { SheetField } from '@/utils/campaignScope'

defineProps<{ fields: readonly SheetField[] }>()
const { t } = useCampaignMessages()
const scope = useCampaignScope()

function toggle(field: SheetField) {
  const hidden = scope.settings.value.sheetHidden
  scope.change({ sheetHidden: hidden.includes(field) ? hidden.filter((f) => f !== field) : [...hidden, field] })
}
</script>

<template>
  <div class="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs" data-testid="scope-sheet-fields">
    <label v-for="f in fields" :key="f" class="flex items-center gap-1">
      <input type="checkbox" autocomplete="off" data-1p-ignore :checked="!scope.settings.value.sheetHidden.includes(f)" :data-sheet-field="f" @change="toggle(f)" />
      {{ t(`scope.sheet.${f}`) }}
    </label>
  </div>
</template>

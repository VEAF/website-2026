<script setup lang="ts">
// Ejected pilots waiting for a rescue: where they are, and the credits at stake (lost if nobody picks them up).
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { formatDms } from '@/utils/coordinates'
import type { MapModel } from '@/utils/campaign'

defineProps<{ model: MapModel }>()
const emit = defineEmits<{ focus: [pos: [number, number]] }>()
const { t } = useCampaignMessages()
</script>

<template>
  <section data-testid="panel-ejected">
    <p v-if="model.ejected.length === 0" class="text-sm text-gray-500">{{ t('noEjected') }}</p>
    <ul class="space-y-2">
      <li v-for="(p, i) in model.ejected" :key="i">
        <button
          class="w-full rounded-lg border border-gray-200 p-3 text-left hover:border-veaf-300 hover:bg-veaf-50"
          data-testid="ejected-item"
          @click="emit('focus', p.pos)"
        >
          <span class="flex items-center gap-2">
            <i class="fa-solid fa-parachute-box text-amber-500"></i>
            <span class="font-medium">{{ p.name }}</span>
            <span
              class="ml-auto rounded px-2 py-0.5 text-xs font-semibold"
              :class="p.lostCredits > 0 ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'"
              >{{ p.lostCredits > 0 ? t('ejectedAtStake', { n: p.lostCredits }) : t('ejectedNoStake') }}</span
            >
          </span>
          <span class="mt-1 block font-mono text-xs text-gray-500">{{ formatDms(p.pos[0], p.pos[1]) }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
// Ejected pilots waiting for a rescue: where they are, and the credits their ejection cost (VMCT: lost at the
// ejection, a rescue does not give them back; the rescuer is paid instead).
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { formatCoordinates, type CoordFormat } from '@/utils/mapTools'
import type { MapModel } from '@/utils/campaign'

defineProps<{ model: MapModel; coordFormat: CoordFormat }>()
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
              class="ml-auto rounded-sm px-2 py-0.5 text-xs font-semibold"
              :class="p.lostCredits > 0 ? 'bg-red-100 text-red-700' : 'bg-gray-100 text-gray-600'"
              >{{ p.lostCredits > 0 ? t('ejectedLost', { n: p.lostCredits }) : t('ejectedNothingLost') }}</span
            >
          </span>
          <span class="mt-1 block font-mono text-xs text-gray-500">{{ formatCoordinates(p.pos[0], p.pos[1], coordFormat) }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>

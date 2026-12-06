<script setup lang="ts">
// Profile selector and "Personnalisation" menu of the campaign map: a preview of what a lower level shows, and
// the capabilities of the current profile, each one tickable. Nothing at all for a visitor (no profile to pick).
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { Capability, Profile } from '@/utils/campaign'

defineProps<{
  profile: Profile
  allowed: Profile[]
  capabilities: Capability[]
  disabled: ReadonlySet<Capability>
}>()
const emit = defineEmits<{ select: [profile: Profile]; toggle: [capability: Capability] }>()

const { t } = useCampaignMessages()
</script>

<template>
  <div v-if="allowed.length" class="inline-flex flex-wrap items-center gap-3 text-sm" data-testid="profile-menu">
    <label class="inline-flex items-center gap-1">
      <span class="text-gray-600">{{ t('profile.label') }}</span>
      <select
        class="rounded border border-gray-300 bg-white px-1 py-0.5 text-sm"
        data-testid="profile-select"
        :value="profile"
        @change="emit('select', ($event.target as HTMLSelectElement).value as Profile)"
      >
        <option v-for="p in allowed" :key="p" :value="p">{{ t(`profile.${p}`) }}</option>
      </select>
    </label>
    <details v-if="capabilities.length" class="relative" data-testid="customize">
      <summary class="cursor-pointer select-none text-veaf-600 hover:underline">
        <i class="fa-solid fa-sliders mr-1"></i>{{ t('customize') }}
      </summary>
      <div class="absolute left-0 z-[1100] mt-1 w-64 rounded-lg bg-white p-2 text-gray-800 shadow-lg">
        <label v-for="c in capabilities" :key="c" class="flex items-center gap-2 py-0.5">
          <input
            type="checkbox"
            :data-capability="c"
            :checked="!disabled.has(c)"
            @change="emit('toggle', c)"
          />
          {{ t(`capability.${c}`) }}
        </label>
      </div>
    </details>
  </div>
</template>

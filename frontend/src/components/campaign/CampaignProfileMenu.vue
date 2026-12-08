<script setup lang="ts">
// Profile selector and "Personnalisation" menu of the campaign map, in the top bar: a preview of what a lower level
// shows, and the capabilities of the current profile, each one tickable, in a floating panel opened by an icon
// (like the map settings). Nothing at all for a visitor (no profile to pick).
import { onBeforeUnmount, ref, watch } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import type { Capability, Profile } from '@/utils/campaign'

const props = defineProps<{
  profile: Profile
  allowed: Profile[]
  capabilities: Capability[]
  disabled: ReadonlySet<Capability>
}>()
const emit = defineEmits<{ select: [profile: Profile]; toggle: [capability: Capability] }>()

const { t } = useCampaignMessages()

const customizeOpen = ref(false)
// a profile without capabilities (Public) has nothing to customise
watch(
  () => props.capabilities.length,
  (n) => {
    if (!n) customizeOpen.value = false
  },
)

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') customizeOpen.value = false
}
watch(customizeOpen, (open) =>
  open ? window.addEventListener('keydown', onKey) : window.removeEventListener('keydown', onKey),
)
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div v-if="allowed.length" class="relative ml-1 flex items-center gap-1" data-testid="profile-menu">
    <select
      class="bar-select"
      :aria-label="t('profile.label')"
      :title="t('profile.label')"
      :value="profile"
      autocomplete="off"
      data-1p-ignore
      data-testid="profile-select"
      @change="emit('select', ($event.target as HTMLSelectElement).value as Profile)"
    >
      <option v-for="p in allowed" :key="p" :value="p" class="text-gray-900">{{ t(`profile.${p}`) }}</option>
    </select>
    <template v-if="capabilities.length">
      <div class="rounded-md bg-black/20 p-0.5">
        <button
          class="tool-button"
          :class="{ 'tool-button-active': customizeOpen }"
          :title="t('customize')"
          :aria-label="t('customize')"
          :aria-expanded="customizeOpen"
          data-testid="customize-toggle"
          @click="customizeOpen = !customizeOpen"
        >
          <i class="fa-solid fa-sliders"></i>
        </button>
      </div>
      <div
        v-if="customizeOpen"
        class="absolute right-0 top-10 w-72 rounded-lg bg-white p-4 text-sm text-gray-800 shadow-xl"
        data-testid="customize"
      >
        <div class="mb-2 flex items-center">
          <span class="font-semibold"><i class="fa-solid fa-sliders mr-1 text-gray-400"></i>{{ t('customize') }}</span>
          <button class="ml-auto text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="customizeOpen = false">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
        <label v-for="c in capabilities" :key="c" class="flex items-center gap-2 py-0.5">
          <input
            type="checkbox"
            autocomplete="off"
            data-1p-ignore
            :data-capability="c"
            :checked="!disabled.has(c)"
            @change="emit('toggle', c)"
          />
          {{ t(`capability.${c}`) }}
        </label>
      </div>
    </template>
  </div>
</template>

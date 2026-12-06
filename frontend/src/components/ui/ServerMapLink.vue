<script setup lang="ts">
import type { ServerMapLink } from '@/utils/campaign'

// The map link of a DCS server: an internal route (campaign map or list), or the old Foothold SITAC in a new tab
defineProps<{ link: ServerMapLink }>()
</script>

<template>
  <a v-if="link.kind === 'external'" :href="link.href" target="_blank" rel="noopener noreferrer" :title="link.title">
    <slot />
  </a>
  <RouterLink v-else :to="link.to" :title="link.title">
    <slot />
  </RouterLink>
</template>

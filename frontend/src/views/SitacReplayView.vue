<script setup lang="ts">
// The SITAC's player page: a saved recording or the buffer of a server (VMCT FEAT-SITAC-FLIGHT-RECORDING 03). Both routes
// show this view, so Vue Router keeps it when the link « Ouvrir l'enregistrement » goes from a buffer to the recording
// just saved; the key mounts a fresh player for each source.
import SitacReplayPlayer from '@/components/campaign/SitacReplayPlayer.vue'

const props = defineProps<{ kind: 'recording' | 'buffer'; id: string | number }>()
</script>

<template>
  <SitacReplayPlayer :key="`${props.kind}-${props.id}`" :kind="props.kind" :id="props.id" />
</template>

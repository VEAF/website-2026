<script setup lang="ts">
// A SITAC recording opened from the visitor's PC (VMCT FEAT-SITAC-FLIGHT-RECORDING 04, D19): the zip of an export, read
// by the browser alone and played by the same player as the recordings of the site. Nothing of the file is sent to the
// site nor stored; no role is needed, having the file is enough.
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { SITAC_RECORDINGS_LIST } from '@/router/links'
import SitacReplayPlayer from '@/components/campaign/SitacReplayPlayer.vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { LocalRecording, LocalRecordingError } from '@/utils/sitacLocal'

const { t } = useCampaignMessages()

const recording = shallowRef<LocalRecording | null>(null)
const error = ref<string | null>(null)
const reading = ref(false)
const dragging = ref(false)
let opened = 0

async function open(file: File | null | undefined) {
  if (!file || reading.value) return
  reading.value = true
  error.value = null
  try {
    const read = await LocalRecording.open(file)
    recording.value?.dispose()
    recording.value = read
    opened++
  } catch (e) {
    error.value = e instanceof LocalRecordingError ? t(e.key, e.params) : t('play.local.corrupted')
  } finally {
    reading.value = false
  }
}

function picked(event: Event) {
  const input = event.target as HTMLInputElement
  void open(input.files?.[0])
  input.value = ''
}

function dropped(event: DragEvent) {
  dragging.value = false
  void open(event.dataTransfer?.files?.[0])
}

onBeforeUnmount(() => recording.value?.dispose())
</script>

<template>
  <div class="h-full">
    <SitacReplayPlayer v-if="recording" :key="opened" kind="file" :local="recording" />
    <div v-else class="flex h-full items-center justify-center p-4">
      <div
        class="card w-full max-w-xl text-center"
        :class="dragging ? 'ring-2 ring-veaf-500' : ''"
        data-testid="local-picker"
        @dragover.prevent="dragging = true"
        @dragleave="dragging = false"
        @drop.prevent="dropped"
      >
        <h1 class="mb-2 text-xl font-bold"><i class="fa-solid fa-folder-open mr-2"></i>Ouvrir un enregistrement de mon PC</h1>
        <p class="mb-4 text-sm text-gray-600">
          Choisis le fichier <code>.zip</code> d'un enregistrement de la SITAC téléchargé depuis le site. Ton navigateur
          le lit lui-même : rien n'est envoyé au site, rien n'y est gardé.
        </p>
        <label class="btn-primary inline-block cursor-pointer px-4 py-2" :class="reading ? 'opacity-60' : ''">
          <i :class="['fa-solid mr-1', reading ? 'fa-spinner fa-spin' : 'fa-file-zipper']"></i>
          {{ reading ? 'Lecture du fichier…' : 'Choisir un fichier' }}
          <input type="file" accept=".zip,application/zip" class="hidden" :disabled="reading" data-testid="local-file" @change="picked" />
        </label>
        <p class="mt-2 text-xs text-gray-500">ou dépose-le ici.</p>
        <p v-if="error" class="mt-4 rounded-sm bg-red-50 px-3 py-2 text-sm text-red-700" data-testid="local-error">
          <i class="fa-solid fa-triangle-exclamation mr-1"></i>{{ error }}
        </p>
        <RouterLink :to="SITAC_RECORDINGS_LIST" class="mt-4 inline-block text-sm text-veaf-600 hover:underline">
          Enregistrements de la SITAC
        </RouterLink>
      </div>
    </div>
  </div>
</template>

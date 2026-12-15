<script setup lang="ts">
// The user's own markpoints on this campaign (kept in the browser): rename, centre the map on one, remove one,
// clear them all. They are added with the markpoint tool of the toolbar.
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useConfirm } from '@/composables/useConfirm'
import { formatCoordinates, type CoordFormat } from '@/utils/mapTools'
import type { Markpoint } from '@/utils/campaignPrefs'
import type { LatLon } from '@/types/campaign'
import { formatHeight } from '@/utils/campaign'

const props = defineProps<{ markpoints: Markpoint[]; coordFormat: CoordFormat; highlight?: number | null }>()
const emit = defineEmits<{ update: [markpoints: Markpoint[]]; focus: [pos: LatLon]; addTool: [] }>()
const { t } = useCampaignMessages()
const { confirm } = useConfirm()

function rename(index: number, label: string) {
  emit(
    'update',
    props.markpoints.map((m, i) => (i === index ? { ...m, label: label.trim() || m.label } : m)),
  )
}

function remove(index: number) {
  emit(
    'update',
    props.markpoints.filter((_, i) => i !== index),
  )
}

/** Its terrain elevation from DCS, or « altitude indisponible » when DCS could not answer; nothing while it is asked,
 * nor on a markpoint kept from before the elevation (VMCT FEAT-CAMPAIGN-SITAC-ELEVATION). */
function heightOf(m: Markpoint): string {
  if (m.source === 'dcs' && typeof m.elevation === 'number') return t('heightLine.elevation', { h: formatHeight(m.elevation) })
  return m.source === 'site' ? t('heightUnavailable') : ''
}

async function clearAll() {
  if (await confirm(t('markpointsClearConfirm', { n: props.markpoints.length }))) emit('update', [])
}
</script>

<template>
  <section data-testid="panel-markpoints">
    <p class="mb-3 text-sm text-gray-500">{{ t('markpointsHint') }}</p>
    <button class="btn-secondary btn-sm mb-3" data-testid="markpoint-add" @click="emit('addTool')">
      <i class="fa-solid fa-location-pin mr-1"></i>{{ t('markpointAdd') }}
    </button>
    <p v-if="markpoints.length === 0" class="text-sm text-gray-500">{{ t('noMarkpoint') }}</p>
    <ul class="space-y-2">
      <li
        v-for="(m, i) in markpoints"
        :key="i"
        class="rounded-lg border p-2"
        :class="highlight === i ? 'border-purple-400 bg-purple-50' : 'border-gray-200'"
        data-testid="markpoint-item"
      >
        <div class="flex items-center gap-2">
          <i class="fa-solid fa-location-pin text-purple-500"></i>
          <input
            class="min-w-0 flex-1 rounded-sm border border-transparent px-1 py-0.5 text-sm font-medium hover:border-gray-300 focus:border-veaf-500 focus:outline-hidden"
            :value="m.label"
            :aria-label="t('markpointName')"
            autocomplete="off"
            data-1p-ignore
            data-testid="markpoint-label"
            @change="rename(i, ($event.target as HTMLInputElement).value)"
          />
          <button class="text-gray-400 hover:text-veaf-700" :title="t('centreMap')" @click="emit('focus', [m.lat, m.lon])">
            <i class="fa-solid fa-crosshairs"></i>
          </button>
          <button class="text-gray-400 hover:text-red-600" :title="t('remove')" data-testid="markpoint-remove" @click="remove(i)">
            <i class="fa-solid fa-trash-can"></i>
          </button>
        </div>
        <div class="mt-1 pl-6 font-mono text-xs text-gray-500">{{ formatCoordinates(m.lat, m.lon, coordFormat) }}</div>
        <div v-if="m.mgrs" class="pl-6 font-mono text-xs text-gray-500" data-testid="markpoint-mgrs">{{ t('coordMgrs') }} {{ m.mgrs }}</div>
        <div v-if="heightOf(m)" class="pl-6 text-xs text-gray-500" data-testid="markpoint-height">
          {{ heightOf(m) }}<span v-if="m.source === 'site'" class="italic"> · {{ t('markpointSiteCoords') }}</span>
        </div>
      </li>
    </ul>
    <button
      v-if="markpoints.length"
      class="mt-3 text-sm text-red-600 hover:underline"
      data-testid="markpoints-clear"
      @click="clearAll"
    >
      <i class="fa-solid fa-trash-can mr-1"></i>{{ t('markpointsClear') }}
    </button>
  </section>
</template>

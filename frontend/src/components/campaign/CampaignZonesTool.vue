<script setup lang="ts">
// The controllers' zones tool (VMCT FEAT-CAMPAIGN-SITAC-CONTROLLER 21), for a controller or the game master: draw a
// circle (its centre, then a point of its edge) or a polygon (its corners, then « Terminer »), named; rename, move
// (a click gives the new centre) or delete the zone clicked on the map. The zones themselves are drawn by the map, on
// its « Zones de contrôle » layer.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import L from 'leaflet'
import type { LatLon } from '@/types/campaign'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useConfirm } from '@/composables/useConfirm'
import { useToast } from '@/composables/useToast'
import { movedZone, type ZoneGeometryValue } from '@/utils/campaignControl'
import { distanceMeters } from '@/utils/mapTools'

const props = defineProps<{ map: L.Map }>()
const { t } = useCampaignMessages()
const toast = useToast()
const { confirm } = useConfirm()
const control = useCampaignControl()

const preview = L.layerGroup()
const points = ref<LatLon[]>([]) // the circle's centre (and its edge), or the polygon's corners
const name = ref('')
const rename = ref('')

const tool = computed(() => control.zoneTool.value)
const selected = computed(() => control.zones.value.find((z) => z.id === control.selectedZone.value) ?? null)
const circleReady = computed(() => tool.value?.kind === 'circle' && points.value.length === 2)
const polygonReady = computed(() => tool.value?.kind === 'polygon' && points.value.length >= 3)

function start(kind: 'circle' | 'polygon') {
  control.selectedZone.value = null
  control.zoneTool.value = { kind }
  points.value = []
  name.value = t('zones.defaultName', { n: control.zones.value.length + 1 })
}

function cancel() {
  control.zoneTool.value = null
  points.value = []
}

function drawPreview() {
  preview.clearLayers()
  const style = { color: '#a855f7', weight: 2, dashArray: '4, 4', fillOpacity: 0.05, interactive: false }
  const p = points.value
  if (tool.value?.kind === 'circle' && p.length) {
    L.circleMarker(p[0], { radius: 3, color: '#a855f7', interactive: false }).addTo(preview)
    if (p.length === 2) L.circle(p[0], { ...style, radius: distanceMeters(p[0], p[1]) }).addTo(preview)
  } else if (tool.value?.kind === 'polygon' && p.length) {
    for (const corner of p) L.circleMarker(corner, { radius: 3, color: '#a855f7', interactive: false }).addTo(preview)
    ;(p.length >= 3 ? L.polygon(p, style) : L.polyline(p, style)).addTo(preview)
  }
}

async function save(shape: 'circle' | 'polygon', geometry: ZoneGeometryValue, zoneName: string, id?: number) {
  try {
    await control.saveZone({ name: zoneName.trim(), shape, geometry }, id)
    return true
  } catch (e) {
    toast.error(e)
    return false
  }
}

async function finish() {
  const p = points.value
  if (!name.value.trim()) return
  const done = circleReady.value
    ? await save('circle', { center: p[0], radius_m: Math.round(distanceMeters(p[0], p[1])) }, name.value)
    : polygonReady.value
      ? await save('polygon', { points: p }, name.value)
      : false
  if (done) cancel()
}

async function onClick(e: L.LeafletMouseEvent) {
  const at: LatLon = [e.latlng.lat, e.latlng.lng]
  const current = tool.value
  if (!current) return
  if (current.kind === 'move') {
    const zone = control.zones.value.find((z) => z.id === current.id)
    control.zoneTool.value = null
    if (zone) await save(zone.shape, movedZone(zone.geometry as ZoneGeometryValue, at), zone.name, zone.id)
    return
  }
  if (current.kind === 'circle') points.value = points.value.length >= 2 ? [at] : [...points.value, at]
  else points.value = [...points.value, at]
}

async function saveRename() {
  const zone = selected.value
  if (!zone || !rename.value.trim()) return
  await save(zone.shape, zone.geometry as ZoneGeometryValue, rename.value, zone.id)
}

async function remove() {
  const zone = selected.value
  if (!zone) return
  const ok = await confirm(t('zones.deleteConfirm', { name: zone.name }), {
    button: { label: t('zones.delete'), icon: 'fa-solid fa-trash' },
  })
  if (!ok) return
  try {
    await control.removeZone(zone.id)
  } catch (e) {
    toast.error(e)
  }
}

watch(selected, (zone) => (rename.value = zone?.name ?? ''), { immediate: true })
watch([points, tool], drawPreview, { deep: true })
// the crosshair shows that the next click places a point
watch(tool, (value) => props.map.getContainer().classList.toggle('campaign-zone-drawing', !!value))

onMounted(() => {
  preview.addTo(props.map)
  props.map.on('click', onClick)
})
onBeforeUnmount(() => {
  props.map.off('click', onClick)
  props.map.getContainer().classList.remove('campaign-zone-drawing')
  preview.remove()
  control.zoneTool.value = null
})
</script>

<template>
  <div
    class="absolute bottom-3 left-1/2 z-[1000] w-72 -translate-x-1/2 rounded-lg bg-white/95 p-2 text-xs shadow-lg"
    data-testid="zones-tool"
  >
    <div class="flex items-center gap-1">
      <span class="mr-auto font-semibold text-gray-700"><i class="fa-solid fa-draw-polygon mr-1 text-purple-500"></i>{{ t('zones.tool') }}</span>
      <button class="btn-secondary px-2 py-0.5 text-xs" data-testid="zones-circle" @click="start('circle')">
        <i class="fa-regular fa-circle mr-1"></i>{{ t('zones.circle') }}
      </button>
      <button class="btn-secondary px-2 py-0.5 text-xs" data-testid="zones-polygon" @click="start('polygon')">
        <i class="fa-solid fa-draw-polygon mr-1"></i>{{ t('zones.polygon') }}
      </button>
    </div>

    <div v-if="tool && tool.kind !== 'move'" class="mt-2" data-testid="zones-drawing">
      <div class="text-gray-500">{{ t(tool.kind === 'circle' ? 'zones.circleHint' : 'zones.polygonHint') }}</div>
      <input
        v-model="name"
        class="input mt-1 w-full py-0.5 text-xs"
        maxlength="64"
        :placeholder="t('zones.name')"
        autocomplete="off"
        data-1p-ignore
        data-testid="zones-name"
      />
      <div class="mt-1 flex gap-1">
        <button
          class="btn-primary px-2 py-0.5 text-xs"
          :disabled="!(circleReady || polygonReady) || !name.trim()"
          data-testid="zones-finish"
          @click="finish"
        >
          {{ t('zones.finish') }}
        </button>
        <button class="btn-secondary px-2 py-0.5 text-xs" data-testid="zones-cancel" @click="cancel">{{ t('zones.cancel') }}</button>
      </div>
    </div>
    <div v-else-if="tool?.kind === 'move'" class="mt-2 text-gray-500" data-testid="zones-moving">
      {{ t('zones.moveHint') }}
      <button class="btn-secondary ml-1 px-2 py-0.5 text-xs" @click="cancel">{{ t('zones.cancel') }}</button>
    </div>

    <div v-else-if="selected" class="mt-2" data-testid="zones-selected">
      <div class="text-gray-500">{{ t('zones.by', { name: selected.created_by_nickname }) }}</div>
      <div class="mt-1 flex gap-1">
        <input v-model="rename" class="input w-full py-0.5 text-xs" maxlength="64" autocomplete="off" data-1p-ignore data-testid="zones-rename-input" />
        <button class="btn-secondary px-2 py-0.5 text-xs" data-testid="zones-rename" @click="saveRename">{{ t('zones.rename') }}</button>
      </div>
      <div class="mt-1 flex gap-1">
        <button class="btn-secondary px-2 py-0.5 text-xs" data-testid="zones-move" @click="control.zoneTool.value = { kind: 'move', id: selected.id }">
          <i class="fa-solid fa-up-down-left-right mr-1"></i>{{ t('zones.move') }}
        </button>
        <button class="btn-secondary px-2 py-0.5 text-xs text-red-600" data-testid="zones-delete" @click="remove">
          <i class="fa-solid fa-trash mr-1"></i>{{ t('zones.delete') }}
        </button>
        <button class="ml-auto text-gray-400 hover:text-gray-700" :title="t('closePanel')" @click="control.selectedZone.value = null">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    </div>
  </div>
</template>

<style>
.campaign-zone-drawing .leaflet-container,
.campaign-zone-drawing.leaflet-container {
  cursor: crosshair;
}
.campaign-control-zone-label {
  background: rgba(88, 28, 135, 0.75);
  color: #fff;
  border: none;
  box-shadow: none;
  font-size: 11px;
  padding: 0 4px;
}
.campaign-control-zone-label::before {
  display: none;
}
</style>

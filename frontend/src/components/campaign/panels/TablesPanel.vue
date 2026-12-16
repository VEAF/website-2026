<script setup lang="ts">
// The campaign as tables (the old SITAC's table view): every zone, the players in flight, the missions. Each
// column sorts; a click on a row centres the map on it.
import { computed, ref } from 'vue'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { missionsOnMap, type MapModel } from '@/utils/campaign'
import type { CampaignSitac, LatLon } from '@/types/campaign'
import SortableTable, { type Column } from '../SortableTable.vue'

const props = defineProps<{ sitac: CampaignSitac; model: MapModel }>()
const emit = defineEmits<{ focus: [pos: LatLon] }>()
const { t } = useCampaignMessages()

const TABS = ['zones', 'players', 'missions'] as const
type Tab = (typeof TABS)[number]
const tab = ref<Tab>('zones')
// a row carries the point the map centres on, when it has one (a mission whose zone is not on the map has none)
type Row = Record<string, unknown> & { pos: LatLon | null }

const side = (s?: string) => (s ? t(`side.${s}`, {}, s) : '')

const zones = computed(() =>
  props.model.zones.map((z) => ({
    name: z.name,
    kind: z.kind ? t(`kind.${z.kind}`, {}, z.kind) : '',
    owner: side(z.owner),
    waypoint: z.waypoint ?? '',
    garrison: z.garrison?.total != null ? `${z.garrison.alive ?? 0} / ${z.garrison.total}` : '',
    capture: z.capture?.side ? side(z.capture.side) : '',
    pos: [z.lat, z.lon] as LatLon,
  })),
)
const players = computed(() =>
  props.model.players.map((p) => ({
    name: p.name,
    unit: p.unit,
    altitude: p.altitude != null ? Math.round((p.altitude * 3.28084) / 100) * 100 : '',
    pos: p.pos,
  })),
)
const missions = computed(() =>
  missionsOnMap(props.sitac, props.model).map((m) => {
    const kind = m.kind ? t(`mission.${m.kind}`, {}, m.kind) : ''
    // a visitor gets a game master's free task without its title: its kind names it
    return { title: m.title || kind, kind, zone: m.zone ?? '', reward: m.reward ?? 0, pos: m.pos }
  }),
)

const tables = computed<Record<Tab, { rows: Row[]; columns: Column[]; sort: string }>>(() => ({
  zones: {
    rows: zones.value,
    columns: [
      { key: 'name', label: t('col.zone') },
      { key: 'kind', label: t('col.kind') },
      { key: 'owner', label: t('col.owner') },
      { key: 'waypoint', label: t('col.waypoint'), numeric: true },
      { key: 'garrison', label: t('col.garrison') },
      { key: 'capture', label: t('col.capture') },
    ],
    sort: 'name',
  },
  players: {
    rows: players.value,
    columns: [
      { key: 'name', label: t('col.pilot') },
      { key: 'unit', label: t('col.aircraft') },
      { key: 'altitude', label: t('col.altitude'), numeric: true },
    ],
    sort: 'name',
  },
  missions: {
    rows: missions.value,
    columns: [
      { key: 'title', label: t('col.mission') },
      { key: 'kind', label: t('col.kind') },
      { key: 'zone', label: t('col.zone') },
      { key: 'reward', label: t('col.reward'), numeric: true },
    ],
    sort: 'reward',
  },
}))
const current = computed(() => tables.value[tab.value])
</script>

<template>
  <section data-testid="panel-tables">
    <div class="mb-3 flex gap-1 rounded-md bg-gray-100 p-1" role="tablist">
      <button
        v-for="name in TABS"
        :key="name"
        role="tab"
        :aria-selected="tab === name"
        class="flex-1 rounded-sm px-2 py-1 text-xs font-medium"
        :class="tab === name ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-800'"
        :data-testid="`tables-tab-${name}`"
        @click="tab = name"
      >
        {{ t(`tables.${name}`) }} <span class="text-gray-400">{{ tables[name].rows.length }}</span>
      </button>
    </div>
    <p v-if="current.rows.length === 0" class="text-sm text-gray-500">{{ t('tablesEmpty') }}</p>
    <div v-else class="-mx-2 overflow-x-auto">
      <SortableTable
        :key="tab"
        :columns="current.columns"
        :rows="current.rows"
        :initial-sort="current.sort"
        :initial-desc="tab === 'missions'"
        clickable
        @row-click="(r) => r.pos && emit('focus', r.pos)"
      />
    </div>
  </section>
</template>

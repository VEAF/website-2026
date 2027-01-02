<script setup lang="ts">
// The radar's panel (FEAT-CAMPAIGN-SITAC-CONTROLLER): the track list of the live table's aircraft (sorted,
// searched, a click selects the contact on the map), the filters, the open BRAA lines and, for who has the contact cards,
// the setting common to all of them.
import { computed, ref, watch } from 'vue'
import TableHead from '@/components/ui/TableHead.vue'
import type { CampaignSitac } from '@/types/campaign'
import { useCampaignMessages } from '@/composables/useCampaignMessages'
import { useCampaignControl } from '@/composables/useCampaignControl'
import { useCampaignScope } from '@/composables/useCampaignScope'
import { useTable } from '@/composables/useTable'
import { sideColor } from '@/utils/campaign'
import {
  DEFAULT_FILTERS,
  bullseyeReadout,
  formatAltitude,
  formatFlightLevel,
  formatHeading,
  formatSpeed,
  magneticVariation,
  ownBullseye,
  refLabel,
  type ScopeContact,
  type ScopeFilters,
  type BraaLine,
} from '@/utils/campaignScope'
import { distanceMeters, type DistanceUnit } from '@/utils/mapTools'
import { matchesSearch } from '@/utils/table'
import { MAX_REPORT_DISTANCE, NO_COMMON_SETTINGS, type CommonCardSettings } from '@/utils/campaignControl'
import { COORD_FORMATS, type CoordFormat } from '@/types/campaignControl'
import { SHEET_FIELDS } from '@/utils/campaignScope'
import ScopeBlockFields from './ScopeBlockFields.vue'
import ScopeSheetFields from './ScopeSheetFields.vue'

const props = defineProps<{ sitac: CampaignSitac; unit: DistanceUnit }>()
const { t, locale } = useCampaignMessages()
const scope = useCampaignScope()
const control = useCampaignControl()

type Tab = 'contacts' | 'filters' | 'braa' | 'cards'
// (a recording's under a controller's profile has the tab too: it chooses what the labels and sheets show)
const tabs = computed<Tab[]>(() => [
  'contacts',
  'filters',
  'braa',
  ...(control.binding.value?.controller || control.binding.value?.reviews ? (['cards'] as const) : []),
])
const picked = ref<Tab>('contacts')
// the cards go with the controller's profiles: their tab does not stay open under another
const tab = computed<Tab>({ get: () => (tabs.value.includes(picked.value) ? picked.value : 'contacts'), set: (name) => (picked.value = name) })
// a sheet's « some fields are hidden » line, or « Réglages », asks for the fields of the sheet: the « Fiches » tab
watch(
  () => scope.sheetSettingsRequest.value,
  (asked) => {
    if (!asked || !tabs.value.includes('cards')) return
    picked.value = 'cards'
    scope.sheetSettingsRequest.value = false
  },
  { immediate: true },
)
const FEET = 3.28084
const KNOTS = 1.943844
const query = ref('')
const bullseye = computed(() => ownBullseye(props.sitac))
const variation = computed(() => magneticVariation(props.sitac))

// the values as the table shows them, in the settings' unit
const nautical = computed(() => props.unit === 'nm')
const searched = computed(() => scope.contacts.value.filter((c) => matchesSearch(query.value, `${c.name} ${c.type}`)))
const rangeOf = (c: ScopeContact) => (bullseye.value ? distanceMeters(bullseye.value, c.pos) : null)
const { table, shown: rows } = useTable(
  () => searched.value,
  () => ({
    name: { label: t('scope.column.name') },
    type: { label: t('scope.column.type') },
    altitude: {
      label: t('scope.column.altitude'), kind: 'number', format: (m) => formatAltitude(Number(m), props.unit),
      unit: nautical.value ? { label: 'ft', factor: 1 / FEET } : { label: 'm', factor: 1 },
    },
    speed: {
      label: t('scope.column.speed'), kind: 'number', format: (mps) => formatSpeed(Number(mps), props.unit),
      unit: nautical.value ? { label: 'kt', factor: 1 / KNOTS } : { label: 'km/h', factor: 1 / 3.6 },
    },
    heading: {
      label: t('scope.column.heading'), kind: 'number', format: (heading) => formatHeading(Number(heading)),
      unit: { label: '°', factor: 1 }, descFirst: false,
    },
    bullseye: {
      label: t('scope.column.bullseye'), kind: 'number', value: rangeOf, descFirst: false,
      format: (m) => (nautical.value ? `${Math.round(Number(m) / 1852)} NM` : `${Math.round(Number(m) / 1000)} km`),
      unit: nautical.value ? { label: 'NM', factor: 1852 } : { label: 'km', factor: 1000 },
    },
  }),
  { sort: 'name', locale: () => locale.value },
)
const COLUMNS = ['name', 'type', 'altitude', 'speed', 'heading', 'bullseye'] as const

function pick(id: string) {
  scope.select(id)
  scope.focusRequest.value = id
}

function cell(c: (typeof rows.value)[number], col: (typeof COLUMNS)[number]): string {
  switch (col) {
    case 'name':
      return c.name
    case 'type':
      return c.type
    case 'altitude':
      return c.altitude != null ? formatFlightLevel(c.altitude, props.unit, c.pressureAltitude) : ''
    case 'speed':
      return c.speed != null ? formatSpeed(c.speed, props.unit) : ''
    case 'heading':
      return c.heading != null ? formatHeading(c.heading) : ''
    case 'bullseye':
      return bullseyeReadout(bullseye.value, c.pos, props.unit, variation.value, scope.settings.value.magnetic) ?? ''
  }
}

// --- filters: the bands in the settings' unit (feet or metres, knots or km/h), stored in metres and m/s
const altFactor = computed(() => (props.unit === 'nm' ? FEET : 1))
const speedFactor = computed(() => (props.unit === 'nm' ? KNOTS : 3.6))
const filters = computed(() => scope.settings.value.filters)
function setFilters(patch: Partial<ScopeFilters>) {
  scope.change({ filters: { ...filters.value, ...patch } })
}
function shown(value: number | null, factor: number): string {
  return value == null ? '' : String(Math.round(value * factor))
}
function band(key: 'altitudeMin' | 'altitudeMax' | 'speedMin' | 'speedMax', factor: number, event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim()
  const value = Number(raw)
  setFilters({ [key]: raw === '' || !Number.isFinite(value) || value < 0 ? null : value / factor })
}

// --- the setting common to all the contact cards (VMCT FEAT-SITAC-CARD-COMMON-SETTINGS), kept in this browser
const cards = computed(() => scope.settings.value.cards)
const nothingCommon = computed(() => cards.value.reportDistance == null && cards.value.coordFormat == null && !cards.value.showCircle)
function setCards(patch: Partial<CommonCardSettings>) {
  scope.change({ cards: { ...cards.value, ...patch } })
}
function setCommonDistance(event: Event) {
  const input = event.target as HTMLInputElement
  const typed = input.value.trim() === '' ? NaN : Number(input.value)
  const reportDistance = Number.isFinite(typed) ? Math.min(MAX_REPORT_DISTANCE, Math.max(1, Math.round(typed))) : null
  setCards({ reportDistance })
  // what was taken, also when it is what was there already
  input.value = reportDistance == null ? '' : String(reportDistance)
}

// --- BRAA
function refName(line: BraaLine, end: 'from' | 'to'): string {
  return refLabel(line[end], scope.contacts.value, scope.places.value, t('scope.bullseye'), line.names?.[end])
}
</script>

<template>
  <div class="text-sm" data-testid="scope-panel">
    <p v-if="!scope.on.value" class="text-gray-500">{{ t('scope.off') }}</p>
    <template v-else>
      <div class="mb-3 flex gap-1 rounded-md bg-gray-100 p-1">
        <button
          v-for="name in tabs"
          :key="name"
          class="flex-1 rounded-sm px-2 py-1 text-xs font-medium"
          :class="tab === name ? 'bg-white text-gray-900 shadow-xs' : 'text-gray-500 hover:text-gray-800'"
          :data-testid="`scope-tab-${name}`"
          @click="tab = name"
        >
          {{ t(`scope.tab.${name}`) }}
        </button>
      </div>

      <div v-if="tab === 'contacts'">
        <input v-model="query" class="input mb-2 w-full py-1 text-xs" :placeholder="t('scope.search')" autocomplete="off" data-1p-ignore data-testid="scope-search" />
        <p v-if="!scope.contacts.value.length" class="text-gray-500">{{ t('scope.noContact') }}</p>
        <div v-else class="overflow-x-auto">
          <table class="w-full text-xs" data-testid="scope-contacts">
            <TableHead :table="table" cell-class="px-1 py-1" row-class="text-left text-gray-500" />
            <tbody>
              <tr
                v-for="c in rows"
                :key="c.id"
                class="cursor-pointer border-t border-gray-100 hover:bg-veaf-50"
                :class="{ 'bg-veaf-50': scope.selected.value === c.id }"
                :data-contact="c.id"
                @click="pick(c.id)"
              >
                <td v-for="col in COLUMNS" :key="col" class="whitespace-nowrap px-1 py-1" :style="col === 'name' ? { color: sideColor(c.side) } : {}">
                  {{ cell(c, col) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-else-if="tab === 'filters'" class="space-y-3 text-xs" data-testid="scope-filters">
        <div>
          <div class="mb-1 font-semibold text-gray-500">{{ t('scope.filter.altitude') }} ({{ unit === 'nm' ? 'ft' : 'm' }})</div>
          <span class="flex items-center gap-2">
            <input class="input w-24 py-0.5 text-xs" type="number" min="0" :placeholder="t('scope.filter.min')" autocomplete="off" data-1p-ignore :value="shown(filters.altitudeMin, altFactor)" data-testid="filter-altitude-min" @change="band('altitudeMin', altFactor, $event)" />
            <input class="input w-24 py-0.5 text-xs" type="number" min="0" :placeholder="t('scope.filter.max')" autocomplete="off" data-1p-ignore :value="shown(filters.altitudeMax, altFactor)" data-testid="filter-altitude-max" @change="band('altitudeMax', altFactor, $event)" />
          </span>
        </div>
        <div>
          <div class="mb-1 font-semibold text-gray-500">{{ t('scope.filter.speed') }} ({{ unit === 'nm' ? 'kt' : 'km/h' }})</div>
          <span class="flex items-center gap-2">
            <input class="input w-24 py-0.5 text-xs" type="number" min="0" :placeholder="t('scope.filter.min')" autocomplete="off" data-1p-ignore :value="shown(filters.speedMin, speedFactor)" @change="band('speedMin', speedFactor, $event)" />
            <input class="input w-24 py-0.5 text-xs" type="number" min="0" :placeholder="t('scope.filter.max')" autocomplete="off" data-1p-ignore :value="shown(filters.speedMax, speedFactor)" @change="band('speedMax', speedFactor, $event)" />
          </span>
        </div>
        <div>
          <div class="mb-1 font-semibold text-gray-500">{{ t('scope.filter.kind') }}</div>
          <label v-for="k in ['aircraft', 'helicopter', 'ground'] as const" :key="k" class="mr-3 inline-flex items-center gap-1">
            <input type="checkbox" autocomplete="off" data-1p-ignore :checked="filters.kinds[k]" :data-kind="k" @change="setFilters({ kinds: { ...filters.kinds, [k]: !filters.kinds[k] } })" />
            {{ t(`scope.kind.${k}`) }}
          </label>
        </div>
        <div>
          <div class="mb-1 font-semibold text-gray-500">{{ t('scope.filter.side') }}</div>
          <label v-for="s in ['blue', 'red'] as const" :key="s" class="mr-3 inline-flex items-center gap-1">
            <input type="checkbox" autocomplete="off" data-1p-ignore :checked="filters.sides[s]" @change="setFilters({ sides: { ...filters.sides, [s]: !filters.sides[s] } })" />
            {{ t(`side.${s}`) }}
          </label>
        </div>
        <div>
          <div class="mb-1 font-semibold text-gray-500">{{ t('scope.filter.mode') }}</div>
          <label v-for="m in ['fade', 'hidden'] as const" :key="m" class="mr-3 inline-flex items-center gap-1">
            <input type="radio" name="scope-filter-mode" autocomplete="off" data-1p-ignore :checked="filters.mode === m" :data-mode="m" @change="setFilters({ mode: m })" />
            {{ t(`scope.filter.${m}`) }}
          </label>
        </div>
        <button class="btn-secondary px-2 py-1 text-xs" data-testid="filter-reset" @click="scope.change({ filters: DEFAULT_FILTERS })">{{ t('scope.filter.reset') }}</button>
      </div>

      <div v-else-if="tab === 'cards'" class="space-y-3 text-xs" data-testid="scope-cards">
        <section>
          <h3 class="mb-1 font-semibold text-gray-700">{{ t('scope.part.label') }}</h3>
          <ScopeBlockFields />
        </section>
        <section>
          <h3 class="mb-1 font-semibold text-gray-700">{{ t('scope.part.sheet') }}</h3>
          <p class="mb-1 text-gray-500">{{ t('scope.part.sheetHint') }}</p>
          <ScopeSheetFields :fields="SHEET_FIELDS" />
        </section>
        <h3 class="font-semibold text-gray-700">{{ t('scope.part.report') }}</h3>
        <p class="text-gray-500">{{ t('common.hint') }}</p>
        <label class="block font-semibold text-gray-500">
          {{ t('card.reportDistance') }}
          <input
            class="input mt-1 block w-32 py-0.5 text-xs font-normal"
            type="number"
            min="1"
            :max="MAX_REPORT_DISTANCE"
            :placeholder="t('common.byType')"
            autocomplete="off"
            data-1p-ignore
            :value="cards.reportDistance ?? ''"
            data-testid="common-distance"
            @change="setCommonDistance"
          />
        </label>
        <label class="block font-semibold text-gray-500">
          {{ t('card.coordFormat') }}
          <select
            class="input mt-1 block py-0.5 text-xs font-normal"
            autocomplete="off"
            data-1p-ignore
            :value="cards.coordFormat ?? ''"
            data-testid="common-format"
            @change="setCards({ coordFormat: (($event.target as HTMLSelectElement).value || null) as CoordFormat | null })"
          >
            <option value="">{{ t('common.byType') }}</option>
            <option v-for="f in COORD_FORMATS" :key="f" :value="f">{{ t(`card.coord.${f}`) }}</option>
          </select>
        </label>
        <label class="flex items-center gap-1">
          <input
            type="checkbox"
            autocomplete="off"
            data-1p-ignore
            :checked="cards.showCircle"
            data-testid="common-circle"
            @change="setCards({ showCircle: ($event.target as HTMLInputElement).checked })"
          />
          {{ t('card.circle') }}
        </label>
        <button class="btn-secondary px-2 py-1 text-xs" :disabled="nothingCommon" data-testid="common-reset" @click="setCards(NO_COMMON_SETTINGS)">
          {{ t('common.reset') }}
        </button>
        <p class="text-gray-400">{{ t('common.own') }}</p>
      </div>

      <div v-else class="text-xs" data-testid="scope-braa">
        <p class="mb-2 text-gray-500">{{ t('scope.braaHint') }}</p>
        <p v-if="!scope.braaLines.value.length" class="text-gray-500">{{ t('scope.noBraa') }}</p>
        <ul v-else>
          <li v-for="line in scope.braaLines.value" :key="line.id" class="flex items-center gap-2 border-t border-gray-100 py-1" :class="{ 'text-gray-400 line-through': line.lostAt != null }">
            <span>{{ refName(line, 'from') }} → {{ refName(line, 'to') }}</span>
            <span v-if="line.lostAt != null" class="no-underline">({{ t('scope.lost') }})</span>
            <button class="ml-auto text-gray-400 hover:text-red-600" :title="t('scope.delete')" :data-braa="line.id" @click="scope.removeBraa(line.id)">
              <i class="fa-solid fa-trash"></i>
            </button>
          </li>
        </ul>
      </div>
    </template>
  </div>
</template>

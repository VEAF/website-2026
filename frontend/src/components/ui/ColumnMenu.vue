<script setup lang="ts">
// The sort and the filter of one column, opened by its funnel (`TableHead`). As in a spreadsheet, every value is ticked
// at first: untick some, or untick all and tick the ones to keep. A date or a number takes a range.
import { computed, onBeforeUnmount, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { useDebounce } from '@/composables/useDebounce'
import { useModalFocus } from '@/composables/useModalFocus'
import {
  dayEdge,
  dayOf,
  isMeasure,
  matchesSearch,
  valueLabel,
  type Cell,
  type ColumnFilter,
  type ColumnValues,
  type TableModel,
} from '@/utils/table'
import { TABLE_TEXTS } from '@/utils/tableTexts'

const props = defineProps<{ table: TableModel; column: string; anchor: HTMLElement }>()
const emit = defineEmits<{ close: [] }>()

const id = useId()
const texts = computed(() => TABLE_TEXTS[props.table.locale ?? 'fr'])
const label = (value: Cell) => valueLabel(value, def.value, props.table.locale)
const def = computed(() => props.table.columns[props.column]!)
const kind = computed(() => def.value.kind ?? 'text')
const ranged = computed(() => kind.value === 'number' || kind.value === 'date')
const factor = computed(() => def.value.unit?.factor ?? 1)
const before: ColumnFilter = props.table.filters[props.column] ?? {}

// --- what is being chosen, until OK
const typed = ref(before.has ?? '')
const isDate = kind.value === 'date'
const shownBound = (v: number | string | undefined) =>
  v === undefined ? '' : isDate ? dayOf(v) : String(Number(v) / factor.value)
const from = ref(shownBound(before.from))
const to = ref(shownBound(before.to))
/** Whether a value is ticked unless it is in `others`. */
const allTicked = ref(!before.in)
const others = ref(new Set<Cell>(before.in ?? before.out ?? []))
const ticked = (value: Cell) => allTicked.value !== others.value.has(value)
/** Whether a tick was changed since the menu opened. */
let touched = false
function toggle(value: Cell) {
  touched = true
  const next = new Set(others.value)
  if (!next.delete(value)) next.add(value)
  others.value = next
}
function toggleAll() {
  touched = true
  allTicked.value = !(allTicked.value && !others.value.size)
  others.value = new Set()
}
// a search starts again from every value ticked, instead of the list the column already kept
watch(typed, (text) => {
  if (touched || !before.in) return
  allTicked.value = !!text.trim()
  others.value = new Set(allTicked.value ? [] : before.in)
})

// --- the values of the column
// what is typed for a coded value is the name the table gives it, which the backend does not know: it is found here
const coded = computed(() => !!def.value.format || kind.value === 'flag')
const answer = ref<ColumnValues | null>(null)
const failed = ref(false)
let lastRequest = 0
async function load() {
  const request = ++lastRequest
  failed.value = false
  try {
    const found = await props.table.values(props.column, coded.value ? '' : typed.value.trim())
    if (request === lastRequest) answer.value = found
  } catch {
    if (request === lastRequest) failed.value = true
  }
}
const reload = useDebounce(() => {
  if (!coded.value) load()
})
const listed = computed(() =>
  (answer.value?.values ?? []).filter(({ value }) => {
    if (isMeasure(def.value)) return value === null
    // the backend sends the empty cells whatever is searched: it does not know what the table calls them
    if (value === null) return !typed.value.trim() || (!answer.value!.more && matchesSearch(typed.value, label(null)))
    return matchesSearch(typed.value, label(value))
  }),
)

// --- OK
function chosen(): ColumnFilter | null {
  const filter: ColumnFilter = {}
  const values = [...others.value]
  if (!ranged.value && typed.value.trim() && allTicked.value) {
    // « contains » never keeps an empty cell: with one in the list, the list itself is kept
    if (coded.value || listed.value.some(({ value }) => value === null)) {
      filter.in = listed.value.map(({ value }) => value).filter(ticked)
      return filter
    }
    filter.has = typed.value.trim()
  }
  if (!allTicked.value) filter.in = values
  else if (values.length) filter.out = values
  if (isDate) {
    filter.from = dayEdge(from.value, false)
    filter.to = dayEdge(to.value, true)
  } else if (kind.value === 'number') {
    if (String(from.value).trim()) filter.from = Number(from.value) * factor.value
    if (String(to.value).trim()) filter.to = Number(to.value) * factor.value
  }
  for (const key of ['from', 'to'] as const) if (filter[key] === undefined) delete filter[key]
  return Object.keys(filter).length ? filter : null
}
const nothingKept = computed(
  () =>
    (!allTicked.value && !others.value.size) ||
    (coded.value && !!typed.value.trim() && allTicked.value && !listed.value.some(({ value }) => ticked(value))),
)
function set(filter: ColumnFilter | null) {
  const { [props.column]: _before, ...rest } = props.table.filters
  // eslint-disable-next-line vue/no-mutating-props -- the model is made to be changed here, as a `v-model` would
  props.table.filters = filter ? { ...rest, [props.column]: filter } : rest
  emit('close')
}
function apply() {
  if (!nothingKept.value) set(chosen())
}
function sortBy(sort: string) {
  // eslint-disable-next-line vue/no-mutating-props -- as above
  props.table.sort = sort
  emit('close')
}

const sortNames = computed(() => texts.value.sorts[kind.value as 'text' | 'flag' | 'number' | 'date'])

// --- the place: under the funnel, inside the window, whatever scrolls
const panel = ref<HTMLElement | null>(null)
useModalFocus(panel)
const place = ref<Record<string, string>>({})
const MARGIN = 8
function settle() {
  if (!props.anchor.isConnected) return emit('close')
  const at = props.anchor.getBoundingClientRect()
  const width = Math.min(288, window.innerWidth - 2 * MARGIN)
  const left = Math.min(Math.max(MARGIN, at.left), window.innerWidth - width - MARGIN)
  const below = window.innerHeight - at.bottom - 2 * MARGIN
  const above = at.top - 2 * MARGIN
  const under = below >= Math.min(420, above) || below >= above
  place.value = {
    width: `${width}px`,
    left: `${left}px`,
    maxHeight: `${Math.max(200, under ? below : above)}px`,
    ...(under ? { top: `${at.bottom + 4}px` } : { bottom: `${window.innerHeight - at.top + 4}px` }),
  }
}
function outside(event: PointerEvent) {
  const target = event.target as Node
  if (!panel.value?.contains(target) && !props.anchor.contains(target)) emit('close')
}
onMounted(() => {
  settle()
  load()
  window.addEventListener('resize', settle)
  window.addEventListener('scroll', settle, true)
  document.addEventListener('pointerdown', outside, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', settle)
  window.removeEventListener('scroll', settle, true)
  document.removeEventListener('pointerdown', outside, true)
})
// back to the funnel, unless a click already sent the focus elsewhere: `useModalFocus` goes with this component
onUnmounted(() => {
  const at = document.activeElement
  if (!at || at === document.body) props.anchor.focus({ preventScroll: true })
})
</script>

<template>
  <Teleport to="body">
    <form
      ref="panel"
      role="dialog"
      :aria-label="texts.menu(def.label)"
      class="fixed z-[1200] flex flex-col overflow-hidden rounded-md border border-gray-300 bg-white text-left text-sm font-normal normal-case text-gray-800 shadow-lg"
      :style="place"
      data-test="column-menu"
      @submit.prevent="apply"
      @keydown.esc.stop.prevent="emit('close')"
    >
      <div class="border-b py-1">
        <button
          v-for="(name, i) in sortNames"
          :key="name"
          type="button"
          class="block w-full px-3 py-1.5 text-left hover:bg-veaf-50"
          :class="{ 'font-bold text-veaf-700': table.sort === (i ? `-${column}` : column) }"
          :aria-pressed="table.sort === (i ? `-${column}` : column)"
          :data-autofocus="i === 0 ? '' : undefined"
          :data-test="i ? 'sort-desc' : 'sort-asc'"
          @click="sortBy(i ? `-${column}` : column)"
        >
          <i :class="['fa-solid mr-2 w-4', i ? 'fa-arrow-up-wide-short' : 'fa-arrow-down-short-wide']" aria-hidden="true"></i>{{ name }}
        </button>
      </div>

      <div class="flex min-h-0 flex-1 flex-col gap-2 p-3">
        <div v-if="ranged" class="flex gap-2">
          <label class="min-w-0 flex-1 text-xs text-gray-600" :for="`${id}-from`">
            {{ isDate ? texts.fromDay : texts.from }}{{ def.unit ? ` (${def.unit.label})` : '' }}
            <input :id="`${id}-from`" v-model="from" :type="isDate ? 'date' : 'number'" step="any" class="input py-1" data-test="from" />
          </label>
          <label class="min-w-0 flex-1 text-xs text-gray-600" :for="`${id}-to`">
            {{ isDate ? texts.toDay : texts.to }}{{ def.unit ? ` (${def.unit.label})` : '' }}
            <input :id="`${id}-to`" v-model="to" :type="isDate ? 'date' : 'number'" step="any" class="input py-1" data-test="to" />
          </label>
        </div>
        <input
          v-else
          v-model="typed"
          type="search"
          class="input py-1"
          :placeholder="texts.search"
          :aria-label="texts.searchColumn"
          autocomplete="off"
          data-1p-ignore
          data-test="search"
          @input="reload()"
        />

        <p v-if="failed" class="text-xs text-red-700">{{ texts.failed }}</p>
        <p v-else-if="!answer" class="text-xs text-gray-500">{{ texts.loading }}</p>
        <template v-else-if="listed.length">
          <div class="min-h-24 flex-1 overflow-y-auto rounded-sm border border-gray-200 p-1" role="group" :aria-label="texts.values">
            <label class="flex items-center gap-2 px-1 py-1 font-medium">
              <input
                type="checkbox"
                :checked="allTicked && !others.size"
                :indeterminate="others.size > 0"
                data-test="all"
                @change="toggleAll"
              />
              {{ texts.all }}
            </label>
            <label v-for="{ value, count } in listed" :key="String(value)" class="flex items-start gap-2 px-1 py-1 hover:bg-gray-50">
              <input type="checkbox" class="mt-0.5" :checked="ticked(value)" :data-value="String(value)" @change="toggle(value)" />
              <span class="min-w-0 flex-1 break-words" :class="{ 'italic text-gray-600': value === null }">{{ label(value) }}</span>
              <span class="text-xs text-gray-500">{{ count }}</span>
            </label>
          </div>
          <p v-if="answer.more && !isMeasure(def)" class="text-xs text-gray-600">{{ texts.more }}</p>
        </template>
        <p v-else-if="!ranged" class="text-xs text-gray-600">{{ texts.noValue }}</p>

        <div class="flex items-center justify-between gap-2">
          <button
            type="button"
            class="text-xs text-veaf-700 underline disabled:text-gray-400 disabled:no-underline"
            :disabled="!table.filters[column]"
            data-test="clear"
            @click="set(null)"
          >
            {{ texts.clear }}
          </button>
          <span class="flex gap-2">
            <button type="button" class="btn-secondary px-2 py-1 text-xs" @click="emit('close')">{{ texts.cancel }}</button>
            <button type="submit" class="btn-primary px-3 py-1 text-xs" :disabled="nothingKept" data-test="apply">OK</button>
          </span>
        </div>
      </div>
    </form>
  </Teleport>
</template>
